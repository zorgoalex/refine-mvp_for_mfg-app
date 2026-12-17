import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ApiError } from '../../../common/errors/api-error';
import type { DatabaseClient, TransactionClient } from '../../../database/database.types';
import {
  agentEnvelope, BAZIS_AGENT_AUDIT_SOURCE, dayNumber, PgBazisSawRepository, type AuditInput, type BazisAgentContext,
  type ManualCuttingChoice, type OrderRow,
  type OutboxEnvelope, type SourceRow,
} from '../adapters/pg-bazis-saw-repository';
import { BAZIS_REVISION_MAX_UNCOMPRESSED_BYTES, BazisSawRuntimeConfigService } from '../bazis-saw-runtime-config.service';
import {
  BazisChecksumMismatch, BazisOrderInvalid, parseBazisOrder, unpackRevisionBody, xbirFilesOfStoredBody, type ParsedBazisOrder,
} from '../domain/bazis-order-document';
import { filesModifiedAtOfBody } from '../adapters/pg-bazis-saw-read-repository';
import {
  choosePrimary, pairingRulesFor, planPairing, resolveNewSource, type PrimaryCandidate, type SourceRole,
} from '../domain/bazis-source-pairing';

const gunzipAsync = promisify(gunzip);

/** The main source an order should have, the sources it was chosen from and the documents read for the choice. */
interface PrimaryElection { primary: number | null; sources: SourceRow[]; bodies: Map<number, Buffer> }

/**
 * Who caused a change of the intake: an agent request, or the periodic pass that brings orders of one content
 * together (`seen` false: the pass does not count as the order being seen).
 */
interface IntakeActor { audit: AuditInput['actor']; envelope: OutboxEnvelope; requestId: string; source: string; seen: boolean }

const agentActor = (agent: BazisAgentContext): IntakeActor =>
  ({ audit: { kind: 'agent', agent }, envelope: agentEnvelope(agent), requestId: agent.requestId, source: BAZIS_AGENT_AUDIT_SOURCE, seen: true });

/** Audit and outbox source of the periodic pass. */
export const BAZIS_SAW_RECONCILE_SOURCE = 'bazis_saw_reconcile';

export interface RevisionAck {
  orderKey: string;
  rootId: string;
  revisionNo: number;
  contentHash: string;
  status: 'stored' | 'duplicate';
  erpOrderId: string;
  erpOrderNumber: string;
  changesRequireReview: boolean;
  possibleDuplicates: string[];
  storedAtUtc: string;
}

export interface StoreRevisionInput {
  rootId: string;
  orderKey: string;
  revisionNo: number;
  body: Buffer;
  contentSha256: string | undefined;
  revisionHash: string | undefined;
}

const ROOT_ID = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Stores a revision of an order folder (contract `PUT orders/{rootId}/{orderKey}/revisions/{n}`).
 *
 * One transaction, one lock order: the folder name (advisory) → every live order of that name by id → the source
 * row. Under the name lock the fields that decide «which order does this folder belong to» change and the
 * candidates are searched, so a first upload of an original and of its copy cannot both create an order. The 1C
 * matcher and the manual link commands lock one order row only and never a name, so no cycle is possible.
 */
const SOURCE_FILES_BACKFILL_DELAY_MS = 30_000;
const SOURCE_FILES_BACKFILL_PAUSE_MS = 500;
const SOURCE_FILES_BACKFILL_INTERVAL_MS = 60 * 60_000;
/** 20 sources a batch: enough for 100 000 sources in one start, and a bound for a loop that would not end. */
const SOURCE_FILES_BACKFILL_MAX_BATCHES = 5000;
const RECONCILE_DELAY_MS = 90_000;
const RECONCILE_INTERVAL_MS = 60 * 60_000;

