import { createHash } from 'node:crypto';
import { humanNameError } from '../../shared/human-name';
import { digits, onecCounterpartiesBySource, onecPhones } from '../integration-duplicates/duplicate-rules';
import { livePersonalSnapshotJoin, normalizedName, normalizedPhone } from '../onec-agent/domain/onec-matching-sql';
import { ONEC_WRITE_ACTIVE_STATES } from '../onec-agent/domain/onec-write';
import { erpOrderOfOnecOrderSql } from '../payments-onec/domain/onec-order-link-sql';

/**
 * 1C counterparties of the saw orders that no ERP client is linked to, and how each looks next to the clients of ERP
 * (plan spec_erp/plans/client-onec-autocreate/2026-12-23-…). Read only.
 *
 *  match   — an exact sign with a client: equal name, phone, BIN/IIN (of the client's linked counterparty), a 1C order
 *            that is an ERP order of the client, or the ERP key: ERP itself created the counterparty from the client
 *            and the link was not written;
 *  similar — no exact sign, but the name is close: trigram similarity, one name inside the other by whole words, or the
 *            same words in another order;
 *  new     — nothing of these.
 *
 * Compared with EVERY client, inactive and linked ones too. A client merged into another stands for the survivor.
 */

/** Names closer than this are offered as similar — the threshold of the 1C «Сопоставление» tab. */
const SIMILARITY_FROM = 0.45;
/** A name shorter than this is not searched for inside another one. */
const INSIDE_FROM_LETTERS = 3;

const ACTIVE_WRITES = ONEC_WRITE_ACTIVE_STATES.map((state) => `'${state}'`).join(', ');

const wordsSorted = (expr: string) => `(SELECT string_agg(w, ' ' ORDER BY w) FROM unnest(string_to_array(${expr}, ' ')) w)`;
const inside = (part: string, whole: string) =>
  `(length(${part}) >= ${INSIDE_FROM_LETTERS} AND strpos(' ' || ${whole} || ' ', ' ' || ${part} || ' ') > 0)`;

/**
 * `$1` — the series of 1C order numbers that are ERP orders (NULL — the rule is off). `focus` — only the counterparty
 * `$2` (lower-case key): the same decision, read again under the locks of the command.
 */
