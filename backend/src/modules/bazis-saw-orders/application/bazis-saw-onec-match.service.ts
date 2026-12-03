import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ApiError } from '../../../common/errors/api-error';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient } from '../../../database/database.types';
import { OnecDocumentsEvents } from '../../onec-sync/application/onec-documents-events';
import { PgBazisSawOnecRepository, type OnecOrderDocument } from '../adapters/pg-bazis-saw-onec-repository';
import { PgBazisSawRepository, type AuditInput, type OrderRow } from '../adapters/pg-bazis-saw-repository';
import { BazisSawRuntimeConfigService } from '../bazis-saw-runtime-config.service';
import { automaticCandidates, decideMatch, type ActiveLink } from '../domain/bazis-onec-match';

export const BAZIS_SAW_MATCHER_SOURCE = 'bazis_saw_matcher';
export const BAZIS_SAW_SCREEN_SOURCE = 'bazis_saw_orders_screen';

export interface MatchUser { userId: number; username: string | null; role: string | null; requestId: string }
export interface MatchPassResult { passId: string; checked: number; changed: number; skipped: boolean }
export interface ManualResult { orderId: number; version: number; changed: boolean }

const START_DELAY_MS = 60_000;
const INTERVAL_MS = 60 * 60_000;
/** After a loader pass: wait for the rest of the run's documents, one pass for all of them. */
const SIGNAL_DEBOUNCE_MS = 15_000;
/** New folders stand in the queue: it is looked at this often. */
const QUEUE_POLL_MS = 60_000;
/** A folder arrived: the pass starts this soon after it. */
const ARRIVAL_DEBOUNCE_MS = 2_000;
/** Another instance holds the pass lock: this one looks again this soon. */
const RETRY_AFTER_BUSY_MS = 30_000;
const LOCK_KEY = 'bazis-saw-orders:onec-match';

type Actor = AuditInput['actor'];

/**
 * Links of the Bazis saw orders to the 1C customer orders. The automatic part looks at every order again after
 * each load of 1C documents, every hour and whenever a folder arrives: the data of 1C comes late, so an order is
 * stored at once and linked when its 1C order shows up. A link made by a person is never changed by the automatic
 * part. Every change of a link is one transaction with its audit row and its outbox event.
 */