@Injectable()
export class BazisSawIngestService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BazisSawIngestService.name);
  private backfillTimers: NodeJS.Timeout[] = [];
  private backfilling = false;
  private reconciling = false;
  /** The first periodic pass after the start has run (it looks at more orders, see `namesToReconcile`). */
  private reconciledOnce = false;
  private stopped = false;

  constructor(
    @Inject(PgBazisSawRepository) private readonly repository: PgBazisSawRepository,
    @Optional() @Inject(BazisSawRuntimeConfigService) private readonly config?: BazisSawRuntimeConfigService,
  ) {}

  /** After a start the sources received before the cutting files were kept are filled in, in the background. */
  onModuleInit(): void {
    if (!this.config?.get().enabled) return;
    // Once after the start and then hourly: a source skipped on a failure, or left behind by a backend rolled
    // back for a while, is picked up without a restart.
    this.backfillTimers = [
      setTimeout(() => { void this.backfillAllSourceFiles(); }, SOURCE_FILES_BACKFILL_DELAY_MS),
      setInterval(() => { void this.backfillAllSourceFiles(); }, SOURCE_FILES_BACKFILL_INTERVAL_MS),
      // Orders of one content left apart by the earlier rules (two copies, a replaced computer) become one order.
      setTimeout(() => { void this.reconcileAllNames(); }, RECONCILE_DELAY_MS),
      setInterval(() => { void this.reconcileAllNames(); }, RECONCILE_INTERVAL_MS),
    ];
    for (const timer of this.backfillTimers) timer.unref?.();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    for (const timer of this.backfillTimers) { clearTimeout(timer); clearInterval(timer); }
    this.backfillTimers = [];
  }

  /**
   * Batch after batch with a pause between them. A batch whose every source failed ends the pass (a database that
   * is away, a source that cannot be read): the next pass, in an hour, starts over.
   */
  private async backfillAllSourceFiles(): Promise<void> {
    if (this.backfilling) return;
    this.backfilling = true;
    try {
      let total = 0;
      for (let batch = 0; batch < SOURCE_FILES_BACKFILL_MAX_BATCHES && !this.stopped; batch += 1) {
        const { seen, failed } = await this.backfillSourceFiles();
        total += seen - failed;
        if (seen === 0 || failed === seen) break;
        await new Promise((resolve) => { setTimeout(resolve, SOURCE_FILES_BACKFILL_PAUSE_MS).unref?.(); });
      }
      if (total > 0) this.logger.log(`cutting files filled in for ${total} sources`);
    } catch (error) {
      this.logger.warn(`cutting files backfill failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.backfilling = false;
    }
  }

  /**
   * Fills in the cutting files of the sources received before the files were kept (or left behind by an older
   * backend): one small batch. A stored document is read and unpacked outside any transaction (the unpacking is
   * asynchronous, so requests are served meanwhile); the lock of the source row is held only for the write, after
   * a recheck that no newer revision arrived. A source that fails is skipped and tried again on the next pass.
   * Returns how many sources were looked at and how many of them failed; `seen` 0 — nothing is left.
   */
  async backfillSourceFiles(limit = 20): Promise<{ seen: number; failed: number }> {
    const ids = await this.repository.sourcesWithoutFiles(limit);
    let failed = 0;
    for (const sourceId of ids) {
      try {
        const lagging = await this.repository.laggingSourceDocument(sourceId);
        if (!lagging) continue;
        // An unreadable stored body gives no files; the mark still moves, or the source would be retried forever.
        const files = lagging.bodyGzip ? await xbirFilesOfStoredBody(lagging.bodyGzip) : [];
        await this.repository.transaction((tx) => this.repository.writeLaggingSourceFiles(tx, sourceId, lagging.revisionNo, files));
      } catch (error) {
        failed += 1;
        this.logger.warn(`cutting files of source ${sourceId} not filled in: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { seen: ids.length, failed };
  }

  /**
   * The periodic pass: every folder name with more than one live order is looked at again, each in its own
   * transaction under the name lock (the same lock order as an upload). Returns how many orders were merged away.
   */
  async reconcileAllNames(): Promise<number> {
    if (this.reconciling) return 0;
    this.reconciling = true;
    let merged = 0;
    try {
      const requestId = `bazis-saw-reconcile-${randomUUID()}`;
      const actor: IntakeActor = {
        audit: { kind: 'service', userId: null, requestId },
        envelope: { requestId, actor: 'service', actorUserId: null, source: BAZIS_SAW_RECONCILE_SOURCE },
        requestId, source: BAZIS_SAW_RECONCILE_SOURCE, seen: false,
      };
      // The first pass after a start also looks at every order with several originals (the main source of an order
      // settled by an earlier backend may not be its freshest version); later ones only where something is open.
      const names = await this.repository.namesToReconcile(!this.reconciledOnce);
      let failed = 0;
      for (const name of names) {
        if (this.stopped) break;
        try {
          merged += await this.repository.transaction(async (tx) => {
            await this.repository.lockFolderName(tx, name);
            const orders = await this.repository.lockOrdersOfName(tx, name);
            const choices = await this.repository.cuttingChoicesOf(tx, orders.map((row) => row.orderId));
            const count = await this.reconcileName(tx, actor, name);
            await this.keepCuttingChoices(tx, actor, choices);
            return count;
          });
        } catch (error) {
          failed += 1;
          this.logger.warn(`orders of one folder name not brought together: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // The wider first pass is repeated until it goes through whole.
      if (!this.stopped && failed === 0) this.reconciledOnce = true;
      if (merged > 0) this.logger.log(`orders of the same content merged: ${merged}`);
    } catch (error) {
      this.logger.warn(`orders of the same content pass failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.reconciling = false;
    }
    return merged;
  }

  async storeRevision(agent: BazisAgentContext, input: StoreRevisionInput): Promise<{ created: boolean; ack: RevisionAck }> {
    if (!ROOT_ID.test(input.rootId) || !Number.isInteger(input.revisionNo) || input.revisionNo < 1) {
      throw new ApiError(422, 'ORDER_INVALID', 'Некорректный адрес ревизии', { fields: ['rootId', 'revisionNo'] });
    }
    // Checked and parsed before the transaction: nothing is locked while a 64 MB document is unpacked.
    let unpacked: ReturnType<typeof unpackRevisionBody>;
    let order: ParsedBazisOrder;
    try {
      unpacked = unpackRevisionBody(input.body, { contentSha256: input.contentSha256, revisionHash: input.revisionHash });
      order = parseBazisOrder(unpacked.json, input.orderKey);
    } catch (error) {
      if (error instanceof BazisChecksumMismatch) throw new ApiError(400, 'CHECKSUM_MISMATCH', error.message);
      if (error instanceof BazisOrderInvalid) throw new ApiError(422, 'ORDER_INVALID', error.message, { fields: error.fields });
      throw error;
    }

    try {
      return await this.repository.transaction(async (tx) => {
        await this.repository.lockFolderName(tx, input.orderKey);
        const sameName = await this.repository.lockOrdersOfName(tx, input.orderKey);
        const choices = await this.repository.cuttingChoicesOf(tx, sameName.map((row) => row.orderId));
        const located = await this.locateSource(tx, agent, input, order, sameName);
        const source = located.source;

        if (input.revisionNo < source.latestRevisionNo) {
          throw new ApiError(409, 'REVISION_STALE', 'Ревизия старше уже сохранённой', { latestRevisionNo: source.latestRevisionNo });
        }
        if (input.revisionNo === source.latestRevisionNo) {
          const stored = await this.repository.findRevision(tx, source.sourceId, input.revisionNo);
          if (stored && stored.revisionHash === unpacked.revisionHash) {
            return { created: false, ack: { ...(await this.answered(tx, stored.receipt, source.orderId)), status: 'duplicate' as const } };
          }
          throw new ApiError(409, 'REVISION_HASH_CONFLICT', 'Ревизия с этим номером уже сохранена с другим содержимым',
            { latestRevisionNo: source.latestRevisionNo });
        }

        const ack: RevisionAck = {
          orderKey: input.orderKey, rootId: input.rootId, revisionNo: input.revisionNo, contentHash: unpacked.revisionHash,
          status: 'stored', erpOrderId: String(source.orderId),
          erpOrderNumber: order.bazisOrderNumber ?? input.orderKey, changesRequireReview: false,
          possibleDuplicates: await this.repository.possibleDuplicates(tx, source.orderId, order.partFingerprint),
          storedAtUtc: new Date().toISOString(),
        };
        await this.repository.insertRevision(tx, {
          sourceId: source.sourceId, revisionNo: input.revisionNo, revisionHash: unpacked.revisionHash,
          contentSha256: unpacked.contentSha256, partFingerprint: order.partFingerprint, body: input.body,
          uncompressedSize: unpacked.json.length, receipt: ack as unknown as Record<string, unknown>, requestId: agent.requestId,
        });

        // Of every source, a copy included: a label is printed from the files of the computer at the saw.
        await this.repository.replaceSourceFiles(tx, source.sourceId, input.revisionNo, order.xbirFiles);

        const current = (await this.repository.lockOrder(tx, source.orderId))!;
        const wasPrimary = current.primarySourceId === source.sourceId || located.becamePrimary;
        // The final main source is chosen before any order fields are written: a document that would not stay the
        // main one never rebuilds the materials (and never drops a manual cutting choice on the way).
        const election = await this.electPrimary(tx, source.orderId, wasPrimary ? source.sourceId : current.primarySourceId);
        const isPrimary = election.primary === source.sourceId;
        if (isPrimary) {
          const change = await this.repository.applyPrimaryDocument(tx, source.orderId, order, source.sourceId);
          await this.repository.enqueueMatch(tx, 'order', String(source.orderId),
            { reason: 'revision', sourceId: source.sourceId, revisionNo: input.revisionNo, requestId: agent.requestId });
          await this.recordOrderChange(tx, agent, {
            created: located.createdOrder, orderId: source.orderId, sourceId: source.sourceId, revisionNo: input.revisionNo,
            before: located.createdOrder ? null : change.before, after: change.after,
          });
          if (located.becamePrimary && !located.createdOrder) {
            // A successor stays in the primary place of the source it replaced: the transition is from that one.
            const previous = located.attach === 'successor' ? located.replacedSourceId : current.primarySourceId;
            await this.recordPrimaryChange(tx, agentActor(agent), source.orderId, previous, source.sourceId,
              located.attach === 'successor' ? 'successor' : 'intake_arrived', Number(change.after.version));
          } else if (!wasPrimary) {
            // A fresher version of the order from another folder or computer takes the order fields over.
            await this.recordPrimaryChange(tx, agentActor(agent), source.orderId, current.primarySourceId, source.sourceId,
              'fresher_version', Number(change.after.version));
          }
        } else {
          const version = await this.repository.bumpOrderVersion(tx, source.orderId);
          await this.recordSourceRevision(tx, agent, source, input.revisionNo, version);
          // This revision made another source the freshest one (or left the order of a successor to a fresher one).
          await this.reassignPrimary(tx, agentActor(agent), source.orderId, 'fresher_version', election);
        }
        if (located.attach) {
          await this.recordAttached(tx, agent, source, located.attach, located.replacedSourceId);
        }
        await this.refreshCopyStates(tx, source.orderId);
        await this.reconcileName(tx, agentActor(agent), input.orderKey, source.orderId);
        await this.keepCuttingChoices(tx, agentActor(agent), choices);
        // A folder that has just joined the order of its content answers with that order, and its other orders are
        // counted against it; the stored receipt says the same to a repeat or a lost answer.
        const settledOrderId = await this.repository.currentOrderIdOfSource(tx, source.sourceId);
        const duplicates = await this.repository.possibleDuplicates(tx, settledOrderId, order.partFingerprint);
        if (settledOrderId !== source.orderId || duplicates.join() !== ack.possibleDuplicates.join()) {
          ack.erpOrderId = String(settledOrderId);
          ack.possibleDuplicates = duplicates;
          await this.repository.updateReceipt(tx, source.sourceId, input.revisionNo, ack as unknown as Record<string, unknown>);
        }
        return { created: true, ack };
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.logger.error(`Bazis revision not stored (agent ${agent.agentId}, revision ${input.revisionNo}): ${
        error instanceof Error ? error.stack ?? error.message : String(error)}`);
      // Nothing of the transaction is committed: the agent may send the same revision again.
      throw new ApiError(503, 'NOT_STORED_RETRYABLE', 'Ревизия не сохранена, повторите запрос');
    }
  }

  /** `GET …/revisions/{n}`: what happened to a revision whose answer was lost. */
  async findRevision(agent: BazisAgentContext, rootId: string, orderKey: string, revisionNo: number): Promise<RevisionAck | null> {
    const source = await this.repository.findSource(this.repository.db, agent.agentId, rootId, orderKey);
    if (!source) return null;
    const stored = await this.repository.findRevision(this.repository.db, source.sourceId, revisionNo);
    if (!stored) return null;
    return this.answered(this.repository.db, stored.receipt, source.orderId);
  }

  /**
   * A stored receipt answered again: with the order the folder is in now, and only the duplicates that are still
   * other live orders (a receipt stored before a merge may name the order itself or an order merged away since).
   */
  private async answered(tx: DatabaseClient, receipt: Record<string, unknown>, orderId: number): Promise<RevisionAck> {
    const ack = receipt as unknown as RevisionAck;
    const listed = Array.isArray(ack.possibleDuplicates) ? ack.possibleDuplicates.map(String) : [];
    return { ...ack, erpOrderId: String(orderId), possibleDuplicates: await this.repository.liveOthers(tx, orderId, listed) };
  }

  /**
   * The source of this key: the existing one, or — for the first revision of a new key — a new source placed by
   * the rules of plan §4.9: the successor of a replaced agent's source, a copy joining its original (or the
   * original joining its copy) by the set of parts, otherwise a new order.
   */
  private async locateSource(
    tx: TransactionClient, agent: BazisAgentContext, input: StoreRevisionInput, order: ParsedBazisOrder, sameName: OrderRow[],
  ): Promise<{ source: SourceRow; createdOrder: boolean; becamePrimary: boolean;
    attach: 'fingerprint' | 'name' | 'successor' | null; replacedSourceId: number | null }> {
    const existing = await this.repository.findSource(tx, agent.agentId, input.rootId, input.orderKey, true);
    if (existing) {
      return { source: existing, createdOrder: false, becamePrimary: false, attach: null, replacedSourceId: null };
    }
    const role: SourceRole = agent.isNewWorkshop ? 'workshop_copy' : 'intake';

    const predecessor = await this.repository.findPredecessorSource(tx, agent.agentId, input.rootId, input.orderKey);
    if (predecessor) {
      const predecessorOrder = sameName.find((row) => row.orderId === predecessor.orderId)
        ?? (await this.repository.lockOrder(tx, predecessor.orderId))!;
      const source = await this.repository.insertSource(tx, {
        orderId: predecessor.orderId, agentId: agent.agentId, rootId: input.rootId, orderKey: input.orderKey,
        role: predecessor.role, attachBasis: 'successor',
        // The pairing with the original is inherited: a reinstall does not turn an automatic decision into a final one.
        pairingBasis: predecessor.pairingBasis, pairingState: predecessor.pairingState,
      });
      await this.repository.markReplaced(tx, predecessor.sourceId, source.sourceId);
      // The successor takes the primary place only if it stays the main source after the election in storeRevision
      // (its document is applied there); until then the order keeps the replaced one, so a transition is recorded
      // from the source that really was the main one.
      const wasPrimary = predecessorOrder.primarySourceId === predecessor.sourceId;
      return { source, createdOrder: false, becamePrimary: wasPrimary, attach: 'successor', replacedSourceId: predecessor.sourceId };
    }

    const orderDate = order.filesModifiedMin
      ? { date: order.filesModifiedMin.toISOString().slice(0, 10), source: 'files' as const }
      : { date: new Date().toISOString().slice(0, 10), source: 'received' as const };
    const rules = pairingRulesFor(input.orderKey);
    const candidates = await this.repository.pairingState(tx, sameName);
    const targetId = resolveNewSource({ fingerprint: order.partFingerprint, day: dayNumber(orderDate.date) }, candidates, rules);
    if (targetId !== null) {
      const targetSources = await this.repository.activeSources(tx, [targetId]);
      // An original takes the order fields only from an order that has no original yet (an order of copies).
      const becamePrimary = role === 'intake' && !targetSources.some((row) => row.role === 'intake');
      const source = await this.repository.insertSource(tx, {
        orderId: targetId, agentId: agent.agentId, rootId: input.rootId, orderKey: input.orderKey, role,
        attachBasis: 'fingerprint',
        pairingBasis: role === 'workshop_copy' ? 'auto' : null, pairingState: role === 'workshop_copy' ? 'confirmed' : null,
      });
      if (becamePrimary) {
        // The copies came first and made the order; the original now owns the order fields and the copies are
        // paired with it automatically.
        for (const copy of targetSources.filter((row) => row.role === 'workshop_copy' && row.pairingBasis === null)) {
          await this.repository.updateSourcePairing(tx, copy.sourceId, { pairingBasis: 'auto', pairingState: 'confirmed' });
        }
      }
      // By the name only when its set of parts is not in the history of the order.
      const byParts = resolveNewSource({ fingerprint: order.partFingerprint, day: dayNumber(orderDate.date) }, candidates) === targetId;
      return { source, createdOrder: false, becamePrimary, attach: byParts ? 'fingerprint' : 'name', replacedSourceId: null };
    }

    const orderId = await this.repository.insertOrder(tx, order, orderDate);
    const source = await this.repository.insertSource(tx, {
      orderId, agentId: agent.agentId, rootId: input.rootId, orderKey: input.orderKey, role, attachBasis: 'own',
    });
    await this.repository.setPrimary(tx, orderId, source.sourceId);
    return { source, createdOrder: true, becamePrimary: true, attach: null, replacedSourceId: null };
  }

  /**
   * `copy_state` of every non-primary source: is its set of parts still found in the primary source's history. For
   * a numbered folder name the order is its freshest version: only the current set of parts of the main source is
   * «the same»; an earlier version — of a copy or of an older original — «differs» (and the cutting files of such an
   * original no longer count, see migration 320).
   */
  private async refreshCopyStates(
    tx: TransactionClient, orderId: number,
  ): Promise<Array<{ sourceId: number; before: SourceRow['copyState']; after: SourceRow['copyState'] }>> {
    const changed: Array<{ sourceId: number; before: SourceRow['copyState']; after: SourceRow['copyState'] }> = [];
    const order = await this.repository.lockOrder(tx, orderId);
    if (!order || order.primarySourceId === null) return changed;
    const history = pairingRulesFor(order.folderName).byName
      ? new Set(order.partFingerprint ? [order.partFingerprint] : [])
      : await this.repository.sourceHistory(tx, order.primarySourceId);
    for (const source of await this.repository.activeSources(tx, [orderId])) {
      const state = source.sourceId === order.primarySourceId ? null
        : source.partFingerprint && history.has(source.partFingerprint) ? 'same' : 'differs';
      if (state !== source.copyState) {
        await this.repository.updateSourcePairing(tx, source.sourceId, { copyState: state });
        changed.push({ sourceId: source.sourceId, before: source.copyState, after: state });
      }
    }
    return changed;
  }

  /**
   * After every accepted revision and in the periodic pass: every group of live orders of this folder name with the
   * same content becomes one order. Returns how many orders were merged away.
   */
  private async reconcileName(tx: TransactionClient, actor: IntakeActor, folderName: string, settledOrderId: number | null = null): Promise<number> {
    const orders = await this.repository.lockOrdersOfName(tx, folderName);
    const rules = pairingRulesFor(folderName);
    const plan = planPairing(await this.repository.pairingState(tx, orders), rules);
    const groups = new Map<number, Array<{ fromOrderId: number; basis: 'fingerprint' | 'name' }>>();
    for (const merge of plan.merges) groups.set(merge.toOrderId, [...(groups.get(merge.toOrderId) ?? []), merge]);
    for (const [toOrderId, from] of groups) await this.mergeGroup(tx, actor, toOrderId, from);
    for (const change of plan.states) {
      await this.repository.updateSourcePairing(tx, change.sourceId, { pairingBasis: 'auto', pairingState: 'confirmed' });
      const version = await this.repository.bumpOrderVersion(tx, change.orderId, actor.seen);
      await this.repository.audit(tx, {
        event: 'bazis_saw.source_pairing_confirmed', entityId: change.orderId, actor: actor.audit, source: actor.source,
        after: { pairingBasis: 'auto', pairingState: 'confirmed' },
        dims: { orderId: change.orderId, sourceId: change.sourceId, cause: { reason: 'pairing_recheck' } },
      });
      await this.repository.outbox(tx, 'bazis_saw.source_pairing_confirmed', `bazis_saw_source:${change.sourceId}:pairing:v${version}`,
        change.orderId, { sourceId: change.sourceId, pairingState: 'confirmed' }, actor.envelope);
    }
    // Every order that stays is checked again: its freshest version is the main one and its copies say whether they
    // are that version (an order the earlier rules settled, whose sources went apart since, is set right here).
    const mergedAway = new Set(plan.merges.map((merge) => merge.fromOrderId));
    // Only the periodic pass: an upload settles its own order and the orders merged into it, nothing else of the name.
    for (const order of settledOrderId === null ? orders : []) {
      if (mergedAway.has(order.orderId) || groups.has(order.orderId)) continue;
      const primaryChanged = await this.reassignPrimary(tx, actor, order.orderId, 'recheck');
      const copies = await this.refreshCopyStates(tx, order.orderId);
      if (copies.length > 0 && !primaryChanged) {
        // Copy states decide which cutting files count (migration 320): a change of them is a change of the order.
        const version = await this.repository.bumpOrderVersion(tx, order.orderId, actor.seen);
        await this.repository.audit(tx, {
          event: 'bazis_saw.copy_states_changed', entityId: order.orderId, actor: actor.audit, source: actor.source,
          before: { copyStates: copies.map((copy) => ({ sourceId: copy.sourceId, copyState: copy.before })) },
          after: { copyStates: copies.map((copy) => ({ sourceId: copy.sourceId, copyState: copy.after })), version },
          dims: { orderId: order.orderId, cause: { reason: 'recheck' } },
        });
        await this.repository.outbox(tx, 'bazis_saw.order_updated', `bazis_saw_order:${order.orderId}:copy_states:v${version}`,
          order.orderId, { version, copyStates: copies.map((copy) => ({ sourceId: copy.sourceId, copyState: copy.after })) }, actor.envelope);
      }
    }
    return plan.merges.length;
  }

  /**
   * Orders of the same content join the one that stays, in two steps so the result does not depend on their order:
   * first every source moves and the orders are merged away, the main source and the copy states are settled on the
   * final set of sources; then the manual cutting choices of the merged orders are carried over against that final
   * composition. Their automatic 1C links are closed and the one that stays is matched again. Its card on
   * «ЛДСП-работы» and the runs of the board rules are read through the merge (see the board repository).
   */
  private async mergeGroup(
    tx: TransactionClient, actor: IntakeActor, toOrderId: number, from: ReadonlyArray<{ fromOrderId: number; basis: 'fingerprint' | 'name' }>,
  ): Promise<void> {
    const merged: Array<{ fromOrderId: number; basis: 'fingerprint' | 'name';
      moved: Array<{ sourceId: number; active: boolean; previousOrderId: number }>; closedAutoLinkId: number | null }> = [];
    for (const { fromOrderId, basis } of from) {
      const moved = await this.repository.moveAllSources(tx, fromOrderId, toOrderId);
      const { closedAutoLinkId } = await this.repository.markMerged(tx, fromOrderId, toOrderId);
      merged.push({ fromOrderId, basis, moved, closedAutoLinkId });
    }
    await this.reassignPrimary(tx, actor, toOrderId, 'moved');
    await this.refreshCopyStates(tx, toOrderId);
    const choices = new Map<number, Awaited<ReturnType<PgBazisSawRepository['carryCuttingChoices']>>>();
    // A manual cutting choice made on a merged order goes with it; the one that stays keeps its own for a folder.
    for (const { fromOrderId } of merged) choices.set(fromOrderId, await this.repository.carryCuttingChoices(tx, fromOrderId, toOrderId));
    const version = await this.repository.bumpOrderVersion(tx, toOrderId, actor.seen);
    const movedIds = merged.flatMap((entry) => entry.moved.filter((source) => source.active).map((source) => source.sourceId));
    await this.repository.enqueueMatch(tx, 'order', String(toOrderId), { reason: 'source_moved', sourceIds: movedIds, requestId: actor.requestId });
    for (const { fromOrderId, basis, moved, closedAutoLinkId } of merged) {
      // Every source that moved, a replaced one too: its history now belongs to the order that stays.
      for (const { sourceId, active, previousOrderId } of moved) {
        // The order the source actually left; for a replaced source of an order merged earlier it is that order.
        await this.repository.audit(tx, {
          event: 'bazis_saw.source_moved', entityId: toOrderId, actor: actor.audit, source: actor.source,
          before: { orderId: previousOrderId }, after: { orderId: toOrderId, basis, merged: true, replaced: !active,
            mergedOrderId: fromOrderId, closedAutoLinkId },
          dims: { orderId: toOrderId, relatedOrderId: previousOrderId, sourceId, linkId: closedAutoLinkId, cause: { reason: 'pairing_reconcile' } },
        });
        await this.repository.outbox(tx, 'bazis_saw.source_moved', `bazis_saw_source:${sourceId}:moved:${toOrderId}:v${version}`,
          toOrderId, { sourceId, fromOrderId: previousOrderId, mergedOrderId: fromOrderId, basis, replaced: !active }, actor.envelope);
      }
      const cuttingChoices = choices.get(fromOrderId)!;
      const sourceIds = moved.map((source) => source.sourceId);
      await this.repository.audit(tx, {
        event: 'bazis_saw.order_merged', entityId: fromOrderId, actor: actor.audit, source: actor.source,
        after: { mergedIntoOrderId: toOrderId, basis, sourceIds, closedAutoLinkId, cuttingChoicesCarried: cuttingChoices.carried,
          cuttingChoicesDropped: cuttingChoices.dropped },
        dims: { orderId: fromOrderId, relatedOrderId: toOrderId, sourceId: sourceIds[0] ?? null, linkId: closedAutoLinkId },
      });
      await this.repository.outbox(tx, 'bazis_saw.order_merged', `bazis_saw_order:${fromOrderId}:merged:${toOrderId}`,
        fromOrderId, { mergedIntoOrderId: toOrderId, basis, sourceIds }, actor.envelope);
      if (closedAutoLinkId !== null) {
        // The automatic link of the merged order is closed with it: whoever follows the links hears of it too.
        await this.repository.audit(tx, {
          event: 'bazis_saw.onec_link_removed', entityId: fromOrderId, actor: actor.audit, source: actor.source,
          before: { linkId: closedAutoLinkId, kind: 'linked', origin: 'auto' }, after: null, metadata: { reason: 'merged', mergedIntoOrderId: toOrderId },
          dims: { orderId: fromOrderId, relatedOrderId: toOrderId, linkId: closedAutoLinkId, cause: { reason: 'merged' } },
        });
        await this.repository.outbox(tx, 'bazis_saw.onec_unlinked', `bazis_saw_link:${closedAutoLinkId}:removed`, fromOrderId,
          { linkId: closedAutoLinkId, kind: 'linked', origin: 'auto', reason: 'merged' }, actor.envelope);
      }
    }
  }

  /**
   * Chooses the primary source again — the freshest version of the original, see `choosePrimary` — and, when it
   * changed, reads the order fields from its current revision.
   */
  private async reassignPrimary(
    tx: TransactionClient, actor: IntakeActor, orderId: number, reason: string, known?: PrimaryElection,
  ): Promise<boolean> {
    const order = (await this.repository.lockOrder(tx, orderId))!;
    const election = known ?? await this.electPrimary(tx, orderId, order.primarySourceId);
    const primary = election.primary;
    if (primary === null || primary === order.primarySourceId) return false;
    const source = election.sources.find((row) => row.sourceId === primary)!;
    const body = election.bodies.get(primary) ?? await this.repository.latestRevisionBody(tx, primary);
    if (!body) {
      await this.repository.setPrimary(tx, orderId, primary);
      return true;
    }
    // Unpacked off the main thread: the periodic pass runs this while it holds the locks of a folder name.
    const document = parseBazisOrder(await gunzipAsync(body, { maxOutputLength: BAZIS_REVISION_MAX_UNCOMPRESSED_BYTES }), source.orderKey);
    const change = await this.repository.applyPrimaryDocument(tx, orderId, document, primary, actor.seen);
    await this.repository.enqueueMatch(tx, 'order', String(orderId), { reason: 'primary_changed', sourceId: primary, requestId: actor.requestId });
    await this.recordPrimaryChange(tx, actor, orderId, order.primarySourceId, primary, reason, Number(change.after.version), change);
    return true;
  }

  /**
   * A person's cutting choice survives every step of one transaction whose final composition still has the chosen
   * cutting: a document applied on the way (a version that does not stay the main one, a merge in two steps) may have
   * dropped it. Each choice put back is recorded.
   */
  private async keepCuttingChoices(tx: TransactionClient, actor: IntakeActor, before: readonly ManualCuttingChoice[]): Promise<void> {
    const placed: Array<{ orderId: number; choice: ManualCuttingChoice; replaced: string | null }> = [];
    // The order's own choices first — they win over ones carried in from merged orders, as a merge itself decides —
    // then the choices of the orders merged into it, where the folder is still free.
    const targets: Array<{ choice: ManualCuttingChoice; orderId: number | null }> = [];
    // One client, one query at a time.
    for (const choice of before) targets.push({ choice, orderId: await this.repository.liveOrderOf(tx, choice.orderId) });
    const ordered = [...targets].sort((a, b) => Number(b.choice.orderId === b.orderId) - Number(a.choice.orderId === a.orderId));
    for (const { choice, orderId } of ordered) {
      if (orderId === null) continue;
      const own = choice.orderId === orderId;
      const result = await this.repository.restoreCuttingChoice(tx, orderId, choice, own);
      if (result.put) placed.push({ orderId, choice, replaced: result.replaced });
    }
    const orders = [...new Set(placed.map((entry) => entry.orderId))];
    for (const orderId of orders) await this.repository.recomputeCuttings(tx, orderId);
    // Recorded only what holds after the final count of the cuttings.
    const held = await this.repository.cuttingChoicesOf(tx, orders);
    for (const { orderId, choice, replaced } of placed) {
      if (!held.some((row) => row.orderId === orderId && row.folder === choice.folder && row.materialKey === choice.materialKey)) continue;
      await this.repository.audit(tx, {
        event: 'bazis_saw.cutting_choice_kept', entityId: orderId, actor: actor.audit, source: actor.source,
        before: replaced === null ? null : { folder: choice.folder, materialKey: replaced },
        after: { folder: choice.folder, materialKey: choice.materialKey, fromOrderId: choice.orderId },
        dims: { orderId, relatedOrderId: choice.orderId === orderId ? null : choice.orderId, cause: { reason: 'final_composition' } },
      });
    }
  }

  /**
   * Which source should be the main one of the order (`choosePrimary`), with what the choice read. The documents are
   * unpacked only when there is a choice to make (more than one source to choose from).
   */
  private async electPrimary(tx: TransactionClient, orderId: number, currentId: number | null): Promise<PrimaryElection> {
    const sources = await this.repository.activeSources(tx, [orderId]);
    const pool = sources.some((row) => row.role === 'intake') ? sources.filter((row) => row.role === 'intake') : sources;
    const latest = pool.length > 1 ? await this.repository.latestRevisions(tx, pool.map((row) => row.sourceId)) : new Map<number, { bodyGzip: Buffer; receivedAt: Date }>();
    const candidates: PrimaryCandidate[] = [];
    for (const row of sources) {
      const revision = latest.get(row.sourceId);
      // When its files were last changed; a document without that time — when it arrived.
      const changed = revision ? await filesModifiedAtOfBody(revision.bodyGzip, 'max') : null;
      candidates.push({ sourceId: row.sourceId, role: row.role, fingerprint: row.partFingerprint,
        freshness: changed ? Date.parse(changed) : null, arrived: revision ? revision.receivedAt.getTime() : null });
    }
    return { primary: choosePrimary(candidates, currentId), sources,
      bodies: new Map([...latest].map(([id, revision]) => [id, revision.bodyGzip])) };
  }

  private async recordOrderChange(
    tx: TransactionClient, agent: BazisAgentContext,
    change: { created: boolean; orderId: number; sourceId: number; revisionNo: number;
      before: Record<string, unknown> | null; after: Record<string, unknown> },
  ): Promise<void> {
    const event = change.created ? 'order_created' : 'order_revision_applied';
    await this.repository.audit(tx, {
      event: `bazis_saw.${event}`, entityId: change.orderId, actor: { kind: 'agent', agent }, source: BAZIS_AGENT_AUDIT_SOURCE,
      before: change.before, after: change.after,
      dims: { orderId: change.orderId, sourceId: change.sourceId, revisionNo: change.revisionNo },
    });
    await this.repository.outbox(tx, change.created ? 'bazis_saw.order_created' : 'bazis_saw.order_updated',
      change.created ? `bazis_saw_order:${change.orderId}:created`
        : `bazis_saw_order:${change.orderId}:src:${change.sourceId}:rev:${change.revisionNo}`,
      change.orderId, { sourceId: change.sourceId, revisionNo: change.revisionNo, version: change.after.version },
      agentEnvelope(agent));
  }

  /** A revision of a source that is not the primary one: the order fields do not change, the history does. */
  private async recordSourceRevision(tx: TransactionClient, agent: BazisAgentContext, source: SourceRow, revisionNo: number, version: number): Promise<void> {
    await this.repository.audit(tx, {
      event: 'bazis_saw.order_revision_applied', entityId: source.orderId, actor: { kind: 'agent', agent },
      source: BAZIS_AGENT_AUDIT_SOURCE, after: { role: source.role, primary: false, version },
      dims: { orderId: source.orderId, sourceId: source.sourceId, revisionNo },
    });
    await this.repository.outbox(tx, 'bazis_saw.order_updated',
      `bazis_saw_order:${source.orderId}:src:${source.sourceId}:rev:${revisionNo}`, source.orderId,
      { sourceId: source.sourceId, revisionNo, version, primary: false },
      agentEnvelope(agent));
  }

  private async recordAttached(
    tx: TransactionClient, agent: BazisAgentContext, source: SourceRow, basis: 'fingerprint' | 'name' | 'successor', replacedSourceId: number | null,
  ): Promise<void> {
    await this.repository.audit(tx, {
      event: 'bazis_saw.source_attached', entityId: source.orderId, actor: { kind: 'agent', agent }, source: BAZIS_AGENT_AUDIT_SOURCE,
      after: { role: source.role, basis, replacedSourceId, pairingBasis: source.pairingBasis, pairingState: source.pairingState },
      dims: { orderId: source.orderId, sourceId: source.sourceId },
    });
    await this.repository.outbox(tx, 'bazis_saw.source_attached', `bazis_saw_source:${source.sourceId}:attached:${source.orderId}`,
      source.orderId, { sourceId: source.sourceId, role: source.role, basis, replacedSourceId },
      agentEnvelope(agent));
  }

  private async recordPrimaryChange(
    tx: TransactionClient, actor: IntakeActor, orderId: number, before: number | null, after: number, reason: string,
    version: number, change?: { before: Record<string, unknown>; after: Record<string, unknown> },
  ): Promise<void> {
    await this.repository.audit(tx, {
      event: 'bazis_saw.primary_source_changed', entityId: orderId, actor: actor.audit, source: actor.source,
      before: { primarySourceId: before, ...(change ? { order: change.before } : {}) },
      after: { primarySourceId: after, reason, ...(change ? { order: change.after } : {}) },
      dims: { orderId, sourceId: after },
    });
    await this.repository.outbox(tx, 'bazis_saw.primary_source_changed', `bazis_saw_order:${orderId}:primary:v${version}`,
      orderId, { previousSourceId: before, sourceId: after, reason }, actor.envelope);
  }
}
