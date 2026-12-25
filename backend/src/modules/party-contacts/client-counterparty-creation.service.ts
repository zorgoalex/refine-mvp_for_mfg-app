import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';
import { DatabaseService } from '../../database/database.service';
import { PermissionsService } from '../../permissions/permissions.service';
import { ClientCounterpartyAutolinkService, inQuietWindow } from './client-counterparty-autolink.service';
import { autocreateActor, ClientFromCounterpartyRepository, type CreateStatus } from './client-counterparty-creation.repository';
import type { ContactsActor } from './supplier-onec-contacts.repository';
import { SupplierOnecContactsService } from './supplier-onec-contacts.service';

export type AutocreateMode = 'off' | 'dry_run' | 'on';

const TICK_MS = 10 * 60_000;
const PASS_EVERY_MS = 2 * 60 * 60_000;
const START_DELAY_MS = 20 * 60_000;
const PAUSE_MS = 2_000;
const PASS_LOCK = 'client-counterparty-autocreate:pass';

export type AutocreateSkip = 'actor_without_rights' | 'onec_not_loaded' | 'onec_incomplete' | 'another_runner' | 'limit';

export interface AutocreateReport {
  mode: AutocreateMode;
  startedAt: string | null;
  finishedAt: string | null;
  /** Why the pass did nothing or stopped. */
  skipped: AutocreateSkip | null;
  /** Counterparties a pass may create a client for. */
  eligible: number;
  created: number;
  /** Changed meanwhile or busy: the next pass looks again. */
  postponed: number;
  failed: number;
  /** How many more may be created before the total is raised. */
  maxTotal: number;
}

const POSTPONED: ReadonlySet<CreateStatus> = new Set(['busy', 'already', 'unknown', 'changed', 'not_eligible', 'name_taken', 'key_in_two_bases']);

/**
 * The background that creates clients from 1C counterparties that match nobody (plan spec_erp/plans/client-onec-autocreate/…).
 * Behind `BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE` (off | dry_run | on), a pass every 2 hours outside the 1C windows. The
 * list of the pass is only a hint: every creation decides again under its locks, from complete 1C data, within the
 * limits counted by the audit.
 */
@Injectable()
export class ClientCounterpartyAutocreateService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ClientCounterpartyAutocreateService.name);
  private timer: NodeJS.Timeout | null = null;
  private readonly startedAt = Date.now();
  private lastPassAt = 0;
  private busy = false;
  private report: AutocreateReport;

  constructor(
    @Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ClientFromCounterpartyRepository) private readonly repository: ClientFromCounterpartyRepository,
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
    @Inject(ClientCounterpartyAutolinkService) private readonly autolink: ClientCounterpartyAutolinkService,
    @Inject(SupplierOnecContactsService) private readonly onecContacts: SupplierOnecContactsService,
  ) {
    this.report = this.empty();
  }

  mode(): AutocreateMode {
    const value = this.config.get('BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE', { infer: true });
    return value === 'on' || value === 'dry_run' ? value : 'off';
  }

  lastReport(): AutocreateReport {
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
    if (this.busy || this.mode() === 'off' || inQuietWindow(now)) return;
    if (now.getTime() - this.startedAt < START_DELAY_MS || now.getTime() - this.lastPassAt < PASS_EVERY_MS) return;
    // What the automatic links can link is not «without a client»: their pass goes first.
    if (this.autolink.mode() === 'on' && this.autolink.lastReport().finishedAt === null) return;
    await this.pass().catch((error: unknown) => this.logger.error(`client autocreate pass failed: ${describe(error)}`));
  }

  async pass(): Promise<AutocreateReport> {
    const mode = this.mode();
    if (mode === 'off' || this.busy) return this.report;
    this.busy = true;
    const passId = randomUUID();
    const report: AutocreateReport = { ...this.empty(), startedAt: new Date().toISOString() };
    try {
      this.lastPassAt = Date.now();
      const actor = await this.actor();
      if (!actor) { report.skipped = 'actor_without_rights'; return report; }
      if (!(await this.repository.available())) { report.skipped = 'onec_not_loaded'; return report; }
      await this.database.transaction(async (lockTx) => {
        const got = (await lockTx.query<{ ok: boolean }>('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok', [PASS_LOCK])).rows[0]?.ok;
        if (!got) { report.skipped = 'another_runner'; return; }
        const { complete, candidates } = await this.repository.list(this.series());
        if (!complete) { report.skipped = 'onec_incomplete'; return; }
        const refs = candidates.filter((row) => row.autoEligible).map((row) => row.refKey1c);
        report.eligible = refs.length;
        if (mode === 'on') await this.write(refs, passId, report, actor);
      });
      return report;
    } catch (error) {
      report.failed += 1; // the report must not look like a pass that found nothing
      throw error;
    } finally {
      report.finishedAt = new Date().toISOString();
      this.report = report;
      this.busy = false;
      this.logger.log(`client autocreate ${mode} ${passId}: eligible ${report.eligible}, created ${report.created}, postponed ${report.postponed}, failed ${report.failed}${report.skipped ? `, stopped ${report.skipped}` : ''}`);
    }
  }

  private async write(refs: readonly string[], passId: string, report: AutocreateReport, actor: ContactsActor): Promise<void> {
    const allowance = await this.repository.autoAllowance(report.maxTotal);
    if (allowance <= 0 && refs.length > 0) { report.skipped = 'limit'; return; }
    for (const ref of refs) {
      const actorUserId = this.actorUserId();
      if (actorUserId === null) { report.skipped = 'actor_without_rights'; return; }
      let status: CreateStatus;
      let clientId: number | null = null;
      try {
        ({ status, clientId } = await this.repository.autoCreate(ref, { passId, actorUserId, maxTotal: report.maxTotal }, this.series()));
      } catch (error) {
        // Nobody knows why: one unexpected failure ends the pass, the others are not tried in the same state.
        report.failed += 1;
        this.logger.error(`client autocreate failed: ${describe(error)}`);
        return;
      }
      if (status === 'forbidden') { report.skipped = 'actor_without_rights'; return; }
      if (status === 'onec_incomplete' || status === 'limit') { report.skipped = status; return; }
      if (status === 'created' && clientId !== null) {
        report.created += 1;
        this.onecContacts.syncClientsSoon([clientId], actor, `client-autocreate:${passId}:contacts`);
      } else if (POSTPONED.has(status)) report.postponed += 1;
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, PAUSE_MS); timer.unref?.(); });
    }
  }

  private empty(): AutocreateReport {
    return {
      mode: this.mode(), startedAt: null, finishedAt: null, skipped: null, eligible: 0, created: 0, postponed: 0, failed: 0,
      maxTotal: Number(this.config.get('BACKEND_CLIENT_COUNTERPARTY_AUTOCREATE_MAX_TOTAL', { infer: true }) ?? 0),
    };
  }

  private series(): string | null {
    return this.config.get('BACKEND_ONEC_ORDER_NUMBER_SERIES', { infer: true }) || null;
  }

  private actorUserId(): number | null {
    const value = this.config.get('BACKEND_CLIENT_COUNTERPARTY_AUTOLINK_ACTOR_USER_ID', { infer: true });
    return typeof value === 'number' ? value : null;
  }

  /** null — no such account or not every right; a failed read is a failed pass, not a missing right. */
  private async actor(): Promise<ContactsActor | null> {
    const userId = this.actorUserId();
    return userId === null ? null : autocreateActor(await this.permissions.loadUserAuthorization(userId));
  }
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));
