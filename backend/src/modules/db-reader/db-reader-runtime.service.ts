import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import type { BackendEnv } from '../../config/env.validation';
import { DbReaderEngine } from './db-reader-engine';
import { createLanes } from './db-reader-lanes';
import { PgPrimaryControl, PgReplicaSource, verifyReplicaConnection } from './db-reader-pg';

export interface DbReaderFlags {
  internal: boolean;
  http: boolean;
  interactiveLane: boolean;
  replicaUrl: string | null;
  primaryUrl: string | null;
}

/**
 * Pools and the engine of the DB reader. Built only when a DB reader flag is on and both URLs are set; the replica
 * connection is verified at startup (verifyReplicaConnection) — until it passes, `engine()` is null and every run
 * answers 503 Disabled. Pools: replica 3 (lanes) + 1 reserved for cancels; primary control 2 (not the ERP pool).
 */
const RETRY_MS = 60_000;

@Injectable()
export class DbReaderRuntime implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DbReaderRuntime.name);
  private pools: Pool[] = [];
  private ready: DbReaderEngine | null = null;
  private sampler: ReturnType<typeof setInterval> | null = null;
  private starting: Promise<void> = Promise.resolve();
  private destroyed = false;
  private wake: (() => void) | null = null;

  constructor(@Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>) {}

  flags(): DbReaderFlags {
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
    return {
      internal: this.config.get('BACKEND_ENABLE_DB_READER_INTERNAL', { infer: true }) === true,
      http: this.config.get('BACKEND_ENABLE_DB_READER_HTTP', { infer: true }) === true,
      interactiveLane: this.config.get('DB_READER_INTERACTIVE_LANE', { infer: true }) === true,
      replicaUrl: text(this.config.get('DB_READER_DATABASE_URL', { infer: true })),
      primaryUrl: text(this.config.get('DATABASE_URL', { infer: true })),
    };
  }

  engine(): DbReaderEngine | null {
    return this.ready;
  }

  /** Never awaited by the startup: the ERP comes up whatever the state of the replica. */
  onModuleInit(): void {
    this.starting = this.start().catch((error: unknown) => {
      this.logger.error(`DB reader stays off: ${(error as Error)?.message ?? 'start failed'}`);
    });
  }

  /** For tests and the health check: resolves when the startup check has finished (either way). */
  whenStarted(): Promise<void> {
    return this.starting;
  }

  private async start(): Promise<void> {
    const flags = this.flags();
    if (!flags.internal && !flags.http) return;
    if (!flags.replicaUrl || !flags.primaryUrl) {
      this.logger.warn('DB reader is on but DB_READER_DATABASE_URL or DATABASE_URL is missing — it stays off');
      return;
    }
    // the replica may come up after the backend (full-stack restart) or get its grants later: retry the startup
    // check every minute until it passes; until then every run answers 503 Disabled
    for (let attempt = 1; !this.destroyed; attempt += 1) {
      const reason = await this.attempt(flags);
      if (reason === null || this.destroyed) return;
      this.logger.error(`DB reader stays off (attempt ${attempt}): ${reason}; next check in ${RETRY_MS / 1000} s`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, RETRY_MS);
        timer.unref();
        this.wake = () => { clearTimeout(timer); resolve(); };
      });
      this.wake = null;
    }
  }

  /** null — the engine is ready; otherwise why not (pools are closed again). */
  private async attempt(flags: DbReaderFlags): Promise<string | null> {
    // Bounded connects and control queries: an unreachable replica or primary never holds up the ERP startup or a
    // lane slot (statements on the replica are bounded by statement_timeout + cancel inside the engine).
    const common = { connectionTimeoutMillis: 3000, idleTimeoutMillis: 30000 };
    // query_timeout of the replica pool is only a backstop past the longest deadline (30 s): a hung socket
    const replica = new Pool({
      connectionString: flags.replicaUrl!, max: 3, application_name: 'erp-db-reader', query_timeout: 35000, ...common,
    });
    const cancel = new Pool({
      connectionString: flags.replicaUrl!, max: 1, application_name: 'erp-db-reader-cancel', query_timeout: 3000, ...common,
    });
    const primary = new Pool({
      connectionString: flags.primaryUrl!, max: 2, application_name: 'erp-db-reader-control', query_timeout: 3000, ...common,
    });
    this.pools = [replica, cancel, primary];
    for (const pool of this.pools) pool.on('error', () => undefined);
    const verified = await verifyReplicaConnection(replica);
    if (this.destroyed || !verified.ok) {
      await this.closePools();
      return verified.ok ? 'stopping' : verified.reason;
    }
    const control = new PgPrimaryControl(primary);
    const engine = new DbReaderEngine(control, new PgReplicaSource(replica, cancel), createLanes(flags.interactiveLane));
    // the lag of a bounded read is measured against primary positions seen over time (§19.1): one sample now, then
    // every 5 s; a replica behind even the first sample is judged Stale (cold start cannot vouch for it)
    const sample = () => {
      const askedAt = Date.now(); // the time asked, not answered (see LagTracker)
      return control.writePosition().then((lsn) => engine.lag.record(lsn, askedAt), () => undefined);
    };
    await sample();
    this.sampler = setInterval(() => { void sample(); }, 5000);
    this.sampler.unref();
    this.ready = engine;
    this.logger.log(`DB reader is on (internal=${flags.internal}, http=${flags.http}, interactive lane=${flags.interactiveLane})`);
    return null;
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    this.wake?.();
    await this.starting;
    this.ready = null;
    if (this.sampler) clearInterval(this.sampler);
    this.sampler = null;
    await this.closePools();
  }

  private async closePools(): Promise<void> {
    const pools = this.pools;
    this.pools = [];
    await Promise.all(pools.map((pool) => pool.end().catch(() => undefined)));
  }
}
