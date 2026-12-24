import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { auditService } from '../../common/audit/audit.service';
import { ApiError } from '../../common/errors/api-error';
import { DatabaseService } from '../../database/database.service';
import type { DatabaseClient, TransactionClient } from '../../database/database.types';
import type { CurrentUser } from '../../permissions/current-user';
import { PermissionsService } from '../../permissions/permissions.service';
import { PgOnecRepository } from '../onec-agent/adapters/pg-onec-repository';
import { OnecCommandCompletionHooks, type OnecCommandCompletion } from '../onec-agent/application/onec-command-completion-hooks';
import { OnecCommandsService } from '../onec-agent/application/onec-commands.service';
import { checkCommandPayload } from '../onec-agent/domain/onec-commands';
import { OnecRuntimeConfigService } from '../onec-agent/onec-runtime-config.service';
import { PERSONAL_DATA_TTL_MS } from '../onec-agent/domain/onec-etl';
import {
  ONEC_WRITE_ACTIVE_STATES, ONEC_WRITE_SOURCE_MODULE, TERMINAL_COMMAND_STATUSES,
  type AttemptDecision, type OnecWriteIntentState, type TerminalCommandStatus, type WriteIssue,
} from '../onec-agent/domain/onec-write';
import { ONEC_WRITE_KINDS, type OnecWriteKind, type WriteDuplicates, type WritePayload } from './onec-write-kind';

const SOURCE = 'erp_onec_write';
/** The 1C sets of the duplicate check must have been accepted within this time (plan R8 §3.1, §13.10). */
export const ONEC_WRITE_MIRROR_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60_000;
/** A terminal command the relay has not handled within this time is handled by the sweeper (plan R4 §5 N5). */
const SWEEP_GRACE_MS = 60_000;
const SWEEP_BATCH = 50;
/** An attempt the agent received (or leased) and has not answered for this long is closed with an unknown outcome. */
export const ONEC_WRITE_OVERDUE_MS = 2 * 60 * 60 * 1000;

const RETRYABLE_RESULTS = new Set(['dead_letter', 'expired', 'cancelled', 'expired_undelivered']);

interface IntentRow {
  intent_id: string;
  source_id: string;
  agent_id: string;
  entity_type: string;
  entity_id: string;
  command_family: string;
  command_type: string;
  erp_key: string;
  generation: number;
  approved_payload: WritePayload;
  approved_payload_hash: string;
  state: OnecWriteIntentState;
  result_ref: string | null;
  result_code: string | null;
  result_facts: Record<string, unknown> | null;
  last_attempt_id: string | null;
  evidence_seq: number;
  client_request_key: string;
  approved_by: string;
  approved_at: Date;
  resolved_by: string | null;
  resolved_at: Date | null;
  updated_at: Date;
}

interface AttemptRow {
  attempt_id: string;
  intent_id: string;
  attempt_no: number;
  command_id: string;
  status: 'queued' | 'finished';
  result_status: string | null;
  result_code: string | null;
  outcome_unknown: boolean;
  result_sha256: string | null;
  decision: string | null;
  created_at: Date;
  finished_at: Date | null;
}

export interface WriteContext { requestId: string; correlationId?: string | null }

/**
 * ERP → 1C writes (plans spec_erp/plans/1c-agent/2026-12-21-…-c3 and 2026-12-23-…-c4): the intent and attempt model of plan
 * R4 §1, common to every kind of written entity (`OnecWriteKind`: a client → its counterparty, a film → its nomenclature).
 *
 * Lock order everywhere: the intent row, then the advisory key of the 1C object, then the entity row. The commands that do
 * not touch an intent (manual link, autolink, merge, catalog import) take the key and the row and only READ the intent, so
 * no cycle. The creation itself locks the entity row before it inserts its intent; a manual link locks the same row before
 * it reads the intents — the two are serialized by that row.
 */
