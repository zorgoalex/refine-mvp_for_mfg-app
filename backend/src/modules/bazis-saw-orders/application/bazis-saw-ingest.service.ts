import { gunzipSync } from 'node:zlib';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../../../common/errors/api-error';
import type { TransactionClient } from '../../../database/database.types';
import {
  agentEnvelope, BAZIS_AGENT_AUDIT_SOURCE, dayNumber, PgBazisSawRepository, type BazisAgentContext, type OrderRow, type SourceRow,
} from '../adapters/pg-bazis-saw-repository';
import { BAZIS_REVISION_MAX_UNCOMPRESSED_BYTES } from '../bazis-saw-runtime-config.service';
import {
  BazisChecksumMismatch, BazisOrderInvalid, parseBazisOrder, unpackRevisionBody, type ParsedBazisOrder,
} from '../domain/bazis-order-document';
import { choosePrimary, planPairing, resolveNewSource, type SourceRole } from '../domain/bazis-source-pairing';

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
@Injectable()
export class BazisSawIngestService {
  private readonly logger = new Logger(BazisSawIngestService.name);

  constructor(@Inject(PgBazisSawRepository) private readonly repository: PgBazisSawRepository) {}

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
        const located = await this.locateSource(tx, agent, input, order, sameName);
        const source = located.source;

        if (input.revisionNo < source.latestRevisionNo) {
          throw new ApiError(409, 'REVISION_STALE', 'Ревизия старше уже сохранённой', { latestRevisionNo: source.latestRevisionNo });
        }
        if (input.revisionNo === source.latestRevisionNo) {
          const stored = await this.repository.findRevision(tx, source.sourceId, input.revisionNo);
          if (stored && stored.revisionHash === unpacked.revisionHash) {
            return { created: false, ack: { ...(stored.receipt as unknown as RevisionAck), status: 'duplicate' as const,
              erpOrderId: String(source.orderId) } };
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

        const current = (await this.repository.lockOrder(tx, source.orderId))!;
        const isPrimary = current.primarySourceId === source.sourceId || located.becamePrimary;
        if (isPrimary) {
          const change = await this.repository.applyPrimaryDocument(tx, source.orderId, order, source.sourceId);
          await this.repository.enqueueMatch(tx, 'order', String(source.orderId),
            { reason: 'revision', sourceId: source.sourceId, revisionNo: input.revisionNo, requestId: agent.requestId });
          await this.recordOrderChange(tx, agent, {
            created: located.createdOrder, orderId: source.orderId, sourceId: source.sourceId, revisionNo: input.revisionNo,
            before: located.createdOrder ? null : change.before, after: change.after,
          });
          if (located.becamePrimary && !located.createdOrder) {
            // A successor has already taken the primary place of the source it replaced.
            const previous = located.attach === 'successor' ? located.replacedSourceId : current.primarySourceId;
            await this.recordPrimaryChange(tx, agent, source.orderId, previous, source.sourceId,
              located.attach === 'successor' ? 'successor' : 'intake_arrived', Number(change.after.version));
          }
        } else {
          const version = await this.repository.bumpOrderVersion(tx, source.orderId);
          await this.recordSourceRevision(tx, agent, source, input.revisionNo, version);
        }
        if (located.attach) {
          await this.recordAttached(tx, agent, source, located.attach, located.replacedSourceId);
        }
        await this.refreshCopyStates(tx, source.orderId);
        await this.reconcileName(tx, agent, input.orderKey);
        // A copy that has just been brought to its original answers with the original's order id.
        ack.erpOrderId = String(await this.repository.currentOrderIdOfSource(tx, source.sourceId));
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
    return { ...(stored.receipt as unknown as RevisionAck), erpOrderId: String(source.orderId) };
  }

  /**
   * The source of this key: the existing one, or — for the first revision of a new key — a new source placed by
   * the rules of plan §4.9: the successor of a replaced agent's source, a copy joining its original (or the
   * original joining its copy) by the set of parts, otherwise a new order.
   */
  private async locateSource(
    tx: TransactionClient, agent: BazisAgentContext, input: StoreRevisionInput, order: ParsedBazisOrder, sameName: OrderRow[],
  ): Promise<{ source: SourceRow; createdOrder: boolean; becamePrimary: boolean;
    attach: 'fingerprint' | 'successor' | null; replacedSourceId: number | null }> {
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
      const wasPrimary = predecessorOrder.primarySourceId === predecessor.sourceId;
      if (wasPrimary) await this.repository.setPrimary(tx, predecessor.orderId, source.sourceId);
      return { source, createdOrder: false, becamePrimary: wasPrimary, attach: 'successor', replacedSourceId: predecessor.sourceId };
    }

    const orderDate = order.filesModifiedMin
      ? { date: order.filesModifiedMin.toISOString().slice(0, 10), source: 'files' as const }
      : { date: new Date().toISOString().slice(0, 10), source: 'received' as const };
    const targetId = resolveNewSource(
      { role, fingerprint: order.partFingerprint, day: dayNumber(orderDate.date) },
      await this.repository.pairingState(tx, sameName));
    if (targetId !== null) {
      const source = await this.repository.insertSource(tx, {
        orderId: targetId, agentId: agent.agentId, rootId: input.rootId, orderKey: input.orderKey, role,
        attachBasis: 'fingerprint',
        pairingBasis: role === 'workshop_copy' ? 'auto' : null, pairingState: role === 'workshop_copy' ? 'confirmed' : null,
      });
      if (role === 'intake') {
        // The copy came first and made the order; the original now owns the order fields. The pairing of the copy
        // is automatic all the same and is checked again like any other.
        for (const copy of (await this.repository.activeSources(tx, [targetId])).filter((row) => row.role === 'workshop_copy')) {
          await this.repository.updateSourcePairing(tx, copy.sourceId, { pairingBasis: 'auto', pairingState: 'confirmed' });
        }
      }
      return { source, createdOrder: false, becamePrimary: role === 'intake', attach: 'fingerprint', replacedSourceId: null };
    }

    const orderId = await this.repository.insertOrder(tx, order, orderDate);
    const source = await this.repository.insertSource(tx, {
      orderId, agentId: agent.agentId, rootId: input.rootId, orderKey: input.orderKey, role, attachBasis: 'own',
    });
    await this.repository.setPrimary(tx, orderId, source.sourceId);
    return { source, createdOrder: true, becamePrimary: true, attach: null, replacedSourceId: null };
  }