export const creationRowsSql = (focus = false) => `
  WITH pop_doc AS MATERIALIZED (
      SELECT lower(d.counterparty_ref_key::text) AS ref, d.source_id, so.bazis_saw_order_id, so.order_date, d.onec_document_id
        FROM bazis_saw_orders so
        JOIN bazis_saw_order_onec_links l ON l.bazis_saw_order_id = so.bazis_saw_order_id AND l.removed_at IS NULL AND l.kind = 'linked'
        JOIN onec_documents d ON d.source_id = l.source_id AND d.onec_ref_key = l.onec_ref_key AND d.doc_kind = 'customer_order' AND NOT d.deleted_in_onec
         -- A live order, as the matcher of the saw orders takes it: a manual link outlives an order that left the 1C export.
         AND d.missing_in_source_at IS NULL AND d.load_conflict IS NULL
       WHERE so.merged_into_order_id IS NULL AND d.counterparty_ref_key IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM clients h WHERE h.ref_key_1c = d.counterparty_ref_key)
         ${focus ? 'AND d.counterparty_ref_key = $2::uuid' : ''}),
    catalogue AS MATERIALIZED (
      SELECT x.ref, x.source_id, NULLIF(btrim(x.data->>'Description'), '') AS name, ${normalizedName("x.data->>'Description'")} AS n,
             NULLIF(btrim(x.data->>'Code'), '') AS code, NULLIF(btrim(x.data->>'ИдентификационныйНомер'), '') AS bin_raw,
             CASE WHEN length(${digits("x.data->>'ИдентификационныйНомер'")}) = 12 THEN ${digits("x.data->>'ИдентификационныйНомер'")} END AS bin,
             NULLIF(btrim(x.data->>'ВидКонтрагента'), '') AS kind, (x.data->>'Покупатель') = 'true' AS is_buyer
        FROM (${onecCounterpartiesBySource}) x
        -- The source leads the primary key of the copy: without it the whole index is walked (9 s instead of a few ms).
       WHERE x.source_id = ANY (ARRAY(SELECT es.source_id FROM onec_etl_entity_state es WHERE es.entity_code = 'counterparties'))),
    -- The base of the counterparty: of its orders, the one whose catalogue has it.
    pop AS (
      SELECT ref, min(source_id) AS source_id, count(DISTINCT bazis_saw_order_id)::int AS saw_orders, max(order_date) AS last_order_date,
             array_agg(DISTINCT bazis_saw_order_id ORDER BY bazis_saw_order_id) AS saw_order_ids,
             array_agg(DISTINCT onec_document_id ORDER BY onec_document_id) AS onec_document_ids
        FROM pop_doc JOIN catalogue USING (ref, source_id) GROUP BY ref),
    cp AS MATERIALIZED (SELECT catalogue.*, ${wordsSorted('catalogue.n')} AS words, pop.saw_orders, pop.last_order_date, pop.saw_order_ids, pop.onec_document_ids
                          FROM pop JOIN catalogue ON catalogue.ref = pop.ref AND catalogue.source_id = pop.source_id),
    -- Compared whatever base the number came from; shown only from the base of the counterparty.
    phones AS MATERIALIZED (SELECT DISTINCT ph.source_id, ph.ref, ph.p FROM (${onecPhones}) ph WHERE length(ph.p) = 10),
    cl AS MATERIALIZED (
      SELECT c.client_id, coalesce(r.survivor_id, c.client_id) AS shown_id, lower(c.ref_key_1c::text) AS ref, x.n, ${wordsSorted('x.n')} AS words
        FROM clients c LEFT JOIN client_merge_redirects r ON r.merged_client_id = c.client_id
        CROSS JOIN LATERAL (SELECT ${normalizedName('c.client_name::text')} AS n) x),
    clp AS MATERIALIZED (
      SELECT cl.shown_id, ${normalizedPhone('p.phone_number')} AS p FROM client_phones p JOIN cl ON cl.client_id = p.client_id
      UNION
      SELECT cl.shown_id, phones.p FROM cl JOIN phones ON phones.ref = cl.ref),
    -- A counterparty a write of ERP into 1C ended with, or named beside its own («two successes») — (named), whatever became of
    -- the write; or one a person chose for the write («Разрешить»), or one with the name or a phone that was sent: that proves
    -- nothing about where it came from.
    write_ref AS MATERIALIZED (
      SELECT cp.ref, i.entity_id AS client_id, i.state IN (${ACTIVE_WRITES}) AS active,
             ((i.result_ref = cp.ref::uuid AND i.result_code IS DISTINCT FROM 'RESOLVED_LINKED') OR lower(i.result_facts->>'otherRef') = cp.ref) IS TRUE AS named
        FROM cp JOIN onec_write_intents i ON i.entity_type = 'client' AND i.source_id = cp.source_id
         AND (i.result_ref = cp.ref::uuid OR lower(i.result_facts->>'otherRef') = cp.ref
              -- What was sent never changes, while the client may be renamed and «Разрешить» forgets the other answers.
              OR (i.state NOT IN ('failed_final', 'cancelled')
                  AND ((cp.n <> '' AND ${normalizedName("i.approved_payload->>'name'")} = cp.n)
                       OR EXISTS (SELECT 1 FROM phones JOIN jsonb_array_elements_text(
                                                   coalesce(i.approved_payload->'phones', '[]'::jsonb) || coalesce(jsonb_build_array(i.approved_payload->'phone'), '[]'::jsonb)) sent(value)
                                      ON ${normalizedPhone('sent.value')} = phones.p WHERE phones.ref = cp.ref))))),
    -- The keys ERP gave to the counterparties it created in 1C («client:<id>»), of the source of the counterparty.
    erp_key AS MATERIALIZED (
      SELECT write_ref.ref, write_ref.client_id FROM write_ref WHERE write_ref.named
      UNION
      SELECT cp.ref, substring(m.source_key from '^client:([0-9]{1,18})$')::bigint AS client_id
        FROM cp JOIN onec_etl_mirror_rows m ON m.source_id = cp.source_id AND m.entity_code = 'erp_keys' AND lower(m.data->>'Ref') = cp.ref
       WHERE NOT m.deleted AND m.missing_in_source_at IS NULL AND m.data->>'ObjectType' = 'counterparty'),
    -- Every 1C order of the counterparty in its base, not only the ones of the saw: one of them may be an order of ERP.
    doc AS MATERIALIZED (
      SELECT cp.ref, ${erpOrderOfOnecOrderSql('d.source_id', 'd.onec_ref_key', '$1')} AS order_id
        FROM cp JOIN onec_documents d ON d.counterparty_ref_key = cp.ref::uuid AND d.source_id = cp.source_id AND d.doc_kind = 'customer_order' AND NOT d.deleted_in_onec),
    hit AS (
      SELECT cp.ref, cl.shown_id AS client_id, 'name'::text AS reason, 1::float8 AS score FROM cp JOIN cl ON cl.n = cp.n WHERE cp.n <> ''
      UNION ALL
      SELECT cp.ref, clp.shown_id, 'phone', 1 FROM cp JOIN phones ON phones.ref = cp.ref JOIN clp ON clp.p = phones.p
      UNION ALL
      SELECT cp.ref, cl.shown_id, 'bin', 1 FROM cp JOIN catalogue o ON o.bin = cp.bin AND o.ref <> cp.ref JOIN cl ON cl.ref = o.ref
      UNION ALL
      SELECT doc.ref, cl.shown_id, 'order', 1 FROM doc JOIN orders o ON o.order_id = doc.order_id AND NOT o.delete_flag JOIN cl ON cl.client_id = o.client_id
      UNION ALL
      SELECT erp_key.ref, cl.shown_id, 'erp_key', 1 FROM erp_key JOIN cl ON cl.client_id = erp_key.client_id
      UNION ALL
      SELECT write_ref.ref, cl.shown_id, 'erp_sent', 1 FROM write_ref JOIN cl ON cl.client_id = write_ref.client_id WHERE NOT write_ref.named
      UNION ALL
      SELECT cp.ref, cl.shown_id, 'similar', similarity(cl.n, cp.n)::float8
        FROM cp JOIN cl ON cl.n <> cp.n AND cl.n <> '' AND cp.n <> ''
         AND (similarity(cl.n, cp.n) >= ${SIMILARITY_FROM} OR cl.words = cp.words OR ${inside('cl.n', 'cp.n')} OR ${inside('cp.n', 'cl.n')})),
    pair AS MATERIALIZED (
      SELECT ref, client_id, array_agg(DISTINCT reason ORDER BY reason) AS reasons, count(DISTINCT reason) FILTER (WHERE reason <> 'similar')::int AS exact,
             max(score) AS score
        FROM hit GROUP BY ref, client_id),
    -- Another counterparty of 1C with the same name, BIN/IIN or phone: which of them is the client is a person's choice.
    twin AS MATERIALIZED (
      SELECT cp.ref FROM cp JOIN catalogue o ON o.n = cp.n AND o.ref <> cp.ref WHERE cp.n <> ''
      UNION
      SELECT cp.ref FROM cp JOIN catalogue o ON o.bin = cp.bin AND o.ref <> cp.ref
      UNION
      SELECT cp.ref FROM cp JOIN phones mine ON mine.ref = cp.ref JOIN phones other ON other.p = mine.p AND other.ref <> cp.ref
        JOIN catalogue o ON o.ref = other.ref),
    -- The same key in another base — its catalogue (a deleted row too), documents or contacts of any kind: the link keeps only the key, so
    -- the contacts and documents of either base would be the client's. Nothing is linked to such a key from here.
    shared_key AS MATERIALIZED (
      SELECT DISTINCT cp.ref FROM cp JOIN onec_etl_mirror_rows m ON m.entity_code = 'counterparties' AND lower(m.source_key) = cp.ref AND m.source_id <> cp.source_id
       WHERE m.source_id = ANY (ARRAY(SELECT es.source_id FROM onec_etl_entity_state es WHERE es.entity_code = 'counterparties'))
      UNION
      SELECT cp.ref FROM cp JOIN onec_documents d ON d.counterparty_ref_key = cp.ref::uuid AND d.source_id <> cp.source_id
      UNION
      SELECT cp.ref FROM cp JOIN onec_etl_mirror_rows m ON m.entity_code IN ('counterparty_phones', 'counterparty_contacts')
                                                       AND lower(m.data->>'Ref_Key') = cp.ref AND m.source_id <> cp.source_id
        ${livePersonalSnapshotJoin('m')}),
    -- An order of 1C that is exported but not loaded into the documents yet, or changed since (they are loaded after the export, one by one): the
    -- sign «order» does not see it, so a missing match is not believed.
    -- The exported orders are read once: joined to cp directly, they would be read again for each counterparty (a minute instead of a second).
    -- One read of the big document for all four fields (jsonb_to_record): under the locks every separate field would unpack it again.
    exported_order AS MATERIALIZED (
      SELECT m.source_id, CASE WHEN m.source_key ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN m.source_key::uuid END AS order_ref,
             lower(x."Контрагент_Key") AS ref, NULLIF(btrim(x."Number"), '') AS number, left(x."Date", 10) AS day
        FROM onec_etl_mirror_rows m CROSS JOIN LATERAL jsonb_to_record(m.data) AS x("Контрагент_Key" text, "Number" text, "Date" text, "DeletionMark" text)
       WHERE m.source_id = ANY (ARRAY(SELECT es.source_id FROM onec_etl_entity_state es WHERE es.entity_code = 'counterparties'))
         AND m.entity_code = 'doc_customer_orders' AND NOT m.deleted AND m.missing_in_source_at IS NULL AND coalesce(x."DeletionMark", 'false') <> 'true'),
    order_waits AS MATERIALIZED (
      SELECT DISTINCT cp.ref FROM cp JOIN exported_order e ON e.source_id = cp.source_id AND e.ref = cp.ref
       WHERE NOT EXISTS (SELECT 1 FROM onec_documents d WHERE d.source_id = e.source_id AND d.doc_kind = 'customer_order'
                            AND d.onec_ref_key = e.order_ref AND d.counterparty_ref_key = cp.ref::uuid
                            AND NOT d.deleted_in_onec AND d.number = e.number AND to_char(d.doc_date, 'YYYY-MM-DD') = e.day)),
    -- A person took this counterparty away from a client (unlinked, replaced, merged): only a person decides about it.
    link_event AS MATERIALIZED (
      SELECT a.audit_id::text AS id, a.created_at, a.entity_id, lower(a.before_json->>'refKey1c') AS before_ref, lower(a.after_json->>'refKey1c') AS after_ref,
             coalesce(a.metadata_json->>'via', '') AS via
        FROM audit_log a WHERE a.event IN ('client.counterparty_linked', 'client.counterparty_unlinked', 'client.merged')),
    decided AS MATERIALIZED (
      SELECT DISTINCT before_ref AS ref FROM link_event WHERE via <> 'auto' AND before_ref IS NOT NULL AND before_ref IS DISTINCT FROM after_ref)
  SELECT cp.ref, cp.name, cp.n AS normalized_name, cp.code, cp.bin_raw AS bin, cp.kind, cp.is_buyer, cp.saw_orders, cp.last_order_date::text AS last_order_date,
         cp.saw_order_ids, cp.onec_document_ids,
         (SELECT array_agg(phones.p ORDER BY phones.p) FROM phones WHERE phones.ref = cp.ref AND phones.source_id = cp.source_id) AS phones,
         EXISTS (SELECT 1 FROM twin WHERE twin.ref = cp.ref) AS twin_in_onec,
         EXISTS (SELECT 1 FROM shared_key WHERE shared_key.ref = cp.ref) AS key_in_two_bases,
         EXISTS (SELECT 1 FROM order_waits WHERE order_waits.ref = cp.ref) AS orders_loading,
         EXISTS (SELECT 1 FROM decided WHERE decided.ref = cp.ref) AS decided_by_person,
         EXISTS (SELECT 1 FROM erp_key WHERE erp_key.ref = cp.ref) AS made_by_erp,
         EXISTS (SELECT 1 FROM write_ref WHERE write_ref.ref = cp.ref AND NOT write_ref.named) AS sent_by_erp,
         EXISTS (SELECT 1 FROM write_ref WHERE write_ref.ref = cp.ref AND write_ref.active)
           OR EXISTS (SELECT 1 FROM pair JOIN onec_write_intents i ON i.entity_type = 'client' AND i.entity_id = pair.client_id AND i.state IN (${ACTIVE_WRITES})
                       WHERE pair.ref = cp.ref AND pair.exact > 0) AS held_by_onec_write,
         (SELECT e.id FROM link_event e WHERE e.before_ref = cp.ref OR e.after_ref = cp.ref ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS last_link_event,
         coalesce((SELECT jsonb_agg(jsonb_build_object('clientId', c.client_id, 'clientName', c.client_name, 'isActive', c.is_active,
                                                       'linked', c.ref_key_1c IS NOT NULL, 'reasons', pair.reasons, 'exact', pair.exact > 0,
                                                       'lastLinkEvent', (SELECT e.id FROM link_event e WHERE e.entity_id = c.client_id::text
                                                                          ORDER BY e.created_at DESC, e.id DESC LIMIT 1))
                                    ORDER BY pair.exact DESC, pair.score DESC, c.client_name, c.client_id)
                     FROM pair JOIN clients c ON c.client_id = pair.client_id WHERE pair.ref = cp.ref), '[]'::jsonb) AS clients
    FROM cp
   ORDER BY cp.saw_orders DESC, cp.name, cp.ref`;