@Injectable()
export class OnecWriteService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OnecWriteService.name);
  private sweepTimer: NodeJS.Timeout | null = null;
  private sweeping = false;

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(OnecCommandsService) private readonly commands: OnecCommandsService,
    @Inject(PgOnecRepository) private readonly onec: PgOnecRepository,
    @Inject(OnecCommandCompletionHooks) private readonly hooks: OnecCommandCompletionHooks,
    @Inject(ONEC_WRITE_KINDS) private readonly kinds: readonly OnecWriteKind[],
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
    @Inject(OnecRuntimeConfigService) private readonly runtime: OnecRuntimeConfigService,
  ) {}

  onModuleInit(): void {
    this.hooks.register({ sourceModule: ONEC_WRITE_SOURCE_MODULE, onCompleted: (tx, completion) => this.onCompleted(tx, completion) });
    if (process.env.NODE_ENV === 'test' || !this.database.isConfigured) return;
    this.sweepTimer = setInterval(() => { void this.sweep(); }, SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  kindOf(entityType: string): OnecWriteKind {
    const kind = this.kinds.find((candidate) => candidate.entityType === entityType);
    if (!kind) throw new ApiError(404, 'ONEC_WRITE_NOT_FOUND', 'Запись в 1С не найдена');
    return kind;
  }

  // ------------------------------------------------------------------ read

  /** The card of an entity: its current write into 1C (if any) and what a new one would send — nothing is changed. */
  async state(entityType: string, entityId: number, user: CurrentUser) {
    const kind = this.kindOf(entityType);
    // One snapshot: the entity, the write, its attempts and the flags never come from different moments.
    return this.database.transaction((tx) => this.stateIn(tx, kind, entityId, user), { isolation: 'repeatable read' });
  }

  private async stateIn(db: DatabaseClient, kind: OnecWriteKind, entityId: number, user: CurrentUser) {
    const entity = await kind.read(db, entityId, false);
    const intent = await this.latestIntent(db, kind, entityId);
    const attempts = intent ? await this.attempts(db, intent.intent_id) : [];
    // No preview while a write holds the entity or after 1C created its object (a second one is never sent).
    const blocked = intent !== null && ((ONEC_WRITE_ACTIVE_STATES as readonly string[]).includes(intent.state) || intent.state === 'succeeded');
    const preview = entity.ref === null && !blocked ? await this.preview(db, kind, entityId, user, await this.findWriteAgent(db, kind)) : null;
    return {
      entityType: kind.entityType,
      entityId,
      entityName: entity.name,
      linked: entity.ref !== null,
      intent: intent ? await this.intentView(db, intent, attempts, withDataOf(kind, user)) : null,
      preview,
    };
  }

  // ------------------------------------------------------------------ create

  /**
   * Creates the intent and its first attempt in one transaction, after every check repeated under the lock of the entity:
   * the rights, no link, no live intent, a fresh 1C copy, no such object in 1C, the payload the user saw (its hash) and,
   * when 1C has similar objects, the person's confirmation of exactly that list (`confirmedSimilarHash`).
   */
  async create(
    entityType: string, entityId: number, body: { expectedPayloadHash: string; confirmedSimilarHash?: string }, idempotencyKey: string,
    user: CurrentUser, given: WriteContext,
  ) {
    const kind = this.kindOf(entityType);
    const userId = Number(user.id);
    // One correlation from the request through the command to its result (a caller without one gets a new one).
    const ctx: WriteContext = { ...given, correlationId: uuidOrNull(given.correlationId) ?? randomUUID() };
    const replay = (repeat: IntentRow) => {
      if (repeat.entity_type !== kind.entityType || Number(repeat.entity_id) !== entityId || repeat.command_type !== kind.commandType
          || repeat.approved_payload_hash !== body.expectedPayloadHash) {
        throw new ApiError(409, 'ONEC_WRITE_IDEMPOTENCY_CONFLICT', 'Ключ запроса уже использован для другой записи в 1С');
      }
      return { intentId: repeat.intent_id, created: false };
    };
    const result = await this.database.transaction(async (tx) => {
      await this.requireRights(tx, kind, userId);
      const earlier = await this.intentByRequestKey(tx, userId, idempotencyKey);
      if (earlier) return replay(earlier);
      const entity = await kind.read(tx, entityId, true);
      // A concurrent request with the same key committed while this one waited for the entity: replay it.
      const raced = await this.intentByRequestKey(tx, userId, idempotencyKey);
      if (raced) return replay(raced);
      if (entity.issues.length > 0) throw new ApiError(422, 'ONEC_WRITE_NOT_READY', entity.issues[0]!.message, { issues: entity.issues });
      if (entity.ref !== null) throw new ApiError(409, 'ONEC_WRITE_ALREADY_LINKED', kind.texts.alreadyLinked);
      const previous = await this.latestIntent(tx, kind, entityId);
      if (previous && (ONEC_WRITE_ACTIVE_STATES as readonly string[]).includes(previous.state)) {
        throw new ApiError(409, 'ONEC_WRITE_IN_PROGRESS', kind.texts.inProgress);
      }
      if (previous?.state === 'succeeded') {
        // 1C has an object with the key of this entity: a second one is never created; link it by hand instead.
        throw new ApiError(409, 'ONEC_WRITE_ALREADY_CREATED', kind.texts.alreadyCreated, { refKey1c: previous.result_ref });
      }
      this.requireIntegrationEnabled();
      const agent = await this.writeAgent(tx, kind);
      if (previous) await this.refuseUnappliedEvidence(tx, previous.intent_id);
      // The states of the 1C sets the duplicate check relies on stay as read until the commit (a revocation or a new
      // snapshot waits for us) — the order of the autolink.
      await tx.query(`SELECT 1 FROM onec_etl_entity_state WHERE source_id = $1 AND entity_code = ANY($2::text[])
                       ORDER BY source_id, entity_code FOR SHARE`, [agent.sourceId, kind.mirrorSets.map((set) => set.code)]);
      const preview = await this.preview(tx, kind, entityId, user, agent);
      if (preview.stale) throw new ApiError(409, 'ONEC_MIRROR_STALE', kind.texts.mirrorStale, { stale: preview.stale });
      if (preview.issues.length > 0) throw new ApiError(422, 'ONEC_WRITE_NOT_READY', preview.issues[0]!.message, { issues: preview.issues });
      if (preview.payloadHash !== body.expectedPayloadHash) {
        throw new ApiError(409, 'ONEC_WRITE_PAYLOAD_CHANGED', kind.texts.payloadChanged, { payloadHash: preview.payloadHash });
      }
      if (preview.duplicateFound) {
        throw new ApiError(409, 'ONEC_WRITE_CANDIDATES_FOUND', kind.texts.duplicateFound, { candidates: preview.candidates });
      }
      // The confirmation is about the list the person saw: another list (a new 1C object meanwhile) asks again.
      if (preview.similarHash !== null && preview.similarHash !== body.confirmedSimilarHash) {
        throw new ApiError(409, 'ONEC_WRITE_SIMILAR_UNCONFIRMED', kind.texts.similarUnconfirmed, { similar: preview.similar, similarHash: preview.similarHash });
      }
      const intentId = randomUUID();
      const generation = (await tx.query<{ g: number }>(
        `SELECT COALESCE(max(generation), 0)::int AS g FROM onec_write_intents WHERE entity_type = $3 AND entity_id = $1 AND command_family = $2`,
        [entityId, kind.family, kind.entityType])).rows[0]!.g + 1;
      await tx.query('SAVEPOINT onec_write_intent');
      try {
        await tx.query(
          `INSERT INTO onec_write_intents (intent_id, source_id, agent_id, entity_type, entity_id, command_family, command_type, erp_key, generation,
                                           approved_payload, approved_payload_hash, entity_snapshot, cross_check, state, client_request_key, approved_by)
           VALUES ($1, $2, $3, $15, $4, $5, $6, $7, $8, $9::jsonb, $10, $11::jsonb, $12::jsonb, 'in_flight', $13, $14)`,
          [intentId, agent.sourceId, agent.agentId, entityId, kind.family, kind.commandType, preview.payload.erpKey, generation,
            JSON.stringify(preview.payload), preview.payloadHash, JSON.stringify(entity.snapshot),
            JSON.stringify({ checkedAt: new Date().toISOString(), candidates: 0, mirror: 'fresh', confirmedSimilar: preview.similar }), idempotencyKey, userId,
            kind.entityType],
        );
      } catch (error) {
        // The same key used at the same moment for another entity of this user: never a 500, never a second write.
        const failure = error as { code?: string; constraint?: string };
        if (failure.code === '23505' && failure.constraint === 'ux_onec_write_intents_request_key') {
          await tx.query('ROLLBACK TO SAVEPOINT onec_write_intent');
          throw new ApiError(409, 'ONEC_WRITE_IDEMPOTENCY_CONFLICT', 'Ключ запроса уже использован для другой записи в 1С');
        }
        // A late answer of 1C revived the previous write of this entity meanwhile.
        if (failure.code === '23505' && (failure.constraint === 'ux_onec_write_intents_live_key' || failure.constraint === 'ux_onec_write_intents_operation')) {
          await tx.query('ROLLBACK TO SAVEPOINT onec_write_intent');
          throw new ApiError(409, 'ONEC_WRITE_IN_PROGRESS', kind.texts.inProgress);
        }
        throw error;
      }
      const attempt = await this.queueAttempt(tx, { intentId, agentId: agent.agentId, payload: preview.payload, hash: preview.payloadHash, kind, entityId, attemptNo: 1, user, ctx });
      const where = { agentId: agent.agentId, sourceId: agent.sourceId };
      await this.audit(tx, 'onec.write.approved', { intentId, kind, entityId, user, ctx, where, commandId: attempt.commandId, state: 'in_flight',
        after: { commandType: kind.commandType, generation, ...kind.approvalFacts(preview.payload), confirmedSimilar: preview.similar.map((item) => item.refKey1c) } });
      await this.audit(tx, 'onec.write.attempt_queued', { intentId, kind, entityId, user, ctx, where, commandId: attempt.commandId, state: 'in_flight', after: { attemptNo: 1 } });
      return { intentId, created: true };
    });
    return { ...result, ...(await this.intentById(this.database, result.intentId, withDataOf(kind, user))) };
  }

  // ------------------------------------------------------------------ retry / resolve

  /**
   * A new attempt with the same frozen payload (plan R4 §1 «Повтор»): only while the intent is in flight or its outcome is
   * unknown and its last attempt has ended. `expectedAttemptNo` — the last attempt the user saw: a repeat of the same
   * click finds the attempt it created and returns it.
   */
  async retry(intentId: string, expectedAttemptNo: number, user: CurrentUser, given: WriteContext) {
    const kind = await this.kindOfIntent(intentId);
    const userId = Number(user.id);
    const ctx: WriteContext = { ...given, correlationId: uuidOrNull(given.correlationId) ?? randomUUID() };
    await this.database.transaction(async (tx) => {
      await this.requireRights(tx, kind, userId);
      const intent = await this.lockIntent(tx, intentId);
      const attempts = await this.attempts(tx, intentId);
      const last = attempts[attempts.length - 1];
      // The same click again: the attempt it created is already the last one (and was created by this user).
      if (last && last.attempt_no === expectedAttemptNo + 1 && Number((await tx.query<{ requested_by: string }>(
        'SELECT requested_by FROM onec_write_attempts WHERE attempt_id = $1', [last.attempt_id])).rows[0]?.requested_by) === userId) return;
      if (!last || last.attempt_no !== expectedAttemptNo) throw new ApiError(409, 'ONEC_WRITE_CHANGED', 'Состояние записи изменилось — обновите страницу');
      if (intent.state !== 'in_flight' && intent.state !== 'outcome_unknown') {
        throw new ApiError(409, 'ONEC_WRITE_NOT_RETRYABLE', 'Эту запись нельзя повторить');
      }
      if (last.status !== 'finished') throw new ApiError(409, 'ONEC_WRITE_ATTEMPT_OPEN', 'Предыдущая попытка ещё не завершена');
      if (!(last.outcome_unknown || (last.result_status !== null && RETRYABLE_RESULTS.has(last.result_status)))) {
        throw new ApiError(409, 'ONEC_WRITE_NOT_RETRYABLE', 'Эту запись нельзя повторить');
      }
      await this.refuseUnappliedEvidence(tx, intentId);
      // 1C has already said that the object is there (to an earlier attempt or to an earlier write). A retry repeats the approval
      // without looking for duplicates again, so it is never the way on from such an answer: the write is cancelled or resolved
      // and a new one passes every check of a creation. The commands of the entity are held by the check above.
      if ((await this.existsRefusals(tx, kind, intent)).length > 0) throw new ApiError(409, 'ONEC_WRITE_EXISTS_REFUSED', kind.texts.existsRefused);
      this.requireIntegrationEnabled();
      // Only the agent of the intent may execute it (the 1C key lives in its base); a blocked one would hold the attempt.
      const active = (await tx.query("SELECT 1 FROM onec_agents WHERE agent_id = $1 AND status = 'active'", [intent.agent_id])).rows.length > 0;
      if (!active) throw new ApiError(409, 'ONEC_WRITE_AGENT_BLOCKED', 'Агент 1С этой записи заблокирован — повтор невозможен');
      const attempt = await this.queueAttempt(tx, {
        intentId, agentId: intent.agent_id, payload: intent.approved_payload, hash: intent.approved_payload_hash,
        kind, entityId: Number(intent.entity_id), attemptNo: last.attempt_no + 1, user, ctx,
      });
      await tx.query(`UPDATE onec_write_intents SET state = 'in_flight', updated_at = now() WHERE intent_id = $1`, [intentId]);
      await this.audit(tx, 'onec.write.retried', {
        intentId, kind, entityId: Number(intent.entity_id), user, ctx, where: whereOf(intent), commandId: attempt.commandId, state: 'in_flight',
        before: { state: intent.state }, after: { attemptNo: last.attempt_no + 1 },
      });
    });
    return this.intentById(this.database, intentId, withDataOf(kind, user));
  }

  /**
   * «Разрешить» (plan R8 §13.8): a person who looked into 1C decides an intent whose outcome is unknown or needs
   * reconciliation — link the object they found (it must be in the 1C copy and free), keep the link the entity has, or
   * state that 1C has nothing.
   * The only command the reservation of the entity lets through. One transaction: the decision, the link, the audit.
   */
  async resolve(
    intentId: string, body: { action: 'link'; refKey1c: string; replaceLink?: true } | { action: 'keep' } | { action: 'absent' } | { action: 'cancel' },
    expected: { state: string; attemptNo: number; evidenceSeq: number }, user: CurrentUser, given: WriteContext,
  ) {
    const kind = await this.kindOfIntent(intentId);
    const userId = Number(user.id);
    const ctx: WriteContext = { ...given, correlationId: uuidOrNull(given.correlationId) ?? randomUUID() };
    const linkedEntity = await this.database.transaction(async (tx): Promise<number | null> => {
      await this.requireRights(tx, kind, userId);
      const intent = await this.lockIntent(tx, intentId);
      const attempts = await this.attempts(tx, intentId);
      // The decision is about what the person saw: the same state AND the same last attempt (a retry in between that
      // ended the same way is new evidence the person has not looked at).
      if (intent.state !== expected.state || (attempts[attempts.length - 1]?.attempt_no ?? 0) !== expected.attemptNo
          || intent.evidence_seq !== expected.evidenceSeq) {
        throw new ApiError(409, 'ONEC_WRITE_CHANGED', 'Состояние записи изменилось — обновите страницу');
      }
      const open = attempts.some((attempt) => attempt.status === 'queued');
      if (open) throw new ApiError(409, 'ONEC_WRITE_ATTEMPT_OPEN', 'Попытка ещё не завершена — дождитесь её результата');
      // An answer of 1C stored but not applied yet is evidence the person has not seen: the commands are held (a result
      // being stored waits for this decision) and any unapplied answer refuses it.
      await this.refuseUnappliedEvidence(tx, intentId);
      const entityId = Number(intent.entity_id);
      if (body.action === 'cancel') {
        // A write that never reached 1C may be dropped: in flight, every attempt ended with proof of no effect (none was
        // received by the agent without an answer). Anything else is a decision about 1C — «link» or «absent».
        if (intent.state !== 'in_flight') throw new ApiError(409, 'ONEC_WRITE_NOT_RESOLVABLE', 'Отменить можно только запись, не дошедшую до 1С');
        if (await this.unprovenAttempts(tx, intentId, null) > 0) {
          throw new ApiError(409, 'ONEC_WRITE_OUTCOME_UNKNOWN', 'Неизвестно, создан ли объект в 1С — проверьте в 1С и используйте «Связать» или «В 1С нет»');
        }
        await tx.query(`UPDATE onec_write_intents SET state = 'cancelled', result_code = 'CANCELLED', resolved_by = $2, resolved_at = now(), updated_at = now()
                         WHERE intent_id = $1`, [intentId, userId]);
        await this.audit(tx, 'onec.write.cancelled', { intentId, kind, entityId, user, ctx, where: whereOf(intent), state: 'cancelled', before: { state: intent.state } });
        return null;
      }
      if (intent.state !== 'needs_reconciliation' && intent.state !== 'outcome_unknown') {
        throw new ApiError(409, 'ONEC_WRITE_NOT_RESOLVABLE', 'Эту запись не нужно разрешать');
      }
      if (body.action === 'absent') {
        // «1C has nothing» cannot stand next to a link of the entity to a 1C object.
        if ((await kind.read(tx, entityId, true)).ref !== null) throw new ApiError(409, kind.linkedCode, kind.texts.linkedNow);
        await tx.query(
          `UPDATE onec_write_intents SET state = 'failed_final', result_code = 'RESOLVED_ABSENT', result_ref = NULL, result_facts = NULL,
                  resolved_by = $2, resolved_at = now(), updated_at = now()
            WHERE intent_id = $1`, [intentId, userId]);
        await this.audit(tx, 'onec.write.resolved', { intentId, kind, entityId, user, ctx, where: whereOf(intent), state: 'failed_final', before: { state: intent.state }, after: { action: 'absent' } });
        return null;
      }
      const close = async (ref: string, action: 'link' | 'keep') => {
        await tx.query(
          `UPDATE onec_write_intents SET state = 'succeeded', result_ref = $2::uuid, result_code = 'RESOLVED_LINKED', result_facts = NULL, resolved_by = $3, resolved_at = now(),
                  updated_at = now() WHERE intent_id = $1`, [intentId, ref, userId]);
        await this.audit(tx, 'onec.write.resolved', { intentId, kind, entityId, user, ctx, where: whereOf(intent), state: 'succeeded', before: { state: intent.state }, after: { action, refKey1c: ref } });
      };
      if (body.action === 'keep') {
        // The link the entity has at this moment, under its row lock — never the one the card was showing: somebody may have
        // changed it meanwhile, and «keep» must not bring the old one back.
        const current = (await kind.read(tx, entityId, true)).ref;
        if (current === null) throw new ApiError(409, 'ONEC_WRITE_CHANGED', 'Связи с 1С уже нет — обновите страницу');
        await close(current, 'keep');
        return null;
      }
      const ref = body.refKey1c.toLowerCase();
      // The rule of an ordinary link, and it stays so until the commit (the row of the copy is held).
      const known = await kind.offersRef(tx, Number(intent.source_id), ref);
      // The object the entity already holds may be kept even if the copy no longer offers it.
      const current = (await kind.read(tx, entityId, false)).ref;
      const held = current === ref;
      if (!known && !held) throw kind.unknownRefError();
      // Another object in place of the current link is said in so many words: a card that has not seen the current link (or an
      // earlier version of it, whose «Оставить» sent the ref it was showing) looks again instead of bringing an old link back.
      if (current !== null && !held && body.replaceLink !== true) throw new ApiError(409, 'ONEC_WRITE_CHANGED', 'Связь с 1С изменилась — обновите страницу');
      const linked = await kind.link(tx, {
        id: entityId, refKey1c: ref, code: null, requestedBy: userId, intentId, commandId: null, requestId: ctx.requestId, correlationId: ctx.correlationId ?? null,
        actor: { id: user.id, username: user.username, role: user.role }, allowReplace: true,
      });
      if (typeof linked === 'object') throw kind.conflictError(linked.conflict);
      await close(ref, 'link');
      return linked === 'linked' ? entityId : null;
    });
    if (linkedEntity !== null) kind.afterLinked(linkedEntity, user, ctx.requestId); // committed
    return this.intentById(this.database, intentId, withDataOf(kind, user));
  }

  // ------------------------------------------------------------------ results

  /** Hook of the outbox relay (plan R4 §5): runs in the relay transaction; idempotent by command and result body. */
  async onCompleted(tx: DatabaseClient, completion: OnecCommandCompletion): Promise<void> {
    const ids = (await tx.query<{ intent_id: string }>('SELECT intent_id FROM onec_write_attempts WHERE command_id = $1', [completion.commandId])).rows[0];
    if (!ids) return;
    await this.processCommand(tx, ids.intent_id, completion.commandId);
  }

  /**
   * The same handler from the stored command (plan R4 §5 N5), for:
   * - attempts whose command ended but were never decided (relay lost or retries exhausted; local `cancelled` /
   *   `expired_undelivered`, which produce no outbox event);
   * - attempts decided by a local status whose command later got a result body of the agent (a late answer).
   * Never queues a business command. A failure is logged, never thrown out of the timer.
   */
  async sweep(): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    let handled = 0;
    try {
      const rows = (await this.database.query<{ intent_id: string; command_id: string }>(
        `SELECT a.intent_id, a.command_id FROM onec_write_attempts a JOIN onec_agent_commands c ON c.command_id = a.command_id
          WHERE c.updated_at < now() - ($2::int * interval '1 millisecond')
            AND ((a.status = 'queued' AND c.status = ANY($1::text[]))
                 OR (c.result_sha256 IS NOT NULL AND a.result_sha256 IS DISTINCT FROM c.result_sha256))
          ORDER BY a.created_at LIMIT $3`,
        [[...TERMINAL_COMMAND_STATUSES], SWEEP_GRACE_MS, SWEEP_BATCH])).rows;
      for (const row of rows) {
        try {
          await this.database.transaction((tx) => this.processCommand(tx, row.intent_id, row.command_id));
          handled += 1;
        } catch (error) {
          this.logger.warn(`1C write sweep of command ${row.command_id} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const overdue = (await this.database.query<{ intent_id: string; command_id: string }>(
        `SELECT a.intent_id, a.command_id FROM onec_write_attempts a JOIN onec_agent_commands c ON c.command_id = a.command_id
          WHERE a.status = 'queued' AND c.result_sha256 IS NULL AND c.status IN ('leased', 'received')
            AND COALESCE(c.received_at, c.leased_at) < now() - ($1::bigint * interval '1 millisecond')
          ORDER BY a.created_at LIMIT $2`, [ONEC_WRITE_OVERDUE_MS, SWEEP_BATCH])).rows;
      for (const row of overdue) {
        try {
          await this.database.transaction((tx) => this.closeOverdue(tx, row.intent_id, row.command_id));
          handled += 1;
        } catch (error) {
          this.logger.warn(`1C write overdue close of command ${row.command_id} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      this.logger.warn(`1C write sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.sweeping = false;
    }
    return handled;
  }

  /**
   * Decides one attempt by the evidence of its command — the agent's result body when there is one, otherwise the local
   * terminal status — and moves the intent. The same evidence is never applied twice (`result_sha256`); a body that
   * arrives after a local cancel or expiry is new evidence and is applied.
   */
  private async processCommand(tx: DatabaseClient, intentId: string, commandId: string): Promise<void> {
    const intent = await this.lockIntent(tx, intentId);
    const attempt = (await tx.query<AttemptRow>('SELECT * FROM onec_write_attempts WHERE command_id = $1 FOR UPDATE', [commandId])).rows[0];
    if (!attempt) return;
    const command = (await tx.query<{ status: string; result_body: string | null; result_sha256: string | null; agent_id: string; correlation_id: string | null }>(
      'SELECT status, result_body, result_sha256, agent_id, correlation_id FROM onec_agent_commands WHERE command_id = $1', [commandId])).rows[0];
    if (!command) return;
    const evidence = command.result_sha256 ?? null;
    const bodyStatus = evidence ? resultStatusOf(command.result_body) : null;
    const localTerminal = (TERMINAL_COMMAND_STATUSES as readonly string[]).includes(command.status);
    if (!bodyStatus && !localTerminal) return; // still with the agent (the overdue rule handles a silent one)
    if (attempt.status === 'finished' && attempt.result_sha256 === evidence && attempt.result_status !== 'overdue') return; // applied already
    const effective = bodyStatus ?? (command.status as TerminalCommandStatus);
    const decision = this.kindOf(intent.entity_type).decide(effective, evidence ? command.result_body : null, intent.erp_key, intent.approved_payload_hash);
    await this.recordEvidence(tx, intent, attempt.attempt_id, {
      resultStatus: effective, code: decisionCode(decision), decision: decision.kind, sha: evidence,
    });
    const ctx: WriteContext = { requestId: `onec-write:${commandId}`, correlationId: command.correlation_id ?? commandId };
    await this.applyDecision(tx, intent, attempt, decision, command.agent_id, commandId, ctx);
  }

  /** The evidence of one attempt is stored, and the write's evidence sequence grows (a prepared decision becomes stale). */
  private async recordEvidence(
    tx: DatabaseClient, intent: IntentRow, attemptId: string,
    input: { resultStatus: string; code: string | null; decision: AttemptDecision['kind']; sha: string | null },
  ): Promise<void> {
    await tx.query(
      `UPDATE onec_write_attempts SET status = 'finished', result_status = $2, result_code = $3, outcome_unknown = $4, result_sha256 = $5,
              decision = $6, finished_at = COALESCE(finished_at, now())
        WHERE attempt_id = $1`,
      [attemptId, input.resultStatus, input.code, input.decision === 'outcome_unknown', input.sha, input.decision],
    );
    await tx.query('UPDATE onec_write_intents SET evidence_seq = evidence_seq + 1, updated_at = now() WHERE intent_id = $1', [intent.intent_id]);
    intent.evidence_seq += 1;
  }

  /**
   * Moves the write by the decision of one attempt. Rules:
   * - a success of any attempt links the client (or, if that is impossible, a person reconciles);
   * - anything that is not proof of «no effect» (unknown, a key conflict, an unreadable document) keeps the client held
   *   and asks a person — whichever attempt it came from;
   * - a refusal releases the client only when every attempt has such proof (`unprovenAttempts`);
   * - an attempt that ended without an answer leaves the write waiting for «Повторить» — or for a person when another
   *   attempt has no proof.
   */
  private async applyDecision(
    tx: DatabaseClient, intent: IntentRow, attempt: AttemptRow, decision: AttemptDecision, agentId: string, commandId: string, ctx: WriteContext,
  ): Promise<void> {
    const kind = this.kindOf(intent.entity_type);
    const entityId = Number(intent.entity_id);
    const requestedBy = Number(intent.approved_by);
    const intentId = intent.intent_id;
    const move = (state: OnecWriteIntentState, result: { code: string | null; ref: string | null; facts: Record<string, unknown> | null }) =>
      this.transition(tx, intent, state, result, commandId, ctx);

    if (intent.state === 'succeeded' || intent.state === 'needs_reconciliation') {
      if (decision.kind !== 'succeeded') return; // recorded on the attempt; a person already decides or 1C already created
      if (intent.result_ref !== null && intent.result_ref !== decision.ref) {
        await this.reopenForSecondObject(tx, kind, intent, decision.ref, commandId, ctx);
        await this.onec.recordIncident(tx, { agentId, kind: 'onec_write_two_successes', dedupeKey: `onec_write_two_successes:${commandId}`, details: { state: intent.state } });
        return;
      }
      // Only the reconciliation that waited for exactly this unknown attempt closes by itself — and only when no other answer
      // of 1C for this client is stored and not applied yet (it may name another object): otherwise a person decides.
      if (intent.state === 'needs_reconciliation' && intent.result_code === 'EARLIER_ATTEMPT_UNPROVEN' && intent.result_ref === null) {
        if (await this.hasUnappliedEvidence(tx, intentId)) {
          await tx.query(
            `UPDATE onec_write_intents SET result_code = 'LATE_EVIDENCE', result_ref = $2::uuid,
                    result_facts = COALESCE(result_facts, '{}'::jsonb) || $3::jsonb, updated_at = now() WHERE intent_id = $1`,
            [intentId, decision.ref, JSON.stringify({ objectCode: decision.code, otherAnswersPending: true })]);
          return;
        }
        await this.linkOrReconcile(tx, intent, decision, move, 'LATE_SUCCESS', commandId, ctx);
      }
      return;
    }

    if (intent.state === 'failed_final' || intent.state === 'cancelled') {
      if (decision.kind === 'failed_final' || decision.kind === 'retryable') return;
      // 1C has (or may have) something for the key of this client after all. A newer live write of the client will meet
      // the same key in 1C (`DUPLICATE_ERP_KEY`) — it carries the matter; otherwise this write holds the client again.
      await this.onec.recordIncident(tx, { agentId, kind: 'onec_write_late_success', dedupeKey: `onec_write_late_evidence:${commandId}`, details: { state: intent.state } });
      const lateRef = decision.kind === 'succeeded' ? decision.ref : null;
      const facts = decision.kind === 'succeeded' ? { objectCode: decision.code } : { evidence: decision.kind };
      // The client is held by exactly one live write (the live-key index): a newer live write carries this evidence, so a
      // person decides with it in view — it can no longer be cancelled or released as if 1C had nothing.
      let live = await this.liveIntentOf(tx, intent);
      if (!live) {
        // a new generation is inserted under this row lock
        const gone = await this.lockEntity(tx, kind, entityId);
        if (gone) {
          // The entity was deleted or merged into another one after the write had ended: there is nothing to hold or to link
          // (and no card to decide on). The answer stays on the write (its ref and code), with the incident above for a
          // person — never a failure repeated by the relay, never a reservation nobody can release.
          await move('failed_final', { code: `LATE_EVIDENCE_ENTITY_${gone.toUpperCase()}`, ref: lateRef, facts });
          return;
        }
        live = await this.liveIntentOf(tx, intent);
      }
      if (!live) {
        await move('needs_reconciliation', { code: 'LATE_EVIDENCE', ref: lateRef, facts });
        return;
      }
      await this.holdForEarlierEvidence(tx, live, lateRef, facts, commandId, ctx);
      return;
    }

    // in_flight / outcome_unknown
    switch (decision.kind) {
      case 'succeeded':
        await this.linkOrReconcile(tx, intent, decision, move, decision.via === 'duplicate_key' ? 'DUPLICATE_ERP_KEY' : null, commandId, ctx);
        return;
      case 'needs_reconciliation':
        await move('needs_reconciliation', { code: decision.code, ref: decision.ref, facts: null });
        return;
      case 'outcome_unknown':
        await move('outcome_unknown', { code: decision.code, ref: null, facts: null });
        return;
      case 'failed_final': {
        if (intent.last_attempt_id !== attempt.attempt_id) return; // an older attempt's refusal: the newer one decides
        if (await this.unprovenAttempts(tx, intentId, attempt.attempt_id) > 0) {
          await move('needs_reconciliation', { code: 'EARLIER_ATTEMPT_UNPROVEN', ref: null, facts: { refusal: decision.code, candidates: decision.candidates } });
          return;
        }
        await move('failed_final', { code: decision.code, ref: null, facts: { candidates: decision.candidates } });
        return;
      }
      case 'retryable': {
        if (intent.last_attempt_id !== attempt.attempt_id) return;
        if (await this.unprovenAttempts(tx, intentId, null) > 0) {
          // No answer, and some attempt may have created it: a person looks (retry stays possible).
          await move('outcome_unknown', { code: decision.code, ref: null, facts: null });
          return;
        }
        const auditId = await auditService.record(tx, {
          event: 'onec.write.attempt_ended', entityType: 'onec_write_intent', entityId: intentId,
          actorUserId: null, actorUsername: 'system:onec-write', actorRole: 'system', requestId: ctx.requestId, source: SOURCE,
          ...relatedOf(kind.entityType, entityId), relatedUserId: requestedBy,
          after: { attemptNo: attempt.attempt_no, resultCode: decision.code, state: intent.state },
          metadata: { intentId, commandId, commandType: intent.command_type, correlationId: ctx.correlationId ?? null },
        });
        await this.onec.insertAuditLink(tx, auditId, { actorKind: 'system', ...whereOf(intent), commandId, requestId: ctx.requestId, correlationId: uuidOrNull(ctx.correlationId) });
        return;
      }
    }
  }

  /**
   * An answer of 1C stored but not applied yet is evidence the person has not seen: the commands of the intent are held
   * (a result being stored waits for this decision) and any unapplied answer refuses it.
   */
  private async refuseUnappliedEvidence(tx: DatabaseClient, intentId: string): Promise<void> {
    if (await this.hasUnappliedEvidence(tx, intentId)) throw new ApiError(409, 'ONEC_WRITE_CHANGED', 'Пришёл новый ответ 1С — обновите страницу');
  }

  /** Any write of the same client and family has an answer of 1C stored but not applied yet (commands held). */
  private async hasUnappliedEvidence(tx: DatabaseClient, intentId: string): Promise<boolean> {
    // Every write of the same client and family: an answer for an earlier generation matters as much as one for this.
    const pending = (await tx.query<{ pending: boolean }>(
      `SELECT a.result_sha256 IS DISTINCT FROM c.result_sha256 AS pending
         FROM onec_write_intents me
         JOIN onec_write_intents i ON i.entity_type = me.entity_type AND i.entity_id = me.entity_id AND i.command_family = me.command_family
         JOIN onec_write_attempts a ON a.intent_id = i.intent_id
         JOIN onec_agent_commands c ON c.command_id = a.command_id
        WHERE me.intent_id = $1 ORDER BY c.command_id FOR SHARE OF c`, [intentId])).rows.some((row) => row.pending);
    return pending;
  }

  /** The row lock of the entity; not null — it is gone for writes: deleted, or merged into another one. */
  private async lockEntity(tx: DatabaseClient, kind: OnecWriteKind, entityId: number): Promise<'deleted' | 'merged' | null> {
    try {
      return (await kind.read(tx, entityId, true)).merged ? 'merged' : null;
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 404) return 'deleted';
      throw error;
    }
  }

  /**
   * 1C has a second object for a write that already has one: a person decides. When the write had succeeded and its entity
   * is gone meanwhile, there is nobody to decide for — the write stays finished and keeps both refs.
   */
  private async reopenForSecondObject(tx: DatabaseClient, kind: OnecWriteKind, intent: IntentRow, otherRef: string, commandId: string, ctx: WriteContext): Promise<void> {
    const gone = intent.state === 'succeeded' ? await this.lockEntity(tx, kind, Number(intent.entity_id)) : null;
    await this.transition(tx, intent, gone ? 'succeeded' : 'needs_reconciliation',
      { code: gone ? `TWO_SUCCESSES_ENTITY_${gone.toUpperCase()}` : 'TWO_SUCCESSES', ref: intent.result_ref, facts: { otherRef } }, commandId, ctx);
  }

  /** Another live write of the same entity and family. */
  private async liveIntentOf(tx: DatabaseClient, intent: IntentRow): Promise<IntentRow | null> {
    return (await tx.query<IntentRow>(
      `SELECT * FROM onec_write_intents WHERE entity_type = $4 AND entity_id = $1 AND command_family = $2 AND intent_id <> $3
          AND state NOT IN ('failed_final', 'cancelled') ORDER BY generation DESC LIMIT 1 FOR UPDATE`,
      [intent.entity_id, intent.command_family, intent.intent_id, intent.entity_type])).rows[0] ?? null;
  }

  /** A live write learns of evidence of an earlier generation (1C has, or may have, an object for the same key). */
  private async holdForEarlierEvidence(
    tx: DatabaseClient, live: IntentRow, lateRef: string | null, facts: Record<string, unknown>, commandId: string, ctx: WriteContext,
  ): Promise<void> {
    await tx.query('UPDATE onec_write_intents SET evidence_seq = evidence_seq + 1, updated_at = now() WHERE intent_id = $1', [live.intent_id]);
    live.evidence_seq += 1;
    if (live.state === 'succeeded') {
      if (lateRef !== null && live.result_ref !== lateRef) {
        await this.reopenForSecondObject(tx, this.kindOf(live.entity_type), live, lateRef, commandId, ctx);
      }
      return;
    }
    if (live.state === 'needs_reconciliation') {
      // A person already decides: the earlier evidence joins it — the write never closes by itself any more (only
      // `EARLIER_ATTEMPT_UNPROVEN` without a ref does), and a second ref is a contradiction.
      const code = lateRef !== null && live.result_ref !== null && live.result_ref !== lateRef ? 'TWO_SUCCESSES' : 'LATE_EVIDENCE';
      await tx.query(
        `UPDATE onec_write_intents SET result_code = $2, result_ref = COALESCE(result_ref, $3::uuid),
                result_facts = COALESCE(result_facts, '{}'::jsonb) || $4::jsonb, updated_at = now() WHERE intent_id = $1`,
        [live.intent_id, code, lateRef, JSON.stringify({ earlierGeneration: true, otherRef: lateRef })]);
      return;
    }
    await this.transition(tx, live, 'needs_reconciliation', { code: 'LATE_EVIDENCE', ref: lateRef, facts: { ...facts, earlierGeneration: true } }, commandId, ctx);
  }

  private async linkOrReconcile(
    tx: DatabaseClient, intent: IntentRow, decision: Extract<AttemptDecision, { kind: 'succeeded' }>,
    move: (state: OnecWriteIntentState, result: { code: string | null; ref: string | null; facts: Record<string, unknown> | null }) => Promise<void>,
    code: string | null, commandId: string, ctx: WriteContext,
  ): Promise<void> {
    const linked = await this.kindOf(intent.entity_type).link(tx as TransactionClient, {
      id: Number(intent.entity_id), refKey1c: decision.ref, code: decision.code, requestedBy: Number(intent.approved_by),
      intentId: intent.intent_id, commandId, requestId: ctx.requestId, correlationId: ctx.correlationId ?? null,
    });
    if (typeof linked === 'object') {
      await move('needs_reconciliation', { code: `LINK_${linked.conflict.toUpperCase()}`, ref: decision.ref, facts: { via: decision.via } });
      return;
    }
    await move('succeeded', { code, ref: decision.ref, facts: { objectCode: decision.code, via: decision.via } });
  }

  /**
   * Overdue attempts (plan R4 §5): the agent received the command and has not answered for a long time. The attempt is
   * closed as `overdue` with an unknown outcome — the write asks a person (or a retry with the same key); a late answer
   * is still applied (its body is new evidence).
   */
  private async closeOverdue(tx: DatabaseClient, intentId: string, commandId: string): Promise<void> {
    const intent = await this.lockIntent(tx, intentId);
    const attempt = (await tx.query<AttemptRow & { command_status: string; command_correlation: string | null }>(
      `SELECT a.*, c.status AS command_status, c.correlation_id AS command_correlation
         FROM onec_write_attempts a JOIN onec_agent_commands c ON c.command_id = a.command_id
        WHERE a.command_id = $1 AND a.status = 'queued' AND c.result_sha256 IS NULL AND c.status IN ('leased', 'received')
          AND COALESCE(c.received_at, c.leased_at) < now() - ($2::bigint * interval '1 millisecond')
        FOR UPDATE OF a, c`, [commandId, ONEC_WRITE_OVERDUE_MS])).rows[0];
    if (!attempt) return;
    const ctx: WriteContext = { requestId: `onec-write:${commandId}`, correlationId: attempt.command_correlation ?? commandId };
    // A lease the agent never acknowledged would be offered again later: the command is retired first (a late result is
    // still accepted for a cancelled command). A received command cannot be offered again.
    if (attempt.command_status === 'leased') {
      await this.commands.cancelBySystem(tx, commandId, 'system:onec-write', { requestId: ctx.requestId, correlationId: uuidOrNull(ctx.correlationId), reason: 'onec_write_overdue' });
    }
    await this.recordEvidence(tx, intent, attempt.attempt_id, { resultStatus: 'overdue', code: 'OVERDUE', decision: 'outcome_unknown', sha: null });
    const agentId = intent.agent_id;
    await this.applyDecision(tx, intent, attempt, { kind: 'outcome_unknown', code: 'OVERDUE' }, agentId, commandId, ctx);
  }

  /**
   * Other attempts of the intent without proof of «no effect»: the agent received the command (a lease was issued) and
   * no answer of 1C came, or the answer said the outcome is unknown.
   */
  private async unprovenAttempts(tx: DatabaseClient, intentId: string, exceptAttemptId: string | null): Promise<number> {
    // Proof of «no effect» is affirmative and per attempt: its applied decision is a refusal of 1C (`failed_final`) or it
    // ended without an answer and was never received by the agent (`retryable`, no lease). Everything else is unproven:
    // open, a success, an unknown outcome, a key conflict, an answer stored but not applied yet, no answer after a lease.
    const row = (await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM onec_write_attempts a JOIN onec_agent_commands c ON c.command_id = a.command_id
        WHERE a.intent_id = $1 AND ($2::uuid IS NULL OR a.attempt_id <> $2)
          AND NOT (a.status = 'finished' AND a.result_sha256 IS NOT DISTINCT FROM c.result_sha256
                   AND (a.decision = 'failed_final' OR (a.decision = 'retryable' AND (c.result_sha256 IS NOT NULL OR c.lease_count = 0))))`,
      [intentId, exceptAttemptId])).rows[0];
    return row?.n ?? 0;
  }

  private async transition(
    tx: DatabaseClient, intent: IntentRow, state: OnecWriteIntentState,
    result: { code: string | null; ref: string | null; facts: Record<string, unknown> | null },
    commandId: string, ctx: WriteContext,
  ): Promise<void> {
    const entityId = Number(intent.entity_id);
    const requestedBy = Number(intent.approved_by);
    await tx.query(
      `UPDATE onec_write_intents SET state = $2, result_code = $3, result_ref = COALESCE($4::uuid, result_ref),
              result_facts = COALESCE($5::jsonb, result_facts), updated_at = now() WHERE intent_id = $1`,
      [intent.intent_id, state, result.code, result.ref, result.facts === null ? null : JSON.stringify(result.facts)],
    );
    const event = state === 'succeeded' ? 'onec.write.succeeded' : state === 'failed_final' ? 'onec.write.failed'
      : state === 'outcome_unknown' ? 'onec.write.outcome_unknown' : 'onec.write.needs_reconciliation';
    const auditId = await auditService.record(tx, {
      event, entityType: 'onec_write_intent', entityId: intent.intent_id,
      actorUserId: null, actorUsername: 'system:onec-write', actorRole: 'system', requestId: ctx.requestId, source: SOURCE,
      ...relatedOf(intent.entity_type, entityId), relatedUserId: requestedBy,
      statusField: 'state', statusCode: state,
      before: { state: intent.state },
      after: { state, resultCode: result.code, refKey1c: result.ref },
      metadata: { intentId: intent.intent_id, commandId, commandType: intent.command_type, correlationId: ctx.correlationId ?? null },
    });
    await this.onec.insertAuditLink(tx, auditId, {
      actorKind: 'system', ...whereOf(intent), commandId, requestId: ctx.requestId, correlationId: uuidOrNull(ctx.correlationId),
    });
    if (state !== 'succeeded') {
      // Domain event for the notification engine (plan R4 §7): one per intent and state, whatever the number of deliveries.
      await tx.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
         VALUES ('onec.write.attention', 'onec_write_intent', $1, $2::jsonb, $3) ON CONFLICT DO NOTHING`,
        [intent.intent_id, JSON.stringify({
          eventId: randomUUID(), eventType: 'onec.write.attention', intentId: intent.intent_id, commandType: intent.command_type,
          entityType: intent.entity_type, entityId, ...(intent.entity_type === 'client' ? { clientId: entityId } : { filmId: entityId }), state, resultCode: result.code, requestedBy,
          actor: 'system', actorUserId: null, requestId: ctx.requestId, correlationId: ctx.correlationId ?? null, source: SOURCE,
        }), `onec-write:${intent.intent_id}:${state}`],
      );
    }
  }

  // ------------------------------------------------------------------ helpers

  private async queueAttempt(
    tx: DatabaseClient,
    input: { intentId: string; agentId: string; payload: WritePayload; hash: string; kind: OnecWriteKind; entityId: number; attemptNo: number; user: CurrentUser; ctx: WriteContext },
  ): Promise<{ attemptId: string; commandId: string }> {
    const { command } = await this.commands.enqueue(tx, {
      agentId: input.agentId,
      commandType: input.kind.commandType,
      payload: input.payload,
      orderingKey: `${input.kind.entityType}:${input.entityId}`,
      correlationId: isUuid(input.ctx.correlationId) ? input.ctx.correlationId : null,
      requestedBy: { userId: input.user.id, displayName: input.user.username },
      sourceModule: ONEC_WRITE_SOURCE_MODULE,
      sourceEntityType: input.kind.entityType,
      sourceEntityId: String(input.entityId),
      idempotencyKey: `onec-write:${input.intentId}:${input.attemptNo}`,
    });
    if (command.payloadHash !== input.hash) throw new Error('1C write: the queued payload differs from the approved one');
    const attemptId = randomUUID();
    await tx.query(
      `INSERT INTO onec_write_attempts (attempt_id, intent_id, attempt_no, command_id, payload_hash, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [attemptId, input.intentId, input.attemptNo, command.commandId, input.hash, Number(input.user.id)],
    );
    await tx.query('UPDATE onec_write_intents SET last_attempt_id = $2, updated_at = now() WHERE intent_id = $1', [input.intentId, attemptId]);
    return { attemptId, commandId: command.commandId };
  }

  /** No new admission while the 1C integration is switched off (the agent could not fetch it; results still apply). */
  private requireIntegrationEnabled(): void {
    if (!this.runtime.get().enabled) throw new ApiError(422, 'ONEC_INTEGRATION_DISABLED', 'Интеграция с 1С выключена');
  }

  /** Rights read again in the transaction (a revocation either waits for the commit or is seen here). */
  private async requireRights(tx: DatabaseClient, kind: OnecWriteKind, userId: number): Promise<void> {
    await tx.query('SELECT version FROM permissions_state WHERE id = true FOR SHARE');
    const snapshot = await this.permissions.loadUserAuthorization(userId, tx);
    if (!snapshot || !snapshot.isActive || !kind.permissions.every((permission) => snapshot.permissions.includes(permission))) {
      throw new ApiError(403, 'FORBIDDEN', 'Недостаточно прав для записи в 1С');
    }
  }

  /** The agent that executes ERP writes: the only active agent with the command of the kind in its published configuration. */
  private async writeAgent(client: DatabaseClient, kind: OnecWriteKind): Promise<{ agentId: string; sourceId: number }> {
    const found = await this.findWriteAgent(client, kind);
    if (found === 'none') throw new ApiError(422, 'ONEC_WRITE_NOT_ENABLED', kind.texts.notEnabled);
    if (found === 'ambiguous') throw new ApiError(422, 'ONEC_WRITE_AGENT_AMBIGUOUS', kind.texts.agentAmbiguous);
    return found;
  }

  private async findWriteAgent(client: DatabaseClient, kind: OnecWriteKind): Promise<{ agentId: string; sourceId: number } | 'none' | 'ambiguous'> {
    const rows = (await client.query<{ agent_id: string; source_id: string }>(
      `SELECT a.agent_id, a.source_id FROM onec_agents a
         JOIN onec_agent_config_versions v ON v.agent_id = a.agent_id AND v.status = 'published'
        WHERE a.status = 'active' AND (v.configuration_canonical::jsonb -> 'commandTypes') ? $1
        ORDER BY a.agent_id`, [kind.commandType])).rows;
    if (rows.length === 0) return 'none';
    if (rows.length > 1) return 'ambiguous';
    return { agentId: rows[0]!.agent_id, sourceId: Number(rows[0]!.source_id) };
  }

  /**
   * What would be sent, whether the 1C copy is fresh enough to look for duplicates (R8 §3.1, §13.10), the objects 1C already
   * has (they refuse the creation, R8 §3.2) and the similar ones (they need the person's confirmation).
   */
  private async preview(
    client: DatabaseClient, kind: OnecWriteKind, entityId: number, user: CurrentUser, agent: { agentId: string; sourceId: number } | 'none' | 'ambiguous',
  ) {
    const entity = await kind.read(client, entityId, false);
    const built = await kind.payload(client, entity);
    const issues: WriteIssue[] = [...built.issues];
    const checked = checkCommandPayload(built.payload);
    if (!checked.ok) issues.push({ code: checked.code, message: checked.message });
    issues.push(...entity.issues);
    if (!this.runtime.get().enabled) issues.push({ code: 'ONEC_INTEGRATION_DISABLED', message: 'Интеграция с 1С выключена' });
    if (agent === 'none') issues.push({ code: 'ONEC_WRITE_NOT_ENABLED', message: kind.texts.notEnabled });
    if (agent === 'ambiguous') issues.push({ code: 'ONEC_WRITE_AGENT_AMBIGUOUS', message: kind.texts.agentAmbiguous });
    // The copy of the source the write would go to; without an agent there is nothing to compare with.
    const stale = typeof agent === 'object' ? await this.mirrorStale(client, kind, agent.sourceId) : null;
    if (typeof agent === 'object' && checked.ok && (await this.existsRefusals(client, kind, { entity_id: entityId, source_id: agent.sourceId, approved_payload: built.payload, approved_payload_hash: checked.hash })).some((refusal) => refusal.pending)) {
      issues.push({ code: 'ONEC_WRITE_EXISTS_PENDING', message: kind.texts.existsPending });
    }
    const found = typeof agent === 'object' ? await kind.duplicates(client, entity, agent.sourceId) : { blocking: [], similar: [] };
    // Which object of 1C matches the entity is 1C data: shown only with the data right of the kind.
    const withData = withDataOf(kind, user);
    return {
      payload: built.payload,
      payloadHash: checked.ok ? checked.hash : null,
      issues,
      stale,
      // Without the right to see 1C data: only that such an object exists, never which one.
      candidates: withData ? found.blocking : [],
      duplicateFound: found.blocking.length > 0,
      similar: withData ? found.similar : [],
      /** Null — nothing similar; otherwise the creation must send it back as the confirmation of this list. */
      similarHash: found.similar.length > 0 ? similarHashOf(found.similar, checked.ok ? checked.hash : '') : null,
      ready: issues.length === 0 && stale === null && found.blocking.length === 0,
    };
  }

  /**
   * The refusals of 1C «the object is already there» for this payload or one it would not tell apart (`sameObject`), from any
   * attempt of any write of the entity: a late refusal changes no finished write, and a later generation may have been
   * cancelled. `pending` — the 1C copy is not newer than the answer, so the duplicate check cannot see the object yet and the
   * answer itself keeps a creation refused (R8 §3.2). Newer is what was published, not what was tried: a personal set by its
   * accepted `snapshot_version`, another one by a read that ended well.
   */
  private async existsRefusals(
    client: DatabaseClient, kind: OnecWriteKind, request: { entity_id: string | number; source_id: string | number; approved_payload: WritePayload; approved_payload_hash: string },
  ): Promise<Array<{ pending: boolean }>> {
    const refused = (await client.query<{ payload: WritePayload; hash: string; pending: boolean }>(
      `SELECT i.approved_payload AS payload, i.approved_payload_hash AS hash,
              EXISTS (SELECT 1 FROM unnest($6::text[], $7::boolean[]) AS need(code, personal)
                       WHERE NOT EXISTS (SELECT 1 FROM onec_etl_entity_state s WHERE s.source_id = i.source_id AND s.entity_code = need.code
                                            AND CASE WHEN need.personal THEN s.revoked_at IS NULL AND s.snapshot_version > COALESCE(c.result_received_at, a.finished_at)
                                                     ELSE s.last_status = 'done' AND s.last_snapshot_at > COALESCE(c.result_received_at, a.finished_at) END)) AS pending
         FROM onec_write_intents i JOIN onec_write_attempts a ON a.intent_id = i.intent_id JOIN onec_agent_commands c ON c.command_id = a.command_id
        WHERE i.entity_type = $1 AND i.entity_id = $2 AND i.command_family = $3 AND i.source_id = $4 AND a.result_code = $5`,
      [kind.entityType, request.entity_id, kind.family, request.source_id, kind.existsCode, kind.mirrorSets.map((set) => set.code), kind.mirrorSets.map((set) => set.personal)])).rows;
    return refused.filter((row) => row.hash === request.approved_payload_hash || kind.sameObject(row.payload, request.approved_payload));
  }

  /** Null when fresh; otherwise which set is stale. */
  private async mirrorStale(client: DatabaseClient, kind: OnecWriteKind, sourceId: number): Promise<string | null> {
    const rows = (await client.query<{ entity_code: string; accepted: boolean; live: boolean }>(
      `SELECT s.entity_code,
              COALESCE(s.last_status = 'done' AND s.last_snapshot_at >= now() - ($2::bigint * interval '1 millisecond'), false) AS accepted,
              COALESCE(s.revoked_at IS NULL AND s.snapshot_rejected_reason IS NULL AND s.snapshot_version IS NOT NULL
                       AND s.snapshot_version >= now() - ($3::bigint * interval '1 millisecond')
                       AND s.last_snapshot_at >= now() - ($2::bigint * interval '1 millisecond'), false) AS live
         FROM onec_etl_entity_state s
        WHERE s.entity_code = ANY($4::text[]) AND s.source_id = $1`,
      [sourceId, ONEC_WRITE_MIRROR_MAX_AGE_MS, PERSONAL_DATA_TTL_MS, kind.mirrorSets.map((set) => set.code)])).rows;
    for (const set of kind.mirrorSets) {
      const row = rows.find((candidate) => candidate.entity_code === set.code);
      if (!row || !(set.personal ? row.live : row.accepted)) return set.code;
    }
    return null;
  }

  private async latestIntent(client: DatabaseClient, kind: OnecWriteKind, entityId: number): Promise<IntentRow | null> {
    return (await client.query<IntentRow>(
      `SELECT * FROM onec_write_intents WHERE entity_type = $3 AND entity_id = $1 AND command_family = $2
        ORDER BY (state NOT IN ('failed_final', 'cancelled')) DESC, generation DESC LIMIT 1`, [entityId, kind.family, kind.entityType])).rows[0] ?? null;
  }

  private async intentByRequestKey(client: DatabaseClient, userId: number, key: string): Promise<IntentRow | null> {
    return (await client.query<IntentRow>('SELECT * FROM onec_write_intents WHERE approved_by = $1 AND client_request_key = $2', [userId, key])).rows[0] ?? null;
  }

  private async lockIntent(tx: DatabaseClient, intentId: string): Promise<IntentRow> {
    const intent = (await tx.query<IntentRow>('SELECT * FROM onec_write_intents WHERE intent_id = $1 FOR UPDATE', [intentId])).rows[0];
    if (!intent) throw new ApiError(404, 'ONEC_WRITE_NOT_FOUND', 'Запись в 1С не найдена');
    return intent;
  }

  private async attempts(client: DatabaseClient, intentId: string): Promise<AttemptRow[]> {
    return (await client.query<AttemptRow>('SELECT * FROM onec_write_attempts WHERE intent_id = $1 ORDER BY attempt_no', [intentId])).rows;
  }

  async intentById(client: DatabaseClient, intentId: string, withData = false) {
    const intent = (await client.query<IntentRow>('SELECT * FROM onec_write_intents WHERE intent_id = $1', [intentId])).rows[0];
    if (!intent) throw new ApiError(404, 'ONEC_WRITE_NOT_FOUND', 'Запись в 1С не найдена');
    return { intent: await this.intentView(client, intent, await this.attempts(client, intentId), withData) };
  }

  /** The kind never changes for an intent: read without a lock, the rights are checked by it inside the transaction. */
  private async kindOfIntent(intentId: string): Promise<OnecWriteKind> {
    return this.kindOf((await this.intentEntity(intentId))?.entityType ?? '');
  }

  /** The entity of an intent, for the route's rights check. */
  async intentEntity(intentId: string): Promise<{ entityType: string; entityId: number } | null> {
    const row = (await this.database.query<{ entity_type: string; entity_id: string }>(
      'SELECT entity_type, entity_id FROM onec_write_intents WHERE intent_id = $1', [intentId])).rows[0];
    return row ? { entityType: row.entity_type, entityId: Number(row.entity_id) } : null;
  }

  /** No internal ids of 1C or commands for people: the intent id stays only as the key of the actions (rules of the UI). */
  private async intentView(client: DatabaseClient, intent: IntentRow, attempts: AttemptRow[], withData: boolean) {
    const unproven = await this.unprovenAttempts(client, intent.intent_id, null);
    const last = attempts[attempts.length - 1] ?? null;
    const retryable = (intent.state === 'in_flight' || intent.state === 'outcome_unknown') && last !== null && last.status === 'finished'
      && (last.outcome_unknown || (last.result_status !== null && RETRYABLE_RESULTS.has(last.result_status)));
    const existsRefused = retryable && (await this.existsRefusals(client, this.kindOf(intent.entity_type), intent)).length > 0;
    const facts = intent.result_facts ?? {};
    return {
      intentId: intent.intent_id,
      commandType: intent.command_type,
      state: intent.state,
      resultCode: intent.result_code,
      // `counterpartyCode` — the writes of slice C3 before the second kind.
      objectCode: typeof facts.objectCode === 'string' ? facts.objectCode : typeof facts.counterpartyCode === 'string' ? facts.counterpartyCode : null,
      // Which object 1C named as existing is 1C data: only with the data right of the kind.
      candidates: withData && Array.isArray(facts.candidates) ? facts.candidates : [],
      approvedAt: intent.approved_at,
      updatedAt: intent.updated_at,
      attemptNo: last?.attempt_no ?? 0,
      attemptStatus: last?.status ?? null,
      attemptResult: last?.result_status ?? null,
      attemptCode: last?.result_code ?? null,
      canRetry: retryable && !existsRefused,
      // «Повторить» would be offered but for the answer of 1C «the object is already there» (the rule of `retry`).
      existsRefused,
      canResolve: (intent.state === 'needs_reconciliation' || intent.state === 'outcome_unknown') && last?.status !== 'queued',
      // «Отменить»: in flight, nothing open, every attempt proven to have created nothing (the rule of `resolve`).
      canCancel: intent.state === 'in_flight' && last !== null && last.status === 'finished' && unproven === 0,
      evidenceSeq: intent.evidence_seq,
    };
  }

  private async audit(
    tx: DatabaseClient, event: string,
    input: { intentId: string; kind: OnecWriteKind; entityId: number; user: CurrentUser; ctx: WriteContext; where: { agentId: string; sourceId: number };
      commandId?: string; state: OnecWriteIntentState; before?: Record<string, unknown>; after?: Record<string, unknown> },
  ): Promise<void> {
    const auditId = await auditService.record(tx, {
      event, entityType: 'onec_write_intent', entityId: input.intentId,
      actorUserId: Number(input.user.id), actorUsername: input.user.username, actorRole: input.user.role,
      requestId: input.ctx.requestId, source: SOURCE,
      ...relatedOf(input.kind.entityType, input.entityId),
      statusField: 'state', statusCode: input.state,
      before: input.before ?? null, after: input.after ?? null,
      metadata: { intentId: input.intentId, commandId: input.commandId ?? null, commandType: input.kind.commandType, correlationId: input.ctx.correlationId ?? null },
    });
    // Normalized links of the 1C module: the audit of a write is found by its command, agent and correlation.
    await this.onec.insertAuditLink(tx, auditId, {
      actorKind: 'user', ...input.where, commandId: input.commandId ?? null, requestId: input.ctx.requestId, correlationId: uuidOrNull(input.ctx.correlationId),
    });
  }
}

const withDataOf = (kind: OnecWriteKind, user: CurrentUser) => user.permissions.includes(kind.dataPermission);
/** Normalized audit dimensions of the written entity. */
const relatedOf = (entityType: string, entityId: number) => ({
  ...(entityType === 'client' ? { relatedClientId: entityId } : {}),
  relatedEntities: [{ entityType, entityId }],
});
/**
 * The confirmation «none of these is it» binds to what is being created and to what the person saw of every object (name, code,
 * who holds it), whatever the order of the list: another name of the entity is another question about the same list.
 */
const similarHashOf = (similar: WriteDuplicates['similar'], payloadHash: string) =>
  createHash('sha256').update(`${payloadHash}\n`).update(similar.map((item) => JSON.stringify(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))).sort().join('\n')).digest('hex');
const whereOf = (intent: Pick<IntentRow, 'agent_id' | 'source_id'>) => ({ agentId: intent.agent_id, sourceId: Number(intent.source_id) });
const uuidOrNull = (value: string | null | undefined): string | null => (isUuid(value) ? value : null);

/** The status the agent reported in a stored result body, when it is a terminal one. */
function resultStatusOf(body: string | null): TerminalCommandStatus | null {
  if (!body) return null;
  try {
    const status = (JSON.parse(body) as { status?: unknown }).status;
    return typeof status === 'string' && (TERMINAL_COMMAND_STATUSES as readonly string[]).includes(status) ? status as TerminalCommandStatus : null;
  } catch {
    return null;
  }
}

function decisionCode(decision: AttemptDecision): string | null {
  return decision.kind === 'succeeded' ? (decision.via === 'duplicate_key' ? 'DUPLICATE_ERP_KEY' : null) : decision.code;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: string | null | undefined): value is string => typeof value === 'string' && UUID.test(value);
