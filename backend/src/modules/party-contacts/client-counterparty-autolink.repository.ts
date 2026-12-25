import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { auditService } from '../../common/audit/audit.service';
import { DatabaseService } from '../../database/database.service';
import type { TransactionClient } from '../../database/database.types';
import { PermissionsService } from '../../permissions/permissions.service';
import type { UserAuthorizationSnapshot } from '../../permissions/user-authorization-snapshot';
import { autolinkCandidatesSql, eligible, type AutolinkCandidateRow } from './client-counterparty-autolink.sql';
import { withoutNumbers } from './client-counterparty-creation.sql';
import { dropClientOnecCopy, type ContactsActor } from './supplier-onec-contacts.repository';
import { heldByOnecWrite } from '../onec-agent/onec-write-reservation';

const SOURCE = 'erp_party_contacts';
export const AUTOLINK_PERMISSIONS = ['clients.update', 'clients.onec_data.view'] as const;
/** The read of the candidates: one statement, read only. */
const CANDIDATES_TIMEOUT_MS = 60_000;
/** The inputs of the decision: frozen against writers (SHARE) while one pair is decided and written. */
const FROZEN_TABLES = 'clients, client_phones, orders, order_onec_order_links, onec_documents, onec_document_lines, onec_etl_mirror_rows, onec_etl_entity_state';

/**
 * The service account may act now: it exists, is active, is a service account, its role is active, and it has both
 * rights. Its role is a service role (migration 310) that the backend does not map to a login role, so the actor is
 * built from the effective snapshot itself, not as a request user.
 */
export function autolinkActor(snapshot: UserAuthorizationSnapshot | null): ContactsActor | null {
  if (!snapshot || !snapshot.isActive || !snapshot.isServiceAccount || !snapshot.roleIsActive) return null;
  if (!AUTOLINK_PERMISSIONS.every((permission) => snapshot.permissions.includes(permission))) return null;
  return { id: String(snapshot.userId), username: snapshot.username, role: snapshot.roleCode };
}

export interface AutolinkCandidate {
  clientId: number;
  refKey1c: string;
  reasons: string[];
  orderIds: number[];
  onecDocumentIds: number[];
  orderEvidence: AutolinkCandidateRow['order_evidence'];
}

/** `forbidden` — the service account is inactive or lost a right: the pass stops. */
export type AutolinkOutcome = 'linked' | 'stale' | 'forbidden';

const toCandidate = (row: AutolinkCandidateRow): AutolinkCandidate => ({
  clientId: Number(row.client_id), refKey1c: row.ref, reasons: row.reasons,
  orderIds: row.order_ids.map(Number), onecDocumentIds: row.onec_document_ids.map(Number), orderEvidence: row.order_evidence ?? [],
});

/** Serialization failure, deadlock, lock not available (NOWAIT): the pair changed under the command — next pass. */
const STALE_CODES = new Set(['40001', '40P01', '55P03']);

/**
 * Automatic links of clients to 1C counterparties (plan spec_erp/plans/client-onec-autolink/2026-12-06-…). The pass
 * reads the candidates once; each pair is then written by `autoLink`, which decides again under its locks — the list
 * of the pass is only a hint.
 */