/**
 * May a missing match be believed: every 1C set the comparison reads is complete and of one time (`$1` — the longest age
 * of a load, `$2` — of a personal snapshot, ms). A rejected load keeps the previous snapshot alive for a month: a new
 * counterparty would then be compared without its phones. Phones are loaded after the catalogue, so an older snapshot
 * misses somebody of it. `IS TRUE` is per source: bool_and skips NULL, and a source with an unknown state is not complete.
 * The last run must be the one that published the whole set: a run may report an entity as done without sending it.
 * Every set must be of the same run: a run may send a catalogue without its time, and the time of the previous one stays.
 * The orders are exported as changes only: read by the same run is enough. An order that was not exported would be a missed match.
 * The ERP keys count as soon as ERP has written a counterparty into that base.
 */
export const SOURCES_COMPLETE = `
  SELECT count(*) > 0 AND bool_and((
           c.last_status = 'done' AND c.last_completeness = 'verified' AND c.last_run_id = c.last_full_run_id AND c.last_snapshot_at >= now() - ($1::bigint * interval '1 millisecond')
           AND EXISTS (SELECT 1 FROM onec_etl_entity_state p WHERE p.source_id = c.source_id AND p.entity_code = 'counterparty_phones')
           AND NOT EXISTS (
             SELECT 1 FROM onec_etl_entity_state p WHERE p.source_id = c.source_id AND p.entity_code IN ('counterparty_phones', 'counterparty_contacts')
                AND (p.last_status = 'done' AND p.last_run_id = c.last_run_id AND p.revoked_at IS NULL AND p.snapshot_rejected_reason IS NULL AND p.snapshot_version IS NOT NULL
                     AND p.snapshot_version >= now() - ($2::bigint * interval '1 millisecond') AND p.snapshot_version >= c.last_snapshot_at) IS NOT TRUE)
           AND NOT EXISTS (
             SELECT 1 FROM onec_etl_entity_state o WHERE o.source_id = c.source_id AND o.entity_code = 'doc_customer_orders'
                AND (o.last_status = 'done' AND o.last_run_id = c.last_run_id AND o.last_snapshot_at >= now() - ($1::bigint * interval '1 millisecond')) IS NOT TRUE)
           AND (NOT EXISTS (SELECT 1 FROM onec_write_intents i WHERE i.source_id = c.source_id AND i.entity_type = 'client')
                OR EXISTS (SELECT 1 FROM onec_etl_entity_state k WHERE k.source_id = c.source_id AND k.entity_code = 'erp_keys' AND k.last_status = 'done'
                              AND k.last_completeness = 'verified' AND k.last_run_id = k.last_full_run_id AND k.last_run_id = c.last_run_id AND k.last_snapshot_at >= c.last_snapshot_at))) IS TRUE)
         -- Contacts of a base without its catalogue: a key it shares with a counterparty is seen only while they may be read.
         AND NOT EXISTS (SELECT 1 FROM onec_etl_entity_state o WHERE o.entity_code IN ('counterparty_phones', 'counterparty_contacts')
                            AND NOT EXISTS (SELECT 1 FROM onec_etl_entity_state k WHERE k.source_id = o.source_id AND k.entity_code = 'counterparties')) AS ok
    FROM onec_etl_entity_state c WHERE c.entity_code = 'counterparties'`;