@Injectable()
export class BazisSawOnecMatchService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BazisSawOnecMatchService.name);
  private timers: NodeJS.Timeout[] = [];
  private signalTimer: NodeJS.Timeout | null = null;
  private arrivalTimer: NodeJS.Timeout | null = null;
  private followTimer: NodeJS.Timeout | null = null;
  /** A pass was asked for while one was running: one more runs after it. */
  private again = false;
  private unsubscribe: (() => void) | null = null;
  private running: Promise<MatchPassResult> | null = null;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(PgBazisSawRepository) private readonly orders: PgBazisSawRepository,
    @Inject(PgBazisSawOnecRepository) private readonly onec: PgBazisSawOnecRepository,
    @Inject(BazisSawRuntimeConfigService) private readonly config: BazisSawRuntimeConfigService,
    @Optional() @Inject(OnecDocumentsEvents) private readonly events?: OnecDocumentsEvents,
  ) {}

  /** The automatic matching works: the owner is this process and the service account is set. */
  enabled(): boolean {
    const config = this.config.get();
    // A pass holds one connection for its lock and takes another for every order it changes.
    return config.matchOwner === 'in_process' && config.matchActorUserId !== null && config.poolMax >= 2;
  }

  onModuleInit(): void {
    const config = this.config.get();
    if (config.matchOwner === 'in_process' && config.poolMax < 2) {
      this.logger.error('1C match is off: DATABASE_POOL_MAX must be at least 2');
    }
    if (!this.enabled()) return;
    const start = setTimeout(() => this.runInBackground('start'), START_DELAY_MS);
    const hourly = setInterval(() => this.runInBackground('hourly'), INTERVAL_MS);
    const poll = setInterval(() => {
      void this.onec.queueHasRows().then((has) => { if (has) this.runInBackground('queue'); })
        .catch((error: unknown) => this.logger.warn(`match queue check failed: ${message(error)}`));
    }, QUEUE_POLL_MS);
    this.timers = [start, hourly, poll];
    for (const timer of this.timers) timer.unref?.();
    if (this.config.get().onecConsumer) {
      this.unsubscribe = this.events?.onDocumentsLoaded((event) => {
        if (!event.docKinds.includes('customer_order')) return;
        if (this.signalTimer) clearTimeout(this.signalTimer);
        this.signalTimer = setTimeout(() => this.runInBackground('loader'), SIGNAL_DEBOUNCE_MS);
        this.signalTimer.unref?.();
      }) ?? null;
    }
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) { clearTimeout(timer); clearInterval(timer); }
    if (this.signalTimer) clearTimeout(this.signalTimer);
    if (this.arrivalTimer) clearTimeout(this.arrivalTimer);
    if (this.followTimer) clearTimeout(this.followTimer);
    this.arrivalTimer = this.followTimer = null;
    this.unsubscribe?.();
    this.timers = [];
    this.signalTimer = null;
    this.unsubscribe = null;
  }

  /** A folder has just been stored: its order is matched at once (a moment later, so that a burst makes one pass). */
  signalOrdersChanged(): void {
    if (!this.enabled()) return;
    if (this.arrivalTimer) return;
    this.arrivalTimer = setTimeout(() => { this.arrivalTimer = null; this.runInBackground('arrival'); }, ARRIVAL_DEBOUNCE_MS);
    this.arrivalTimer.unref?.();
  }

  private runInBackground(trigger: string): void {
    if (!this.enabled()) return;
    void this.runPass(trigger)
      .then((result) => { if (result.changed > 0) this.logger.log(`1C match (${trigger}) ${result.passId}: ${result.changed} of ${result.checked} orders changed`); })
      .catch((error: unknown) => this.logger.error(`1C match (${trigger}) failed: ${message(error)}`));
  }

  /**
   * One pass over every live order. A pass already running here is joined, and one more follows it: what was
   * signalled after its read (a 1C load, a new folder) is not left until the hourly pass. A pass running in another
   * instance → `skipped`, and this one tries again shortly.
   */
  runPass(trigger: string, correlationId?: string): Promise<MatchPassResult> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const pass = this.pass(trigger, correlationId).finally(() => {
      if (this.running === pass) this.running = null;
    });
    this.running = pass;
    void pass.then((result) => {
      if (!this.again && !result.skipped) return;
      this.again = false;
      this.schedule(result.skipped ? RETRY_AFTER_BUSY_MS : 0, 'follow-up');
    }).catch(() => { this.again = false; });
    return pass;
  }

  private schedule(delayMs: number, trigger: string): void {
    if (this.followTimer) return;
    this.followTimer = setTimeout(() => { this.followTimer = null; this.runInBackground(trigger); }, delayMs);
    this.followTimer.unref?.();
  }

  private async pass(trigger: string, correlationId?: string): Promise<MatchPassResult> {
    const passId = randomUUID();
    const actorUserId = this.config.get().matchActorUserId;
    return this.database.transaction(async (lockTx) => {
      const { rows: [lock] } = await lockTx.query<{ got: boolean }>('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS got', [LOCK_KEY]);
      if (!lock?.got) return { passId, checked: 0, changed: 0, skipped: true };
      // The queue is read before the orders: whatever is signalled after this read keeps its row for the next pass.
      const queued = await this.onec.queue();
      const rows = await this.onec.snapshot();
      let changed = 0;
      for (const row of rows) {
        if (decideMatch(automaticCandidates(row.candidates, row.numberPrefix), row.link).action === 'keep') continue;
        try {
          const done = await this.matchOrder(row.orderId, {
            actor: { kind: 'service', userId: actorUserId, requestId: `bazis-saw-match-${passId}` },
            correlationId: correlationId ?? `bazis-saw-match:${trigger}`, trigger,
          });
          if (done) changed += 1;
        } catch (error) {
          // One order failing (a lock timeout, a concurrent change) does not stop the pass; the next pass retries it.
          this.logger.warn(`1C match ${passId}: order ${row.orderId} skipped: ${message(error)}`);
        }
      }
      await this.onec.dropQueue(queued);
      return { passId, checked: rows.length, changed, skipped: false };
    });
  }

  /** The automatic decision for one order, taken again under the lock of the order. Returns whether a link changed. */
  async matchOrder(orderId: number, context: { actor: Actor; correlationId: string; trigger: string }): Promise<boolean> {
    return this.database.transaction(async (tx) => {
      const order = await this.orders.lockOrder(tx, orderId);
      if (!order || order.mergedIntoOrderId !== null) return false;
      if (!(await this.applyAutomatic(tx, order, context))) return false;
      await this.orders.bumpOrderVersionByUser(tx, orderId);
      return true;
    });
  }

  /** The automatic decision inside the caller's transaction, on an order it has locked. The version is the caller's. */
  private async applyAutomatic(tx: DatabaseClient, order: OrderRow, context: { actor: Actor; correlationId: string; trigger: string }): Promise<boolean> {
    const all = await this.onec.candidates(tx, order.numberValue, order.orderDate);
    const candidates = automaticCandidates(all, order.numberPrefix);
    const link = await this.onec.activeLink(tx, order.orderId);
    const decision = decideMatch(candidates, link);
    if (decision.action === 'keep') return false;
    const envelope = { ...context, source: BAZIS_SAW_MATCHER_SOURCE, candidateKeys: candidates.slice(0, 20).map((item) => item.refKey) };
    if (decision.action === 'close') {
      await this.close(tx, order, link!, decision.reason, envelope);
    } else {
      if (decision.close) await this.close(tx, order, link!, decision.close.reason, envelope);
      await this.create(tx, order, { kind: 'linked', origin: 'auto', document: decision.candidate as OnecOrderDocument, reason: null }, envelope);
    }
    return true;
  }

  /** A person links the order to a 1C order of their choice; the automatic part leaves it alone from now on. */
  async linkManually(orderId: number, input: { sourceId: number; refKey: string; version: number }, user: MatchUser): Promise<ManualResult> {
    return this.manual(orderId, input.version, user, async (tx, order, link, envelope) => {
      const document = await this.onec.document(tx, input.sourceId, input.refKey);
      if (!document) throw new ApiError(422, 'BAZIS_SAW_ONEC_DOCUMENT_UNKNOWN', 'Такого заказа 1С нет');
      if (link && link.kind === 'linked' && link.origin === 'manual' && link.sourceId === document.sourceId
        && (link.refKey ?? '').toLowerCase() === document.refKey.toLowerCase()) return false;
      if (link) await this.close(tx, order, link, 'replaced_manually', envelope);
      await this.create(tx, order, { kind: 'linked', origin: 'manual', document, reason: null }, envelope);
      return true;
    });
  }

  /** A person says the folder has no order in 1C: the automatic part stops looking for one. */
  async markNotInOnec(orderId: number, input: { version: number; reason: string | null }, user: MatchUser): Promise<ManualResult> {
    return this.manual(orderId, input.version, user, async (tx, order, link, envelope) => {
      if (link?.kind === 'not_in_onec') return false;
      if (link) await this.close(tx, order, link, 'replaced_manually', envelope);
      await this.create(tx, order, { kind: 'not_in_onec', origin: 'manual', document: null, reason: input.reason }, envelope);
      return true;
    });
  }

  /**
   * Takes back what a person decided (a manual link or «не заказ 1С»); the automatic part decides again in the same
   * transaction, so the version in the answer is the one the order has. An automatic link is not removed this way:
   * it would come back with the next pass.
   */
  async unlink(orderId: number, input: { version: number }, user: MatchUser): Promise<ManualResult> {
    return this.manual(orderId, input.version, user, async (tx, order, link, envelope) => {
      if (!link) return false;
      if (link.kind === 'linked' && link.origin === 'auto') {
        throw new ApiError(422, 'BAZIS_SAW_ONEC_LINK_AUTO',
          'Автоматическую связь снять нельзя: привяжите другой заказ 1С или отметьте «не заказ 1С»');
      }
      await this.close(tx, order, link, 'manual_unlink', envelope);
      if (this.enabled()) {
        await this.applyAutomatic(tx, order, {
          actor: { kind: 'service', userId: this.config.get().matchActorUserId, requestId: user.requestId },
          correlationId: user.requestId, trigger: 'unlink',
        });
      }
      return true;
    });
  }

  /** The button «Пересопоставить»: a pass now, on behalf of the service account; the request itself is audited. */
  async rematch(user: MatchUser): Promise<MatchPassResult> {
    if (!this.enabled()) throw new ApiError(409, 'BAZIS_SAW_MATCHING_OFF', 'Автоматическое сопоставление с 1С выключено');
    await this.database.transaction(async (tx) => {
      await this.orders.audit(tx, {
        event: 'bazis_saw.rematch_requested', entityType: 'bazis_saw_orders', entityId: 'all',
        actor: { kind: 'user', ...user }, source: BAZIS_SAW_SCREEN_SOURCE, metadata: { scope: 'all' },
      });
    });
    return this.runPass('button', user.requestId);
  }

  private async manual(
    orderId: number, version: number, user: MatchUser,
    change: (tx: DatabaseClient, order: OrderRow, link: ActiveLink | null, envelope: Envelope) => Promise<boolean>,
  ): Promise<ManualResult> {
    return this.database.transaction(async (tx) => {
      const order = await this.orders.lockOrder(tx, orderId);
      if (!order) throw new ApiError(404, 'BAZIS_SAW_ORDER_NOT_FOUND', 'Заказ не найден');
      if (order.mergedIntoOrderId !== null) {
        throw new ApiError(409, 'BAZIS_SAW_ORDER_MERGED', 'Заказ объединён с другим', { mergedIntoOrderId: order.mergedIntoOrderId });
      }
      if (order.version !== version) {
        throw new ApiError(409, 'BAZIS_SAW_ORDER_STALE', 'Заказ изменился. Обновите страницу и повторите', { version: order.version });
      }
      const link = await this.onec.activeLink(tx, orderId);
      const changed = await change(tx, order, link, {
        actor: { kind: 'user', ...user }, correlationId: user.requestId, trigger: 'manual', source: BAZIS_SAW_SCREEN_SOURCE, candidateKeys: [],
      });
      if (!changed) return { orderId, version: order.version, changed: false };
      return { orderId, version: await this.orders.bumpOrderVersionByUser(tx, orderId), changed: true };
    });
  }

  private async create(
    tx: DatabaseClient, order: OrderRow,
    link: { kind: 'linked' | 'not_in_onec'; origin: 'auto' | 'manual'; document: OnecOrderDocument | null; reason: string | null },
    envelope: Envelope,
  ): Promise<void> {
    const actorUserId = envelope.actor.kind === 'agent' ? null : envelope.actor.userId;
    const linkId = await this.onec.createLink(tx, {
      orderId: order.orderId, kind: link.kind, origin: link.origin, document: link.document,
      orderNumberValue: order.numberValue, actorUserId, reason: link.reason,
    });
    const event = link.kind === 'not_in_onec' ? 'marked_not_in_onec' : 'onec_link_created';
    // No sums here: the audit and the outbox are read without the financial right.
    const after = {
      linkId, kind: link.kind, origin: link.origin, onecNumber: link.document?.number ?? null, onecDate: link.document?.docDate ?? null,
      onecRefKey: link.document?.refKey ?? null, reason: link.reason,
    };
    await this.orders.audit(tx, {
      event: `bazis_saw.${event}`, entityId: order.orderId, actor: envelope.actor, source: envelope.source, before: null, after,
      metadata: { trigger: envelope.trigger, candidateKeys: envelope.candidateKeys, orderVersion: order.version },
      dims: { orderId: order.orderId, linkId, onecSourceId: link.document?.sourceId ?? null, onecRefKey: link.document?.refKey ?? null,
        correlationId: envelope.correlationId, cause: { trigger: envelope.trigger } },
    });
    await this.orders.outbox(tx, link.kind === 'not_in_onec' ? 'bazis_saw.marked_not_in_onec' : 'bazis_saw.onec_linked',
      `bazis_saw_link:${linkId}:created`, order.orderId, { linkId, kind: link.kind, origin: link.origin, onecRefKey: after.onecRefKey },
      this.outboxEnvelope(envelope));
  }

  private async close(tx: DatabaseClient, order: OrderRow, link: ActiveLink, reason: string, envelope: Envelope): Promise<void> {
    const actorUserId = envelope.actor.kind === 'agent' ? null : envelope.actor.userId;
    await this.onec.closeLink(tx, link.linkId, reason, actorUserId);
    await this.orders.audit(tx, {
      event: 'bazis_saw.onec_link_removed', entityId: order.orderId, actor: envelope.actor, source: envelope.source,
      before: { linkId: link.linkId, kind: link.kind, origin: link.origin, onecRefKey: link.refKey }, after: null,
      metadata: { trigger: envelope.trigger, reason, candidateKeys: envelope.candidateKeys, orderVersion: order.version },
      dims: { orderId: order.orderId, linkId: link.linkId, onecSourceId: link.sourceId, onecRefKey: link.refKey,
        correlationId: envelope.correlationId, cause: { trigger: envelope.trigger, reason } },
    });
    await this.orders.outbox(tx, 'bazis_saw.onec_unlinked', `bazis_saw_link:${link.linkId}:removed`, order.orderId,
      { linkId: link.linkId, kind: link.kind, origin: link.origin, reason, onecRefKey: link.refKey }, this.outboxEnvelope(envelope));
  }

  private outboxEnvelope(envelope: Envelope) {
    const actor = envelope.actor;
    return {
      requestId: actor.kind === 'agent' ? actor.agent.requestId : actor.requestId,
      actor: actor.kind, actorUserId: actor.kind === 'agent' ? null : actor.userId,
      correlationId: envelope.correlationId, source: envelope.source,
    } as const;
  }
}

interface Envelope { actor: Actor; correlationId: string; trigger: string; source: string; candidateKeys: string[] }

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
