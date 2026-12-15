import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { DbReaderRuntime } from './db-reader-runtime.service';
import {
  DbReaderDisabledError,
  DbReaderUnknownOperationError,
  type DbReaderAdhocOptions,
  type DbReaderAdhocResult,
  type DbReaderRunOptions,
  type DbReaderRunResult,
  type OperationId,
} from './db-reader.types';

const OPERATION_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/**
 * The shared executor of read operations on the replica. Inject `DbReaderExecutor` (the abstract class is the DI
 * token). Operations are registered once, while modules start (`onModuleInit`); after the application bootstrap the
 * registry is sealed — a late `register` is a programming error.
 */
export abstract class DbReaderExecutor {
  /** Startup verification only. Pause, freshness, and capacity are still checked on every run. */
  abstract readonly startupReady?: boolean;
  abstract register(id: OperationId, sql: string): void;
  abstract run(id: OperationId, params: unknown[], opts: DbReaderRunOptions): Promise<DbReaderRunResult>;
}

/**
 * Ad-hoc reads of the analytic agents' gateway: SQL that already passed the gateway's parse-tree validation (one
 * SELECT, allowlisted functions). Module-internal — NOT exported by DbReaderModule, so ERP modules cannot pass SQL.
 */
export abstract class DbReaderAdhocRunner {
  abstract runAdhoc(sql: string, params: unknown[], opts: DbReaderAdhocOptions): Promise<DbReaderAdhocResult>;
}

/** Validation shared by every implementation: ids are dotted lowercase names, SQL is a non-empty fixed text. */
export class OperationRegistry {
  private readonly operations = new Map<OperationId, string>();
  private sealed = false;

  register(id: OperationId, sql: string): void {
    if (this.sealed) throw new Error(`DB reader operations are registered only at startup (${id})`);
    if (!OPERATION_ID.test(id)) throw new Error(`Invalid DB reader operation id: ${id}`);
    if (typeof sql !== 'string' || sql.trim() === '') throw new Error(`Empty SQL for DB reader operation ${id}`);
    if (this.operations.has(id)) throw new Error(`DB reader operation registered twice: ${id}`);
    this.operations.set(id, sql);
  }

  seal(): void {
    this.sealed = true;
  }

  get(id: OperationId): string {
    const sql = this.operations.get(id);
    if (sql === undefined) throw new DbReaderUnknownOperationError(id);
    return sql;
  }

  has(id: OperationId): boolean {
    return this.operations.has(id);
  }
}

/** The ad-hoc runner while the real one is not built or BACKEND_ENABLE_DB_READER_HTTP is off: always 503 Disabled. */
@Injectable()
export class DisabledDbReaderAdhocRunner extends DbReaderAdhocRunner {
  async runAdhoc(_sql: string, _params: unknown[], _opts: DbReaderAdhocOptions): Promise<DbReaderAdhocResult> {
    throw new DbReaderDisabledError();
  }
}

/**
 * The executor while the real one is not built or BACKEND_ENABLE_DB_READER_INTERNAL is off: registration works (so
 * consumers start and their registrations are checked), every run is refused with 503 Disabled. It never returns
 * data, never reads any database and never calls the audit hooks — nothing is admitted.
 */
@Injectable()
export class DisabledDbReaderExecutor extends DbReaderExecutor implements OnApplicationBootstrap {
  readonly startupReady = false;
  private readonly registry = new OperationRegistry();

  register(id: OperationId, sql: string): void {
    this.registry.register(id, sql);
  }

  onApplicationBootstrap(): void {
    this.registry.seal();
  }

  async run(id: OperationId, _params: unknown[], _opts: DbReaderRunOptions): Promise<DbReaderRunResult> {
    this.registry.get(id);
    throw new DbReaderDisabledError();
  }
}

/**
 * The real executor (BACKEND_ENABLE_DB_READER_INTERNAL on). Until the replica connection is verified every
 * run answers 503 Disabled, exactly like the stub, without calling the audit hooks.
 */
@Injectable()
export class ReplicaDbReaderExecutor extends DbReaderExecutor implements OnApplicationBootstrap {
  get startupReady(): boolean {
    return this.runtime.engine() !== null;
  }

  private readonly registry = new OperationRegistry();

  constructor(@Inject(DbReaderRuntime) private readonly runtime: DbReaderRuntime) {
    super();
  }

  register(id: OperationId, sql: string): void {
    this.registry.register(id, sql);
  }

  onApplicationBootstrap(): void {
    this.registry.seal();
  }

  async run(id: OperationId, params: unknown[], opts: DbReaderRunOptions): Promise<DbReaderRunResult> {
    const sql = this.registry.get(id);
    const engine = this.runtime.engine();
    if (!engine) throw new DbReaderDisabledError();
    const result = await engine.execute({ kind: 'fixed', sql }, params, opts, id);
    return {
      columns: result.columns,
      rows: result.rows,
      complete: result.complete,
      replicaLagMs: result.replicaLagMs,
      appliedLsn: result.appliedLsn,
    };
  }
}

/** The real ad-hoc runner for the agents' gateway (BACKEND_ENABLE_DB_READER_HTTP on); module-internal. */
@Injectable()
export class ReplicaDbReaderAdhocRunner extends DbReaderAdhocRunner {
  constructor(@Inject(DbReaderRuntime) private readonly runtime: DbReaderRuntime) {
    super();
  }

  async runAdhoc(sql: string, params: unknown[], opts: DbReaderAdhocOptions): Promise<DbReaderAdhocResult> {
    const engine = this.runtime.engine();
    if (!engine) throw new DbReaderDisabledError();
    const result = await engine.execute({ kind: 'adhoc', sql, isAgentActive: opts.isAgentActive }, params, opts, opts.operationId);
    return {
      columns: result.columns,
      rowsJson: result.rowsJson,
      complete: result.complete,
      replicaLagMs: result.replicaLagMs,
      appliedLsn: result.appliedLsn,
    };
  }
}
