import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';
import { DatabaseService } from '../../database/database.service';
import type { CurrentUser } from '../../permissions/current-user';
import { currentUserFromAuthorization } from '../../permissions/current-user-from-authorization';
import { PermissionsService } from '../../permissions/permissions.service';
import { AUTOLINK_PERMISSIONS, ClientCounterpartyAutolinkRepository, type AutolinkCandidate } from './client-counterparty-autolink.repository';
import { SupplierOnecContactsService } from './supplier-onec-contacts.service';

export type AutolinkMode = 'off' | 'dry_run' | 'on';

const TICK_MS = 10 * 60_000;
const PASS_EVERY_MS = 2 * 60 * 60_000;
const START_DELAY_MS = 15 * 60_000;
const BATCH = 10;
const MAX_LINKS_PER_PASS = 200;
const MIN_PAUSE_MS = 2_000;
/** The whole pass: one runner at a time across processes. */
const PASS_LOCK = 'client-counterparty-autolink:pass';

export interface AutolinkReport {
  mode: AutolinkMode;
  passId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** Why the pass did nothing: no actor, actor without rights, 1C data not loaded, another runner. */
  skipped: string | null;
  candidates: number;
  linked: number;
  stale: number;
  failed: number;
  /** dry_run: the pairs a pass with `on` would try (signals only, no personal data). */
  pairs: Array<{ clientId: number; refKey1c: string; reasons: string[]; orderIds: number[] }>;
}

const emptyReport = (mode: AutolinkMode): AutolinkReport => ({
  mode, passId: null, startedAt: null, finishedAt: null, skipped: null, candidates: 0, linked: 0, stale: 0, failed: 0, pairs: [],
});