export type CreationReason = 'name' | 'phone' | 'bin' | 'order' | 'erp_key' | 'erp_sent' | 'similar';
export type CreationGroup = 'match' | 'similar' | 'new';

export interface CreationClient {
  clientId: number;
  clientName: string;
  isActive: boolean;
  /** Linked to another counterparty: this one cannot be linked to it. */
  linked: boolean;
  reasons: CreationReason[];
  exact: boolean;
  /** The last change of its link with 1C (audit): part of the decision version, not shown. */
  lastLinkEvent: string | null;
}

export interface CreationRow {
  ref: string;
  name: string | null;
  normalized_name: string;
  code: string | null;
  bin: string | null;
  kind: string | null;
  is_buyer: boolean | null;
  saw_orders: number;
  last_order_date: string | null;
  saw_order_ids: string[];
  onec_document_ids: string[];
  phones: string[] | null;
  twin_in_onec: boolean;
  /** Another 1C base has the same key: whose contacts the client would get is not known. */
  key_in_two_bases: boolean;
  /** An order of it is exported from 1C but not loaded into the documents yet: a common order may be missing from the matches. */
  orders_loading: boolean;
  decided_by_person: boolean;
  /** A write of ERP into 1C ended with it; the client may be gone — then only a person decides. */
  made_by_erp: boolean;
  /** A write of ERP into 1C had this name or phone, or a person chose this counterparty for it; it did not create it for sure: only a person decides too. */
  sent_by_erp: boolean;
  /** An unfinished write of ERP into 1C names this counterparty or holds a client that matches exactly: nobody decides before its end. */
  held_by_onec_write: boolean;
  last_link_event: string | null;
  clients: CreationClient[];
}

