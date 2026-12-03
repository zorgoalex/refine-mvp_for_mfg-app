import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';
import { OnecEtlEvents, type EntitiesPublished } from '../onec-agent/application/onec-etl-events';
import { DuplicateEngineRepository, errorCode, type ClaimedRecord } from './duplicate-engine.repository';
import { DUPLICATE_RULES, ONEC_RULES, type DuplicateRule } from './duplicate-rules';
import type { CheckContext } from './integration-duplicates';

const QUEUE_EVERY_MS = 10_000;
const MAINTENANCE_EVERY_MS = 15 * 60_000;
const HOURLY_MS = 60 * 60_000;
const FIRST_PASS_DELAY_MS = 2 * 60_000;
/** The nightly pass of the ERP directories runs in this UTC hour (outside the 1C windows). */
const NIGHTLY_UTC_HOUR = 2;
/** Publications of these 1C sets can change what the rules reading 1C find. */
const ONEC_ENTITIES = new Set(['counterparties', 'counterparty_phones', 'counterparty_contacts', 'items']);
/**
 * Rest after every heavy read, as a share of its time: the journal keeps the database busy at most half the time
 * and its queries never run back to back (a full pass of the 1C rules was minutes of reads without a pause).
 */
const REST_FACTOR = 1;
/** A publication of 1C writes its sets one after another for a few minutes: its pass waits for this quiet. */
const PUBLICATION_QUIET_MS = 3 * 60_000;
/** A successful pass of the 1C rules that started this recently covers the hourly one. */
const ONEC_PASS_FRESH_MS = 45 * 60_000;

type PassReason = 'start' | 'hourly' | 'nightly';

/**
 * The background side of the journal of duplicates. Behind BACKEND_INTEGRATION_DUPLICATES: checks of records queued
 * by the triggers of the directories and by publications of 1C (every 10 s), a first full pass two minutes after the
 * start, the rules reading 1C every hour (the publication signal is best effort), the ERP directories every night.
 * Always, with the search on or off: the cleanup of keys read from 1C sets that were revoked or expired (every 15
 * minutes and at the start), and of requests nobody takes.
 *
 * Load (user request 03.12.2026): one heavy lane — the queue and the passes never read at the same time in this
 * process; the engine rests after each heavy read as long as it took; a publication of 1C is checked once, after the
 * quiet that follows its last set; a successful pass of the 1C rules covers the publications queued before it and the
 * next hourly pass. A pass that finds the lane busy waits for it instead of being dropped.
 */
