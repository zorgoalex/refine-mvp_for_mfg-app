import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { auditService } from '../../common/audit/audit.service';
import { DatabaseService } from '../../database/database.service';
import type { DatabaseClient, TransactionClient } from '../../database/database.types';
import type { CurrentUser } from '../../permissions/current-user';
import { PermissionsService } from '../../permissions/permissions.service';
import { evaluationUserFromSnapshot, type UserAuthorizationSnapshot } from '../../permissions/user-authorization-snapshot';
import { clientOrderReadScope } from '../clients-read/application/client-list-facts.service';
import { PERSONAL_DATA_TTL_MS } from '../onec-agent/domain/onec-etl';
import { heldByOnecWrite } from '../onec-agent/onec-write-reservation';
import {
  autoEligible, creationGroup, creationRowsSql, decisionHolds, decisionVersion, holdsNumber, isClientName, personTypeOf, SOURCES_COMPLETE, withoutNumbers,
  type CreationClient, type CreationGroup, type CreationRow,
} from './client-counterparty-creation.sql';
import { dropClientOnecCopy, type ContactsActor } from './supplier-onec-contacts.repository';

const SOURCE = 'erp_party_contacts';
const READ_TIMEOUT_MS = 60_000;
/** A 1C set older than this is not believed (the loads are hourly) — the rule of the writes into 1C. */
const SOURCES_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const RELATED_MAX = 50;
const BUSY_RETRIES = 3;
const BUSY_PAUSE_MS = 200;
export { CLIENT_NAME_MAX } from './client-counterparty-creation.sql';

/** The window: it shows the data of 1C counterparties and of the saw orders, and it creates and links clients. */
export const CREATION_WINDOW_PERMISSIONS = ['clients.view', 'clients.create', 'clients.update', 'clients.onec_data.view', 'bazis_saw_orders.view'] as const;
/** The background: it shows nothing to anybody. */
export const AUTOCREATE_PERMISSIONS = ['clients.view', 'clients.create', 'clients.update', 'clients.onec_data.view'] as const;

/** Automatic creations at most: in two hours, in a day. The total is a setting. */
export const AUTOCREATE_MAX_TWO_HOURS = 20;
export const AUTOCREATE_MAX_DAY = 60;

/**
 * Every input of the decision. SHARE ROW EXCLUSIVE stops the writers and another creation, not the readers; NOWAIT —
 * nothing is waited for while something is held. It is the FIRST statement of the transaction: the snapshot is taken
 * after it, so every writer that finished before is seen.
 */
const FREEZE = `LOCK TABLE clients, client_phones, client_merge_redirects, orders, order_onec_order_links, bazis_saw_orders, bazis_saw_order_onec_links,
  onec_documents, onec_etl_mirror_rows, onec_etl_entity_state, onec_write_intents IN SHARE ROW EXCLUSIVE MODE NOWAIT`;
/** Serialization failure, deadlock, lock not available: somebody works with the same data. */
const BUSY_CODES = new Set(['40001', '40P01', '55P03']);

/** A 1C counterparty of the saw orders without an ERP client. */
export interface CreationCandidate {
  refKey1c: string;
  /** As 1C has it; null — 1C has no name. */
  name: string | null;
  code: string | null;
  bin: string | null;
  phones: string[];
  personType: 'individual' | 'legal';
  sawOrders: number;
  lastOrderDate: string | null;
  group: CreationGroup;
  /** Another counterparty of 1C has the same name, BIN/IIN or phone. */
  twinInOnec: boolean;
  /** Another 1C base has the same key: nothing is created or linked, the link does not say which base it means. */
  keyInTwoBases: boolean;
  /** An order of it is not loaded from 1C yet: a match by an order may be missing. Neither automatic nor bulk. */
  ordersLoading: boolean;
  /** A write of ERP into 1C ended with this counterparty. */
  madeByErp: boolean;
  /** A write of ERP into 1C had the same name or phone, or a person chose this counterparty for it; it is not known to have created it. */
  sentByErp: boolean;
  /** A phone or another long number is typed into the name: nobody creates the client before a person looked at the name. */
  numberInName: boolean;
  /** That write is not finished: nothing is created or linked before its end. */
  heldByOnecWrite: boolean;
  autoEligible: boolean;
  clients: Array<Omit<CreationClient, 'lastLinkEvent'>>;
  /** A client matches exactly only by an order the reader may not see: it is not named, nothing is decided from here. */
  hiddenMatch: boolean;
  /** What the reader saw: the command works only while it still holds. */
  decisionVersion: string;
}