export function creationGroup(row: Pick<CreationRow, 'clients'>): CreationGroup {
  if (row.clients.some((client) => client.exact)) return 'match';
  return row.clients.length > 0 ? 'similar' : 'new';
}

export const personTypeOf = (kind: string | null): 'individual' | 'legal' => (kind === 'ФизическоеЛицо' ? 'individual' : 'legal');

export const CLIENT_NAME_MIN = 2;
export const CLIENT_NAME_MAX = 250;

/** The rule of the client card: a name the card would refuse to save is not written from here either. */
export const isClientName = (name: string): boolean => humanNameError(name.trim(), CLIENT_NAME_MAX, CLIENT_NAME_MIN) === null;

/** Seven digits and more without a letter between them: a phone or BIN/IIN typed into a name. */
const LONG_NUMBER = /\d(?:[^\d\p{L}]*\d){6,}/gu;
export const holdsNumber = (text: string | null): boolean => (text ?? '').search(LONG_NUMBER) >= 0;
/** A name as the audit keeps it: without the personal numbers somebody typed into it. */
export const withoutNumbers = (text: string | null): string | null => text?.replace(LONG_NUMBER, '…') ?? null;

/** May be created without a person: nothing alike in ERP, one of its kind in 1C, a buyer, a name that names somebody. */
export function autoEligible(row: CreationRow): boolean {
  if (creationGroup(row) !== 'new' || !row.name || !row.normalized_name) return false;
  if (!isClientName(row.name) || holdsNumber(row.name)) return false;
  if (row.is_buyer !== true || row.twin_in_onec || row.key_in_two_bases || row.orders_loading || row.decided_by_person || row.made_by_erp || row.sent_by_erp || row.held_by_onec_write) return false;
  // Without a kind nobody knows whether it is a person or a company, and the client would become a company.
  if (row.kind === null) return false;
  return row.normalized_name.split(' ').length >= 2 || personTypeOf(row.kind) === 'legal';
}

/**
 * What the person saw, as a hash: the command creates only while it still holds. Phones and BIN/IIN enter through the
 * reasons they give (and through the hash itself), never as values. `complete` — the 1C data were complete when it was shown.
 */
export function decisionVersion(row: CreationRow, complete: boolean): string {
  return createHash('sha256').update(JSON.stringify([
    complete, row.ref, row.name, row.code, row.kind, row.is_buyer, row.bin, row.phones ?? [], row.twin_in_onec, row.key_in_two_bases, row.orders_loading, row.decided_by_person, row.made_by_erp,
    row.sent_by_erp, row.held_by_onec_write, row.last_link_event,
    row.clients.map((client) => [client.clientId, client.clientName, client.isActive, client.linked, client.reasons, client.lastLinkEvent])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
  ])).digest('hex');
}

/** Does what the person saw still hold: the same row, and data that were shown as complete are complete now (`completeNow`). */
export const decisionHolds = (row: CreationRow, version: string, completeNow: boolean): boolean =>
  version === decisionVersion(row, false) || (completeNow && version === decisionVersion(row, true));