@Injectable()
export class ClientCounterpartyAutolinkRepository {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
  ) {}

  /** The 1C module is installed and its counterparties are loaded. */
  async available(): Promise<boolean> {
    const installed = (await this.database.query<{ ok: boolean }>(
      `SELECT to_regclass('onec_etl_mirror_rows') IS NOT NULL AND to_regclass('onec_documents') IS NOT NULL AS ok`)).rows[0]?.ok === true;
    return installed && (await this.database.query(`SELECT 1 FROM onec_etl_mirror_rows WHERE entity_code = 'counterparties' LIMIT 1`)).rows.length > 0;
  }

  /** Every pair that may be linked automatically now (read only, one statement). */
  async candidates(series: string | null): Promise<AutolinkCandidate[]> {
    return this.database.transaction(async (tx) => {
      await tx.query('SET TRANSACTION READ ONLY');
      await tx.query(`SET LOCAL statement_timeout = '${CANDIDATES_TIMEOUT_MS}ms'`);
      const rows = (await tx.query<AutolinkCandidateRow>(autolinkCandidatesSql(false), [series], { timeoutMs: CANDIDATES_TIMEOUT_MS + 5_000 })).rows;
      return rows.filter(eligible).map(toCandidate);
    });
  }

  /**
   * Links one pair if — read again under the locks, in a SERIALIZABLE transaction — it is still eligible. Locks in the
   * order of `setLink` (the counterparty key, then the client row), then the states of the 1C sets and the evidence
   * rows FOR SHARE NOWAIT: nothing is waited for while holding locks. Any change of what was read — a phone of another
   * client, a 1C document, a revocation of a snapshot — makes the commit fail (serialization) or the lock fail (NOWAIT):
   * the pair is `stale` and the next pass looks at it again.
   */
  async autoLink(pair: AutolinkCandidate, series: string | null, actorUserId: number, passId: string): Promise<AutolinkOutcome> {
    try {
      return await this.database.transaction(async (tx) => this.linkInTx(tx, pair, series, actorUserId, passId), { isolation: 'serializable' });
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code && STALE_CODES.has(code)) return 'stale';
      throw error;
    }
  }

  private async linkInTx(tx: TransactionClient, pair: AutolinkCandidate, series: string | null, actorUserId: number, passId: string): Promise<AutolinkOutcome> {
    const { clientId, refKey1c } = pair;
    // Nothing is waited for: a busy lock ends the attempt (stale), the next pass retries.
    // 1. Every input of the decision is frozen against writers until the commit — taken before the first read, so the
    //    snapshot of this SERIALIZABLE transaction already sees every writer that finished before. A competitor cannot
    //    get the phone, the name or the order that would make the pair ambiguous between the recheck and the commit
    //    (code review R1: SERIALIZABLE alone may serialize such a writer after us). Writers wait for this short command.
    //    NOWAIT for the whole statement (code review R3): tables are taken one by one and the ones taken are kept, so
    //    waiting for a later one while a writer (a merge: orders, then phones) waits for an earlier one would be a cycle.
    await tx.query(`LOCK TABLE ${FROZEN_TABLES} IN SHARE MODE NOWAIT`);
    // Every further lock is tried too — NOWAIT or a try-lock (code review R2) — and a busy one ends the attempt as stale. A manual command holding the counterparty key (setLink: key, then the client
    // row) and waiting for our table lock can therefore never wait in a cycle with us; it simply proceeds after our
    // rollback or commit.
    // 2. Authorization (the command protocol, `lockAuthorizationState` order): the state, then the account row, then its
    //    effective rights — read in this transaction, so a revocation either waits for the commit or is seen here.
    const state = (await tx.query<{ version: string | number }>('SELECT version FROM permissions_state WHERE id = true FOR SHARE NOWAIT')).rows[0];
    if (!state || !(Number(state.version) >= 1)) return 'stale';
    await tx.query('SELECT 1 FROM users WHERE user_id = $1 FOR SHARE NOWAIT', [actorUserId]);
    const actor = autolinkActor(await this.permissions.loadUserAuthorization(actorUserId, tx));
    if (!actor) return 'forbidden';
    const keyFree = (await tx.query<{ ok: boolean }>('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok', [`client-counterparty:${refKey1c}`])).rows[0]?.ok;
    if (!keyFree) return 'stale';
    const client = (await tx.query<{ ref: string | null; active: boolean }>(
      'SELECT lower(ref_key_1c::text) AS ref, is_active AS active FROM clients WHERE client_id = $1 FOR NO KEY UPDATE NOWAIT', [clientId])).rows[0];
    if (!client || client.ref !== null || !client.active) return 'stale';
    // A write of this client into 1C holds its link (plan 1c-agent R8 §6): the pass leaves the pair, nothing is reported.
    if ((await heldByOnecWrite(tx, 'client', [clientId])).length > 0) return 'stale';
    // The states of the 1C sets the decision depends on (a revocation waits for us, or we stop).
    await tx.query(`SELECT 1 FROM onec_etl_entity_state WHERE entity_code IN ('counterparties', 'counterparty_phones', 'counterparty_contacts')
                     ORDER BY source_id, entity_code FOR SHARE NOWAIT`);
    const row = (await tx.query<AutolinkCandidateRow>(autolinkCandidatesSql(true), [series, clientId, refKey1c])).rows
      .find((candidate) => Number(candidate.client_id) === clientId && candidate.ref === refKey1c);
    if (!row || !eligible(row)) return 'stale';
    const evidence = toCandidate(row);
    // The evidence stays as read until the commit: documents and their lines, then the orders, the counterparty, the phones.
    if (evidence.onecDocumentIds.length) {
      await tx.query('SELECT 1 FROM onec_documents WHERE onec_document_id = ANY($1::bigint[]) ORDER BY onec_document_id FOR SHARE NOWAIT', [evidence.onecDocumentIds]);
      await tx.query('SELECT 1 FROM onec_document_lines WHERE onec_document_id = ANY($1::bigint[]) ORDER BY onec_document_line_id FOR SHARE NOWAIT', [evidence.onecDocumentIds]);
    }
    if (evidence.orderIds.length) {
      await tx.query('SELECT 1 FROM orders WHERE order_id = ANY($1::bigint[]) ORDER BY order_id FOR SHARE NOWAIT', [evidence.orderIds]);
    }
    await tx.query(`SELECT 1 FROM onec_etl_mirror_rows
                     WHERE (entity_code = 'counterparties' AND lower(source_key) = $1) OR (entity_code = 'counterparty_phones' AND lower(data->>'Ref_Key') = $1)
                     ORDER BY source_id, entity_code, source_key FOR SHARE NOWAIT`, [refKey1c]);
    await tx.query('SELECT 1 FROM client_phones WHERE client_id = $1 ORDER BY phone_id FOR SHARE NOWAIT', [clientId]);

    const counterparty = (await tx.query<{ name: string | null; code: string | null }>(
      `SELECT NULLIF(btrim(data->>'Description'), '') AS name, NULLIF(btrim(data->>'Code'), '') AS code FROM onec_etl_mirror_rows
        WHERE entity_code = 'counterparties' AND lower(source_key) = $1 ORDER BY source_id LIMIT 1`, [refKey1c])).rows[0];
    const actorId = Number(actor.id);
    const requestId = `client-autolink:${passId}:${clientId}`;
    await tx.query('UPDATE clients SET ref_key_1c = $2::uuid, edited_by = $3 WHERE client_id = $1', [clientId, refKey1c, actorId]);
    const removedOnecContacts = await dropClientOnecCopy(tx, clientId, { actor, requestId, reason: 'relinked', via: 'auto' });
    const auditId = await auditService.record(tx, {
      event: 'client.counterparty_linked', entityType: 'client', entityId: clientId,
      actorUserId: actorId, actorUsername: actor.username, actorRole: actor.role, requestId, source: SOURCE,
      relatedClientId: clientId,
      relatedEntities: [
        { entityType: 'client', entityId: clientId },
        ...evidence.orderIds.map((orderId) => ({ entityType: 'order', entityId: orderId })),
        ...evidence.onecDocumentIds.map((documentId) => ({ entityType: 'onec_document', entityId: documentId })),
      ],
      before: { refKey1c: null, counterpartyName: null },
      after: { refKey1c, counterpartyName: withoutNumbers(counterparty?.name ?? null) },
      // Signals only: phones and BIN/IIN are personal data and stay out of the audit.
      metadata: {
        counterpartyCode: counterparty?.code ?? null, via: 'auto', reasons: evidence.reasons, passId, correlationId: passId, removedOnecContacts,
        // What justified the order signal: per order, the amount and the m² area that were equal on both sides.
        orderEvidence: evidence.orderEvidence,
      },
    });
    const eventType = 'client.counterparty_auto_linked';
    await tx.query(`INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
      VALUES ($1, 'client', $2, $3::jsonb, $4) ON CONFLICT DO NOTHING`, [
      eventType, String(clientId), JSON.stringify({
        eventId: randomUUID(), eventType, clientId, refKey1c, reasons: evidence.reasons, orderIds: evidence.orderIds,
        onecDocumentIds: evidence.onecDocumentIds, auditId, actorUserId: actorId, requestId, correlationId: passId, source: SOURCE,
      }), `${eventType}:${clientId}:${refKey1c}:${auditId}`,
    ]);
    return 'linked';
  }
}