export interface CreationList {
  available: boolean;
  /** The 1C data are complete and fresh: «no matches» may be believed. */
  complete: boolean;
  candidates: CreationCandidate[];
}

export type CreateStatus =
  | 'created' | 'already' | 'changed' | 'name_taken' | 'name_required' | 'hidden_match' | 'key_in_two_bases' | 'bulk_refused' | 'busy' | 'unknown' | 'forbidden' | 'uncertain'
  /** Only the background: no longer eligible; the 1C data are not complete; the limit is reached. */
  | 'not_eligible' | 'onec_incomplete' | 'limit';
export type LinkStatus = 'linked' | 'already' | 'changed' | 'client_linked' | 'hidden_match' | 'key_in_two_bases' | 'busy' | 'unknown' | 'forbidden' | 'uncertain';

export interface CreateResult { refKey1c: string; status: CreateStatus; clientId: number | null; clientName: string | null }
export interface LinkResult { refKey1c: string; status: LinkStatus; clientId: number | null; clientName: string | null }

export interface AutoContext { passId: string; actorUserId: number; maxTotal: number }

export const toCreationCandidate = (row: CreationRow, complete: boolean): CreationCandidate => ({
  refKey1c: row.ref, name: row.name, code: row.code, bin: row.bin, phones: row.phones ?? [], personType: personTypeOf(row.kind),
  sawOrders: row.saw_orders, lastOrderDate: row.last_order_date, group: creationGroup(row), twinInOnec: row.twin_in_onec, keyInTwoBases: row.key_in_two_bases, ordersLoading: row.orders_loading,
  madeByErp: row.made_by_erp, sentByErp: row.sent_by_erp, numberInName: holdsNumber(row.name), heldByOnecWrite: row.held_by_onec_write, autoEligible: complete && autoEligible(row), clients: row.clients.map(({ lastLinkEvent: _event, ...client }) => client), hiddenMatch: false, decisionVersion: decisionVersion(row, complete),
});

/**
 * What the reader may know: that an ERP order of a client is a 1C order of the counterparty — only who sees every order.
 * For the others the sign goes, and a client found by it alone goes with it; the group stays (never «no matches»), and
 * the row says that something is hidden — whatever else is visible. The order of the clients is made again from what is
 * left: the first place of a client would tell of its hidden order.
 */
export function visibleTo(user: CurrentUser, candidate: CreationCandidate): CreationCandidate {
  if (clientOrderReadScope(user).kind === 'all') return candidate;
  const exactCount = (client: Pick<CreationClient, 'reasons'>) => client.reasons.filter((reason) => reason !== 'similar').length;
  const exactWithoutOrder = (reasons: CreationClient['reasons']) => reasons.some((reason) => reason !== 'similar' && reason !== 'order');
  return {
    ...candidate,
    hiddenMatch: candidate.clients.some((client) => client.exact && !exactWithoutOrder(client.reasons)),
    clients: candidate.clients
      .map((client) => ({ ...client, reasons: client.reasons.filter((reason) => reason !== 'order'), exact: exactWithoutOrder(client.reasons) }))
      .filter((client) => client.reasons.length > 0)
      .sort((a, b) => exactCount(b) - exactCount(a) || a.clientName.localeCompare(b.clientName, 'ru') || a.clientId - b.clientId),
  };
}

/** The service account may create now: active, a service account on an active role, with every right of the background. */
export function autocreateActor(snapshot: UserAuthorizationSnapshot | null): ContactsActor | null {
  if (!snapshot || !snapshot.isActive || !snapshot.isServiceAccount || !snapshot.roleIsActive) return null;
  if (!AUTOCREATE_PERMISSIONS.every((permission) => snapshot.permissions.includes(permission))) return null;
  return { id: String(snapshot.userId), username: snapshot.username, role: snapshot.roleCode };
}

/** The decision read again under the locks, or why there is none. */
type Decided<T> = { stop: T } | { row: CreationRow; actor: ContactsActor; user: CurrentUser | null };