@Injectable()
export class IntegrationDuplicatesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IntegrationDuplicatesService.name);
  private readonly timers: NodeJS.Timeout[] = [];
  private unsubscribe: (() => void) | null = null;
  private heavyBusy = false;
  private maintenanceBusy = false;
  private lastNightly: string | null = null;
  /** Database time when the last SUCCESSFUL pass of the 1C rules started. */
  private lastOnecPassAt: Date | null = null;
  /** Passes that found the lane busy: they run as soon as it is free (one per reason). */
  private readonly waiting = new Map<PassReason, readonly DuplicateRule[]>();

  constructor(
    @Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>,
    @Inject(DuplicateEngineRepository) private readonly engine: DuplicateEngineRepository,
    @Inject(OnecEtlEvents) private readonly events: OnecEtlEvents,
  ) {}

  enabled(): boolean {
    return this.config.get('BACKEND_INTEGRATION_DUPLICATES', { infer: true }) === true;
  }

  onModuleInit(): void {
    this.engine.setRestFactor(REST_FACTOR);
    this.every(MAINTENANCE_EVERY_MS, () => this.maintenance());
    this.after(5_000, () => this.maintenance());
    if (!this.enabled()) return;
    this.unsubscribe = this.events.onEntitiesPublished((event) => this.onPublished(event));
    this.every(QUEUE_EVERY_MS, () => this.drain());
    this.after(FIRST_PASS_DELAY_MS, () => this.pass(DUPLICATE_RULES, 'start'));
    this.every(HOURLY_MS, () => this.hourly());
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    for (const timer of this.timers) clearTimeout(timer);
  }

  /** A timer task never rejects into the void: an unexpected error is logged (a background boundary). */
  private guarded(task: () => Promise<unknown>): () => void {
    return () => { void task().catch((error: unknown) => this.logger.error(`duplicates: background task failed: ${errorCode(error)}`)); };
  }

  private every(ms: number, task: () => Promise<unknown>): void {
    const timer = setInterval(this.guarded(task), ms);
    timer.unref?.();
    this.timers.push(timer);
  }

  private after(ms: number, task: () => Promise<unknown>): void {
    const timer = setTimeout(this.guarded(task), ms);
    timer.unref?.();
    this.timers.push(timer);
  }

  /** Only a request in the queue: the signal comes after the commit of 1C and must not do the work itself. */
  private onPublished(event: EntitiesPublished): void {
    if (!event.entities.some((entity) => ONEC_ENTITIES.has(entity))) return;
    void this.engine.enqueue('onec_counterparty', 'onec', '*', 'onec_publication', event.correlationId)
      .catch((error: unknown) => this.logger.error(`duplicates: 1C publication not queued: ${errorCode(error)}`));
  }

  private async hourly(): Promise<void> {
    try {
      const now = new Date();
      const day = now.toISOString().slice(0, 10);
      if (now.getUTCHours() === NIGHTLY_UTC_HOUR && this.lastNightly !== day) {
        // The day counts as done only after a successful nightly pass (a busy lane makes it wait, a failure retries).
        if (await this.pass(DUPLICATE_RULES, 'nightly')) this.lastNightly = day;
        return;
      }
      await this.hourlyOnec();
    } catch (error) {
      this.logger.error(`duplicates: hourly tick failed: ${errorCode(error)}`);
    }
  }

  /** The hourly pass of the 1C rules, unless a successful one started recently (checked again when it waited). */
  private async hourlyOnec(): Promise<void> {
    if (this.lastOnecPassAt !== null) {
      const age = (await this.engine.dbNow()).getTime() - this.lastOnecPassAt.getTime();
      if (age < ONEC_PASS_FRESH_MS) return;
    }
    await this.pass(ONEC_RULES, 'hourly');
  }

  /** Takes the heavy lane, or null when it is busy. Releasing it runs the passes that waited for it. */
  private takeLane(): (() => void) | null {
    if (this.heavyBusy) return null;
    this.heavyBusy = true;
    return () => {
      this.heavyBusy = false;
      const next = this.waiting.entries().next();
      if (!next.done) {
        const [reason, rules] = next.value;
        this.waiting.delete(reason);
        // A waiting hourly pass looks at the freshness again: a pass that just ended may cover it.
        const task = reason === 'hourly' ? () => this.hourlyOnec() : () => this.pass(rules, reason);
        this.guarded(task)();
      }
    };
  }

  /** One round of the queue; never throws (a background boundary). */
  async drain(): Promise<number> {
    if (!this.enabled()) return 0;
    const release = this.takeLane();
    if (!release) return 0;
    let done = 0;
    try {
      await this.engine.ensureKey();
      const claim = await this.engine.claim();
      for (const record of claim.records) {
        // `*` — a whole 1C publication: every rule reading 1C runs over all records.
        if (record.ref.recordKey === '*') { done += await this.publication(claim.leaseId, record); continue; }
        try {
          await this.engine.checkRecord(record.ref, this.context(record));
          await this.engine.acknowledge(claim.leaseId, record.requestIds, record.ref);
          done += 1;
        } catch (error) {
          await this.failed(claim.leaseId, record, error);
        }
      }
    } catch (error) {
      this.logger.error(`duplicates: queue round failed: ${errorCode(error)}`);
    } finally {
      release();
    }
    return done;
  }

  private context(record: ClaimedRecord): CheckContext {
    return {
      via: record.via, requestId: `integration-duplicates:${randomUUID()}`,
      correlationId: record.correlationId ?? `integration-duplicates:${randomUUID()}`, authorUserId: record.authorUserId,
    };
  }

  private async failed(leaseId: string, record: ClaimedRecord, error: unknown): Promise<void> {
    this.logger.error(`duplicates: check of ${record.ref.entityKind} ${record.ref.recordKey} failed: ${errorCode(error)}`);
    await this.engine.release(leaseId, record.requestIds, record.ref, errorCode(error))
      .catch((releaseError: unknown) => this.logger.error(`duplicates: release failed: ${errorCode(releaseError)}`));
  }

  /**
   * A publication of 1C (database clock throughout): covered by a successful pass of the 1C rules that started after
   * its newest request; otherwise it waits for the quiet after the newest publication request of all (the postponed
   * ones too), then one pass runs. A pass with failures leaves it for a retry and covers nothing.
   */
  private async publication(leaseId: string, record: ClaimedRecord): Promise<number> {
    try {
      if (this.lastOnecPassAt !== null && this.lastOnecPassAt.getTime() > record.lastRequestedAt.getTime()) {
        await this.engine.acknowledge(leaseId, record.requestIds, record.ref);
        return 1;
      }
      const quiet = await this.engine.publicationQuietMs();
      if (quiet !== null && quiet < PUBLICATION_QUIET_MS) {
        await this.engine.postpone(leaseId, record.requestIds, Math.max(1, Math.ceil((PUBLICATION_QUIET_MS - quiet) / 1000)));
        return 0;
      }
      const startedAt = await this.engine.dbNow();
      const result = await this.engine.fullPass(ONEC_RULES, this.context(record));
      // A pass with failed cases is not done: the request comes back later with the error kept.
      if (result.failed > 0) throw Object.assign(new Error('pass of 1C rules had failures'), { code: result.lastError ?? 'PASS_FAILED' });
      this.lastOnecPassAt = startedAt;
      await this.engine.acknowledge(leaseId, record.requestIds, record.ref);
      return 1;
    } catch (error) {
      await this.failed(leaseId, record, error);
      return 0;
    }
  }

  /**
   * A full pass of some rules; never throws. A busy lane makes it wait (it runs when the lane is free). Returns
   * whether it ran and found no failures.
   */
  async pass(rules: readonly DuplicateRule[], reason: PassReason): Promise<boolean> {
    if (!this.enabled()) return false;
    const release = this.takeLane();
    if (!release) {
      this.waiting.set(reason, rules);
      return false;
    }
    const correlationId = `integration-duplicates-pass:${reason}:${randomUUID()}`;
    try {
      await this.engine.ensureKey();
      const startedAt = await this.engine.dbNow();
      const result = await this.engine.fullPass(rules, { via: 'scan', requestId: correlationId, correlationId, authorUserId: null });
      if (result.changed || result.failed) this.logger.log(`duplicates pass (${reason}): ${JSON.stringify(result)}`);
      if (result.failed > 0) return false;
      if (ONEC_RULES.every((rule) => rules.includes(rule))) this.lastOnecPassAt = startedAt;
      return true;
    } catch (error) {
      this.logger.error(`duplicates pass (${reason}) failed: ${errorCode(error)}`);
      return false;
    } finally {
      release();
    }
  }

  /** Cleanup of keys read from revoked or expired 1C sets; runs with the search off too. Never throws. */
  async maintenance(): Promise<void> {
    if (this.maintenanceBusy) return;
    this.maintenanceBusy = true;
    const correlationId = `integration-duplicates-maintenance:${randomUUID()}`;
    try {
      if (!(await this.engine.installed())) return;
      const worst = new Map<number, string>();
      const standing = new Map<number, boolean>();
      const order = ['current', 'replaced', 'expired', 'missing', 'revoked'];
      for (const { caseId, state, standing: stands } of await this.engine.sourceStates()) {
        if (order.indexOf(state) > order.indexOf(worst.get(caseId) ?? 'current')) worst.set(caseId, state);
        standing.set(caseId, stands);
      }
      const check: CheckContext = { via: 'scan', requestId: correlationId, correlationId, authorUserId: null };
      let refresh = false;
      for (const [caseId, state] of worst) {
        // A new snapshot of a 1C set: one pass of the 1C rules brings the standing cases in step (it replaces their
        // dependencies). A resolved or merged case keeps its old ones on purpose — requeueing its members every 15
        // minutes changed nothing and kept the queue full (user request 03.12.2026).
        if (state === 'replaced') { if (standing.get(caseId)) refresh = true; continue; }
        try {
          await this.engine.purgeCase(caseId, check);
        } catch (error) {
          this.logger.error(`duplicates: cleanup of case ${caseId} failed: ${errorCode(error)}`);
        }
      }
      if (refresh && this.enabled()) await this.engine.enqueueOnecPass(correlationId);
      if (!this.enabled()) await this.engine.dropStaleRequests();
    } catch (error) {
      this.logger.error(`duplicates maintenance failed: ${errorCode(error)}`);
    } finally {
      this.maintenanceBusy = false;
    }
  }
}