  /** `copy_state` of every non-primary source: is its set of parts still found in the primary source's history. */
  private async refreshCopyStates(tx: TransactionClient, orderId: number): Promise<void> {
    const order = await this.repository.lockOrder(tx, orderId);
    if (!order || order.primarySourceId === null) return;
    const history = await this.repository.sourceHistory(tx, order.primarySourceId);
    for (const source of await this.repository.activeSources(tx, [orderId])) {
      const state = source.sourceId === order.primarySourceId ? null
        : source.partFingerprint && history.has(source.partFingerprint) ? 'same' : 'differs';
      if (state !== source.copyState) await this.repository.updateSourcePairing(tx, source.sourceId, { copyState: state });
    }
  }

  /**
   * After every accepted revision: a standalone copy joins its only original, and every pairing ERP made itself is
   * checked again (plan §4.9, rules 4 and 5).
   */
  private async reconcileName(tx: TransactionClient, agent: BazisAgentContext, folderName: string): Promise<void> {
    const orders = await this.repository.lockOrdersOfName(tx, folderName);
    const plan = planPairing(await this.repository.pairingState(tx, orders));
    for (const move of plan.moves) {
      await this.moveSource(tx, agent, move.sourceId, move.fromOrderId, move.toOrderId);
    }
    for (const change of plan.states) {
      // A move above may have changed the picture for this source; states are settled on the next revision then.
      if (plan.moves.some((move) => move.toOrderId === change.orderId || move.fromOrderId === change.orderId)) continue;
      await this.repository.updateSourcePairing(tx, change.sourceId, { pairingBasis: 'auto', pairingState: change.state });
      const version = await this.repository.bumpOrderVersion(tx, change.orderId);
      const event = change.state === 'ambiguous' ? 'source_pairing_ambiguous' : 'source_pairing_confirmed';
      await this.repository.audit(tx, {
        event: `bazis_saw.${event}`, entityId: change.orderId, actor: { kind: 'agent', agent }, source: BAZIS_AGENT_AUDIT_SOURCE,
        after: { pairingBasis: 'auto', pairingState: change.state, candidateOrderIds: change.candidateOrderIds },
        dims: { orderId: change.orderId, sourceId: change.sourceId, cause: { reason: 'pairing_recheck' } },
      });
      await this.repository.outbox(tx, `bazis_saw.${event}`, `bazis_saw_source:${change.sourceId}:pairing:v${version}`,
        change.orderId, { sourceId: change.sourceId, pairingState: change.state, candidateOrderIds: change.candidateOrderIds },
        agentEnvelope(agent));
    }
  }