const sleep = (ms: number) => new Promise<void>((resolve) => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

/** The 1C windows of the stage and production hosts (UTC): hourly loads at :00–:06 and :50–:56, the nightly ones. */
export function inQuietWindow(now: Date): boolean {
  const h = now.getUTCHours();
  const m = now.getUTCMinutes();
  return m <= 6 || (m >= 50 && m <= 56) || (h === 20 && m >= 45) || (h === 21 && m <= 30) || (h === 23 && m >= 35) || (h === 0 && m <= 20);
}

/**
 * The background of the automatic links of clients to 1C counterparties (plan spec_erp/plans/client-onec-autolink/…).
 * Behind `BACKEND_CLIENT_COUNTERPARTY_AUTOLINK` (off | dry_run | on): a pass every 2 hours outside the 1C windows,
 * 15 minutes after the start at the earliest. The pass works as the service account
 * `BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID` and only while it has the rights of the bulk view; it reads the
 * candidates once and writes them 10 at a time with a pause as long as the batch, at most 200 per pass.
 */
@Injectable()
export class ClientCounterpartyAutolinkService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ClientCounterpartyAutolinkService.name);
  private timer: NodeJS.Timeout | null = null;
  private readonly startedAt = Date.now();
  private lastPassAt = 0;
  private busy = false;
  private report: AutolinkReport;

  constructor(
    @Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ClientCounterpartyAutolinkRepository) private readonly repository: ClientCounterpartyAutolinkRepository,
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
    @Inject(SupplierOnecContactsService) private readonly onecContacts: SupplierOnecContactsService,
  ) {
    this.report = emptyReport(this.mode());
  }

  mode(): AutolinkMode {
    const value = this.config.get('BACKEND_CLIENT_COUNTERPARTY_AUTOLINK', { infer: true });
    return value === 'on' || value === 'dry_run' ? value : 'off';
  }

  private series(): string | null {
    return this.config.get('BACKEND_ONEC_ORDER_NUMBER_SERIES', { infer: true }) || null;
  }

  private actorUserId(): number | null {
    const value = this.config.get('BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID', { infer: true });
    return typeof value === 'number' ? value : null;
  }

  lastReport(): AutolinkReport {
    return this.report;
  }

  onModuleInit(): void {
    if (this.mode() === 'off') return;
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Starts a pass when one is due; never throws (a background boundary). */
  async tick(now = new Date()): Promise<void> {
    if (this.busy || this.mode() === 'off') return;
    if (now.getTime() - this.startedAt < START_DELAY_MS || now.getTime() - this.lastPassAt < PASS_EVERY_MS || inQuietWindow(now)) return;
    await this.pass().catch((error: unknown) => this.logger.error(`client autolink pass failed: ${error instanceof Error ? error.message : String(error)}`));
  }

  /**
   * One pass. The service account is loaded and checked first (and again inside every pair): without it, inactive, or
   * without `clients.update` and `clients.onec_data.view`, nothing of 1C is read and nothing is written.
   */
  async pass(): Promise<AutolinkReport> {
    const mode = this.mode();
    if (mode === 'off' || this.busy) return this.report;
    this.busy = true;
    const passId = `client-autolink-${randomUUID()}`;
    const report: AutolinkReport = { ...emptyReport(mode), passId, startedAt: new Date().toISOString() };
    try {
      this.lastPassAt = Date.now();
      const actor = await this.actor();
      if (!actor) {
        report.skipped = 'actor_without_rights';
        this.logger.error('client autolink: the service account is missing, inactive or lacks clients.update / clients.onec_data.view — nothing done');
        return report;
      }
      if (!(await this.repository.available())) { report.skipped = 'onec_not_loaded'; return report; }
      // One runner across processes: the lock lives on its own connection for the whole pass.
      await this.database.transaction(async (lockTx) => {
        const got = (await lockTx.query<{ ok: boolean }>('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok', [PASS_LOCK])).rows[0]?.ok;
        if (!got) { report.skipped = 'another_runner'; return; }
        const series = this.series();
        const candidates = await this.repository.candidates(series);
        report.candidates = candidates.length;
        const work = candidates.slice(0, MAX_LINKS_PER_PASS);
        if (mode === 'dry_run') {
          report.pairs = work.map((pair) => ({ clientId: pair.clientId, refKey1c: pair.refKey1c, reasons: pair.reasons, orderIds: pair.orderIds }));
          return;
        }
        await this.write(work, series, passId, report);
      });
      return report;
    } finally {
      report.finishedAt = new Date().toISOString();
      this.report = report;
      this.busy = false;
      this.logger.log(`client autolink ${mode} ${passId}: candidates ${report.candidates}, linked ${report.linked}, stale ${report.stale}, failed ${report.failed}${report.skipped ? `, skipped ${report.skipped}` : ''}`);
    }
  }

  private async write(work: AutolinkCandidate[], series: string | null, passId: string, report: AutolinkReport): Promise<void> {
    const linkedClients: number[] = [];
    for (let at = 0; at < work.length; at += BATCH) {
      const batchStartedAt = Date.now();
      for (const pair of work.slice(at, at + BATCH)) {
        // The rights are checked again inside every command's transaction: lost there, the pass stops.
        const actorUserId = this.actorUserId();
        if (actorUserId === null) { report.skipped = 'actor_without_rights'; return; }
        try {
          const outcome = await this.repository.autoLink(pair, series, actorUserId, passId);
          if (outcome === 'forbidden') { report.skipped = 'actor_without_rights'; return; }
          if (outcome === 'linked') { report.linked += 1; linkedClients.push(pair.clientId); } else report.stale += 1;
        } catch (error) {
          report.failed += 1;
          this.logger.error(`client autolink of client ${pair.clientId} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // The contacts of the new counterparties come as after a manual link (best effort; their own sync repairs a miss).
      const actor = await this.actor();
      if (actor && linkedClients.length) this.onecContacts.syncClientsSoon(linkedClients.splice(0), actor, `client-autolink:${passId}:contacts`);
      await sleep(Math.max(MIN_PAUSE_MS, Date.now() - batchStartedAt));
    }
  }

  /** The service account as a request user, or null when it may not do this. */
  private async actor(): Promise<CurrentUser | null> {
    const userId = this.actorUserId();
    if (userId === null) return null;
    try {
      const actor = currentUserFromAuthorization(await this.permissions.loadUserAuthorization(userId), {});
      return AUTOLINK_PERMISSIONS.every((permission) => actor.permissions.includes(permission)) ? actor : null;
    } catch {
      return null;
    }
  }
}