/**
 * Clients of ERP made from 1C counterparties (plan spec_erp/plans/client-onec-autocreate/2026-12-23-…): the window and
 * the background. One protocol for both: the inputs are frozen first, the rights and the group are read again under the
 * locks, and nothing is waited for.
 */
@Injectable()
export class ClientFromCounterpartyRepository {
  private readonly logger = new Logger(ClientFromCounterpartyRepository.name);

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
  ) {}

  /** The 1C module, the saw orders and pg_trgm are installed, and the counterparties of 1C are loaded. */
  async available(client: DatabaseClient = this.database): Promise<boolean> {
    const installed = (await client.query<{ ok: boolean }>(
      `SELECT to_regclass('onec_etl_mirror_rows') IS NOT NULL AND to_regclass('onec_documents') IS NOT NULL AND to_regclass('bazis_saw_orders') IS NOT NULL
              AND to_regclass('onec_write_intents') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') AS ok`)).rows[0]?.ok === true;
    return installed && (await client.query(
      `SELECT 1 FROM onec_etl_entity_state s WHERE s.entity_code = 'counterparties'
          AND EXISTS (SELECT 1 FROM onec_etl_mirror_rows m WHERE m.source_id = s.source_id AND m.entity_code = 'counterparties') LIMIT 1`)).rows.length > 0;
  }

  /** Every counterparty of the saw orders without a client, with its group; the rows and `complete` are of one snapshot. */
  async list(series: string | null): Promise<CreationList> {
    return this.database.transaction(async (tx) => {
      await tx.query('SET TRANSACTION READ ONLY');
      if (!(await this.available(tx))) return { available: false, complete: false, candidates: [] };
      await tx.query(`SET LOCAL statement_timeout = '${READ_TIMEOUT_MS}ms'`);
      // Compiling this long statement costs several seconds, running it — two (stage, 24.12.2026).
      await tx.query('SET LOCAL jit = off');
      const rows = (await tx.query<CreationRow>(creationRowsSql(false), [series], { timeoutMs: READ_TIMEOUT_MS + 5_000 })).rows;
      const complete = await this.sourcesComplete(tx);
      return { available: true, complete, candidates: rows.map((row) => toCreationCandidate(row, complete)) };
    }, { isolation: 'repeatable read' });
  }

  /** The 1C data are complete and fresh enough to believe that nothing matches. */
  async sourcesComplete(client: DatabaseClient = this.database): Promise<boolean> {
    return (await client.query<{ ok: boolean }>(SOURCES_COMPLETE, [SOURCES_MAX_AGE_MS, PERSONAL_DATA_TTL_MS])).rows[0]?.ok === true;
  }

  /** How many clients the background may still create (counted by the audit: restarts and other processes do not reset it). */
  async autoAllowance(maxTotal: number, client: DatabaseClient = this.database): Promise<number> {
    const used = (await client.query<{ two_hours: number; day: number; total: number }>(
      `SELECT count(*) FILTER (WHERE created_at > now() - interval '2 hours')::int AS two_hours,
              count(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS day, count(*)::int AS total
         FROM audit_log WHERE event = 'client.created_from_counterparty' AND metadata_json->>'via' = 'auto'`)).rows[0];
    return Math.max(0, Math.min(AUTOCREATE_MAX_TWO_HOURS - used.two_hours, AUTOCREATE_MAX_DAY - used.day, maxTotal - used.total));
  }

  /**
   * The window: creates the client the person decided on. A busy moment is tried again a few times. `bulk` — one of several
   * chosen at once: nobody looked at each, so only without matches, only from complete data and only under the 1C name.
   */
  async create(
    input: { refKey1c: string; decisionVersion: string; clientName: string | null; bulk: boolean }, userId: number, requestId: string, series: string | null,
  ): Promise<CreateResult> {
    const { refKey1c } = input;
    return this.retried<CreateResult>({ refKey1c, status: 'busy', clientId: null, clientName: null }, 'uncertain', requestId, async (tx) => {
      const decided = await this.decide<CreateResult>(tx, refKey1c, series, userId, null, (status, holder) => ({ refKey1c, status, clientId: holder?.id ?? null, clientName: holder?.name ?? null }));
      if ('stop' in decided) return decided.stop;
      const stop = (status: CreateStatus): CreateResult => ({ refKey1c, status, clientId: null, clientName: null });
      const complete = await this.sourcesComplete(tx);
      if (!decisionHolds(decided.row, input.decisionVersion, complete)) return stop('changed');
      if (input.bulk && (!complete || decided.row.orders_loading || creationGroup(decided.row) !== 'new' || input.clientName !== null || holdsNumber(decided.row.name))) return stop('bulk_refused');
      if (decided.user && visibleTo(decided.user, toCreationCandidate(decided.row, complete)).hiddenMatch) return stop('hidden_match');
      // Never shortened here: the person did not see such a name.
      if (input.clientName === null && holdsNumber(decided.row.name)) return stop('name_required');
      const name = (input.clientName ?? decided.row.name ?? '').trim();
      if (!isClientName(name)) return stop('name_required');
      const clientId = await this.insert(tx, decided.row, name, decided.actor, requestId, 'window', null);
      return { refKey1c, status: 'created', clientId, clientName: name };
    });
  }

  /** The background: creates only what nobody has to think about, only from complete data, only within the limits. */
  async autoCreate(refKey1c: string, auto: AutoContext, series: string | null): Promise<CreateResult> {
    const requestId = `client-autocreate:${auto.passId}:${refKey1c}`;
    const stop = (status: CreateStatus): CreateResult => ({ refKey1c, status, clientId: null, clientName: null });
    try {
      return await this.database.transaction(async (tx) => {
        const decided = await this.decide<CreateResult>(tx, refKey1c, series, auto.actorUserId, auto, stop);
        if ('stop' in decided) return decided.stop;
        if (!(await this.sourcesComplete(tx))) return stop('onec_incomplete');
        if (!autoEligible(decided.row) || !decided.row.name) return stop('not_eligible');
        if ((await this.autoAllowance(auto.maxTotal, tx)) <= 0) return stop('limit');
        const name = decided.row.name.trim();
        const clientId = await this.insert(tx, decided.row, name, decided.actor, requestId, 'auto', auto.passId);
        return { refKey1c, status: 'created' as const, clientId, clientName: name };
      }, { isolation: 'serializable' });
    } catch (error) {
      const known = knownFailure(error);
      if (known) return stop(known);
      throw error;
    }
  }

  /** The window: links the counterparty to one of the clients shown for it. Never replaces a link of the client. */
  async link(input: { refKey1c: string; clientId: number; decisionVersion: string }, userId: number, requestId: string, series: string | null): Promise<LinkResult> {
    const { refKey1c, clientId } = input;
    return this.retried<LinkResult>({ refKey1c, status: 'busy', clientId: null, clientName: null }, 'uncertain', requestId, async (tx) => {
      const decided = await this.decide<LinkResult>(tx, refKey1c, series, userId, null, (status, holder) => ({ refKey1c, status, clientId: holder?.id ?? null, clientName: holder?.name ?? null }));
      if ('stop' in decided) return decided.stop;
      const stop = (status: LinkStatus): LinkResult => ({ refKey1c, status, clientId: null, clientName: null });
      // A client that matches stays a match whatever the other sets of 1C are: completeness is not asked again.
      if (!decisionHolds(decided.row, input.decisionVersion, true)) return stop('changed');
      const seen = decided.user ? visibleTo(decided.user, toCreationCandidate(decided.row, true)) : null;
      if (!seen || seen.hiddenMatch) return stop('hidden_match');
      const target = seen.clients.find((client) => client.clientId === clientId);
      if (!target) return stop('changed');
      if (target.linked) return stop('client_linked');
      // The row, never waited for: a card that holds it may be waiting for our table lock (review of the plan, round 3).
      const row = (await tx.query<{ ref: string | null }>('SELECT ref_key_1c AS ref FROM clients WHERE client_id = $1 FOR NO KEY UPDATE NOWAIT', [clientId])).rows[0];
      if (!row) return stop('changed');
      if (row.ref !== null) return stop('client_linked');
      if ((await heldByOnecWrite(tx, 'client', [clientId])).length > 0) return stop('busy');
      const { actor } = decided;
      await tx.query('UPDATE clients SET ref_key_1c = $2::uuid, edited_by = $3 WHERE client_id = $1', [clientId, refKey1c, Number(actor.id)]);
      const removedOnecContacts = await dropClientOnecCopy(tx, clientId, { actor, requestId, reason: 'relinked', via: 'creation_window' });
      const auditId = await this.auditLinked(tx, clientId, decided.row, actor, requestId, 'creation_window', { reasons: target.reasons, removedOnecContacts });
      await announce(tx, 'client.counterparty_linked', clientId, auditId, {
        refKey1c, via: 'creation_window', reasons: target.reasons, actorUserId: Number(actor.id), requestId, correlationId: requestId,
      });
      return { refKey1c, status: 'linked', clientId, clientName: target.clientName };
    });
  }

  /** Locks, rights and the row as it is now. The freeze comes first (see FREEZE). */
  private async decide<T>(
    tx: TransactionClient, refKey1c: string, series: string | null, userId: number, auto: AutoContext | null,
    stop: (status: 'forbidden' | 'busy' | 'already' | 'unknown' | 'key_in_two_bases', holder?: { id: number; name: string }) => T,
  ): Promise<Decided<T>> {
    await tx.query(FREEZE);
    await tx.query(`SET LOCAL lock_timeout = '2s'`); // the triggers of the insert write their queues
    await tx.query('SET LOCAL jit = off');
    const state = (await tx.query<{ version: string | number }>('SELECT version FROM permissions_state WHERE id = true FOR SHARE NOWAIT')).rows[0];
    if (!state || !(Number(state.version) >= 1)) return { stop: stop('busy') };
    await tx.query('SELECT 1 FROM users WHERE user_id = $1 FOR SHARE NOWAIT', [userId]);
    const snapshot = await this.permissions.loadUserAuthorization(userId, tx);
    const user = auto ? null : evaluationUserFromSnapshot(snapshot);
    const actor = auto ? autocreateActor(snapshot)
      : user && snapshot?.roleIsActive && CREATION_WINDOW_PERMISSIONS.every((permission) => user.permissions.includes(permission))
        ? { id: user.id, username: user.username, role: user.role } : null;
    if (!actor) return { stop: stop('forbidden') };
    const keyFree = (await tx.query<{ ok: boolean }>('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok', [`client-counterparty:${refKey1c}`])).rows[0]?.ok;
    if (!keyFree) return { stop: stop('busy') };
    const holder = (await tx.query<{ client_id: string; client_name: string }>(
      'SELECT client_id, client_name::text AS client_name FROM clients WHERE ref_key_1c = $1::uuid', [refKey1c])).rows[0];
    if (holder) return { stop: stop('already', { id: Number(holder.client_id), name: holder.client_name }) };
    const row = (await tx.query<CreationRow>(creationRowsSql(true), [series, refKey1c])).rows[0];
    if (!row) return { stop: stop('unknown') };
    if (row.key_in_two_bases) return { stop: stop('key_in_two_bases') };
    if (row.held_by_onec_write) return { stop: stop('busy') };
    return { row, actor, user };
  }

  private async insert(
    tx: TransactionClient, row: CreationRow, name: string, actor: ContactsActor, requestId: string, via: 'window' | 'auto', passId: string | null,
  ): Promise<number> {
    const actorId = Number(actor.id);
    const personType = personTypeOf(row.kind);
    // Phones of 1C are not written into client_phones: they stay behind `clients.onec_data.view` as the 1C contacts of the client.
    const clientId = Number((await tx.query<{ client_id: string }>(
      `INSERT INTO clients (client_name, person_type, ref_key_1c, is_active, created_by, edited_by) VALUES ($1, $2, $3::uuid, true, $4, $4) RETURNING client_id`,
      [name, personType, row.ref, actorId])).rows[0].client_id);
    const group = creationGroup(row);
    const reasons = [...new Set(row.clients.flatMap((client) => client.reasons))].sort();
    const after = { clientName: withoutNumbers(name), personType, refKey1c: row.ref };
    const auditId = await auditService.record(tx, {
      event: 'client.created_from_counterparty', entityType: 'client', entityId: clientId,
      actorUserId: actorId, actorUsername: actor.username, actorRole: actor.role, requestId, source: SOURCE, relatedClientId: clientId,
      relatedEntities: [
        { entityType: 'client', entityId: clientId },
        ...row.saw_order_ids.slice(0, RELATED_MAX).map((id) => ({ entityType: 'bazis_saw_order', entityId: Number(id) })),
        ...row.onec_document_ids.slice(0, RELATED_MAX).map((id) => ({ entityType: 'onec_document', entityId: Number(id) })),
      ],
      before: null, after,
      diff: Object.fromEntries(Object.entries(after).map(([key, value]) => [key, { from: null, to: value }])),
      // Signals only: phones and BIN/IIN are personal data and stay out of the audit.
      metadata: {
        via, passId, correlationId: passId ?? requestId, group, reasons, counterpartyCode: row.code,
        sawOrders: row.saw_order_ids.length, onecDocuments: row.onec_document_ids.length,
      },
    });
    await this.auditLinked(tx, clientId, row, actor, requestId, via === 'auto' ? 'auto' : 'creation_window', { created: true, passId, correlationId: passId ?? requestId });
    await announce(tx, 'client.created_from_counterparty', clientId, auditId, {
      refKey1c: row.ref, personType, via, group, reasons, sawOrderCount: row.saw_orders, actorUserId: actorId, requestId, correlationId: passId ?? requestId,
    });
    return clientId;
  }

  /** The history of the link reads this event: the journal of the card, «a person decided» of the background. */
  private auditLinked(tx: TransactionClient, clientId: number, row: CreationRow, actor: ContactsActor, requestId: string, via: string, extra: Record<string, unknown>) {
    return auditService.record(tx, {
      event: 'client.counterparty_linked', entityType: 'client', entityId: clientId,
      actorUserId: Number(actor.id), actorUsername: actor.username, actorRole: actor.role, requestId, source: SOURCE, relatedClientId: clientId,
      relatedEntities: [{ entityType: 'client', entityId: clientId }],
      before: { refKey1c: null, counterpartyName: null }, after: { refKey1c: row.ref, counterpartyName: withoutNumbers(row.name) },
      diff: { refKey1c: { from: null, to: row.ref } },
      metadata: { counterpartyCode: row.code, via, correlationId: requestId, ...extra },
    });
  }

  /**
   * One command of the window. Busy is repeated from the start; a failure nobody expected is `uncertain`: a commit whose
   * answer was lost may have happened, so the caller reads the list again and never repeats blindly.
   */
  private async retried<T extends { status: string }>(busy: T, uncertain: 'uncertain', requestId: string, command: (tx: TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      let result: T;
      try {
        result = await this.database.transaction(command, { isolation: 'serializable' });
      } catch (error) {
        const known = knownFailure(error);
        if (!known) this.logger.error(`client from a 1C counterparty failed (request ${requestId}): ${error instanceof Error ? error.message : String(error)}`);
        result = { ...busy, status: known ?? uncertain };
      }
      if (result.status !== 'busy' || attempt >= BUSY_RETRIES) return result;
      await new Promise((resolve) => { setTimeout(resolve, BUSY_PAUSE_MS); });
    }
  }
}

function knownFailure(error: unknown): 'busy' | 'name_taken' | 'changed' | null {
  const failure = error as { code?: string; constraint?: string } | null;
  if (failure?.code && BUSY_CODES.has(failure.code)) return 'busy';
  if (failure?.code === '23505' && String(failure.constraint ?? '').includes('client_name')) return 'name_taken';
  if (failure?.code === '23505' && String(failure.constraint ?? '').includes('ref_key_1c')) return 'changed';
  // The client was merged into another one meanwhile (the guard of migration 268).
  if (failure?.code === '23514' && failure.constraint === 'chk_client_not_merged') return 'changed';
  return null;
}

/** The domain event of the command, in its transaction, keyed by its audit row. No name, no phone, no BIN/IIN. */
async function announce(tx: TransactionClient, eventType: string, clientId: number, auditId: string, payload: Record<string, unknown>): Promise<void> {
  await tx.query(`INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
    VALUES ($1, 'client', $2, $3::jsonb, $4) ON CONFLICT DO NOTHING`, [
    eventType, String(clientId), JSON.stringify({ eventId: randomUUID(), eventType, clientId, auditId, ...payload, source: SOURCE }), `${eventType}:${clientId}:${auditId}`,
  ]);
}