  /** A standalone copy joins its original: the copy's order has no working source left and is merged away. */
  private async moveSource(tx: TransactionClient, agent: BazisAgentContext, sourceId: number, fromOrderId: number, toOrderId: number): Promise<void> {
    await this.repository.updateSourcePairing(tx, sourceId, {
      orderId: toOrderId, attachBasis: 'fingerprint', pairingBasis: 'auto', pairingState: 'confirmed',
    });
    const remaining = await this.repository.activeSources(tx, [fromOrderId]);
    let merged = false;
    let closedAutoLinkId: number | null = null;
    if (remaining.length === 0) {
      ({ closedAutoLinkId } = await this.repository.markMerged(tx, fromOrderId, toOrderId));
      merged = true;
    } else {
      await this.reassignPrimary(tx, agent, fromOrderId, 'moved');
    }
    await this.reassignPrimary(tx, agent, toOrderId, 'moved');
    await this.refreshCopyStates(tx, toOrderId);
    // A manual cutting choice made on the copy's order goes with it; the original keeps its own choice for a folder.
    const cuttingChoices = merged ? await this.repository.carryCuttingChoices(tx, fromOrderId, toOrderId) : { carried: [], dropped: [] };
    const version = await this.repository.bumpOrderVersion(tx, toOrderId);
    await this.repository.enqueueMatch(tx, 'order', String(toOrderId), { reason: 'source_moved', sourceId, requestId: agent.requestId });
    await this.repository.audit(tx, {
      event: 'bazis_saw.source_moved', entityId: toOrderId, actor: { kind: 'agent', agent }, source: BAZIS_AGENT_AUDIT_SOURCE,
      before: { orderId: fromOrderId }, after: { orderId: toOrderId, basis: 'fingerprint', merged, closedAutoLinkId },
      dims: { orderId: toOrderId, relatedOrderId: fromOrderId, sourceId, linkId: closedAutoLinkId, cause: { reason: 'pairing_reconcile' } },
    });
    await this.repository.outbox(tx, 'bazis_saw.source_moved', `bazis_saw_source:${sourceId}:moved:${toOrderId}:v${version}`,
      toOrderId, { sourceId, fromOrderId, basis: 'fingerprint' }, agentEnvelope(agent));
    if (merged) {
      await this.repository.audit(tx, {
        event: 'bazis_saw.order_merged', entityId: fromOrderId, actor: { kind: 'agent', agent }, source: BAZIS_AGENT_AUDIT_SOURCE,
        after: { mergedIntoOrderId: toOrderId, closedAutoLinkId, cuttingChoicesCarried: cuttingChoices.carried,
          cuttingChoicesDropped: cuttingChoices.dropped },
        dims: { orderId: fromOrderId, relatedOrderId: toOrderId, sourceId, linkId: closedAutoLinkId },
      });
      await this.repository.outbox(tx, 'bazis_saw.order_merged', `bazis_saw_order:${fromOrderId}:merged:${toOrderId}`,
        fromOrderId, { mergedIntoOrderId: toOrderId }, agentEnvelope(agent));
      if (closedAutoLinkId !== null) {
        // The automatic link of the merged copy is closed with it: whoever follows the links hears of it too.
        await this.repository.audit(tx, {
          event: 'bazis_saw.onec_link_removed', entityId: fromOrderId, actor: { kind: 'agent', agent }, source: BAZIS_AGENT_AUDIT_SOURCE,
          before: { linkId: closedAutoLinkId, kind: 'linked', origin: 'auto' }, after: null, metadata: { reason: 'merged', mergedIntoOrderId: toOrderId },
          dims: { orderId: fromOrderId, relatedOrderId: toOrderId, linkId: closedAutoLinkId, cause: { reason: 'merged' } },
        });
        await this.repository.outbox(tx, 'bazis_saw.onec_unlinked', `bazis_saw_link:${closedAutoLinkId}:removed`, fromOrderId,
          { linkId: closedAutoLinkId, kind: 'linked', origin: 'auto', reason: 'merged' }, agentEnvelope(agent));
      }
    }
  }

  /** Chooses the primary source again and, when it changed, reads the order fields from its current revision. */
  private async reassignPrimary(tx: TransactionClient, agent: BazisAgentContext, orderId: number, reason: string): Promise<void> {
    const order = (await this.repository.lockOrder(tx, orderId))!;
    const sources = await this.repository.activeSources(tx, [orderId]);
    const primary = choosePrimary(sources);
    if (primary === null || primary === order.primarySourceId) return;
    const source = sources.find((row) => row.sourceId === primary)!;
    const body = await this.repository.latestRevisionBody(tx, primary);
    if (!body) {
      await this.repository.setPrimary(tx, orderId, primary);
      return;
    }
    const document = parseBazisOrder(gunzipSync(body, { maxOutputLength: BAZIS_REVISION_MAX_UNCOMPRESSED_BYTES }), source.orderKey);
    const change = await this.repository.applyPrimaryDocument(tx, orderId, document, primary);
    await this.repository.enqueueMatch(tx, 'order', String(orderId), { reason: 'primary_changed', sourceId: primary, requestId: agent.requestId });
    await this.recordPrimaryChange(tx, agent, orderId, order.primarySourceId, primary, reason, Number(change.after.version), change);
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
    tx: TransactionClient, agent: BazisAgentContext, source: SourceRow, basis: 'fingerprint' | 'successor', replacedSourceId: number | null,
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
    tx: TransactionClient, agent: BazisAgentContext, orderId: number, before: number | null, after: number, reason: string,
    version: number, change?: { before: Record<string, unknown>; after: Record<string, unknown> },
  ): Promise<void> {
    await this.repository.audit(tx, {
      event: 'bazis_saw.primary_source_changed', entityId: orderId, actor: { kind: 'agent', agent }, source: BAZIS_AGENT_AUDIT_SOURCE,
      before: { primarySourceId: before, ...(change ? { order: change.before } : {}) },
      after: { primarySourceId: after, reason, ...(change ? { order: change.after } : {}) },
      dims: { orderId, sourceId: after },
    });
    await this.repository.outbox(tx, 'bazis_saw.primary_source_changed', `bazis_saw_order:${orderId}:primary:v${version}`,
      orderId, { previousSourceId: before, sourceId: after, reason }, agentEnvelope(agent));
  }
}
