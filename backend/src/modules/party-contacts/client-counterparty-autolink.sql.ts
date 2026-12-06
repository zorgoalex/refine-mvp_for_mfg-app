import { livePersonalSnapshotJoin, normalizedName, normalizedPhone } from '../onec-agent/domain/onec-matching-sql';
import { erpOrderOfOnecOrderSql } from '../payments-onec/domain/onec-order-link-sql';

/**
 * Automatic link of a client to a 1C counterparty (plan spec_erp/plans/client-onec-autolink/2026-12-06-…): the pairs
 * that are certain. Three signals — equal name, equal phone, equal order — and at least two of them; the pair is the
 * only candidate of the client and the client is the only candidate of the counterparty (any signal counts); nothing a
 * person did to the link of the client or of the counterparty is overruled.
 *
 * The order signal: a 1C customer order D of the counterparty is the ERP order O of the client by the existing
 * resolver (manual link of the order, otherwise the configured series rule with all its limits); the amount of O
 * equals the amount of D exactly; the area of O equals the m² of D exactly when D has m² lines, and an ERP area without
 * m² lines in D — or a line of D whose unit is not recognised and could be a metre unit — voids the signal.
 */

/** Counterparties and their phones that may be compared (personal data only from a live snapshot). */
const COUNTERPARTIES = `
  cp AS (
    SELECT DISTINCT ON (lower(m.source_key)) lower(m.source_key) AS ref, m.source_id,
           ${normalizedName("m.data->>'Description'")} AS n
      FROM onec_etl_mirror_rows m
     WHERE m.entity_code = 'counterparties' AND NOT m.deleted AND m.missing_in_source_at IS NULL
       AND COALESCE(m.data->>'IsFolder', 'false') <> 'true' AND COALESCE(m.data->>'DeletionMark', 'false') <> 'true'
       AND lower(m.source_key) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     ORDER BY lower(m.source_key), m.source_id),
  cpp AS (
    SELECT DISTINCT lower(m.data->>'Ref_Key') AS ref, ${normalizedPhone("m.data->>'Представление'")} AS p
      FROM onec_etl_mirror_rows m
      ${livePersonalSnapshotJoin('m')}
     WHERE m.entity_code = 'counterparty_phones' AND NOT m.deleted AND m.missing_in_source_at IS NULL
       AND btrim(COALESCE(m.data->>'Представление', '')) <> '')`;

/**
 * Every candidate pair of unlinked active clients with the evidence, the counts for unambiguity and the exclusions.
 * `$1` — the series of 1C order numbers that are ERP orders (`BACKEND_ONEC_ORDER_NUMBER_SERIES`; NULL — rule off).
 * `focus` — restrict the OUTPUT to the pairs of one client or one counterparty ($2 client id, $3 ref): the counts
 * stay global (they are computed before the filter).
 */
export const autolinkCandidatesSql = (focus = false) => `
  WITH ${COUNTERPARTIES},
    cl AS (SELECT c.client_id, ${normalizedName('c.client_name::text')} AS n FROM clients c WHERE c.is_active AND c.ref_key_1c IS NULL),
    clp AS (SELECT DISTINCT p.client_id, ${normalizedPhone('p.phone_number')} AS p FROM client_phones p JOIN cl ON cl.client_id = p.client_id),
    doc AS (
      SELECT d.onec_document_id, d.source_id, d.onec_ref_key, lower(d.counterparty_ref_key::text) AS ref, d.amount,
             (SELECT coalesce(sum(l.quantity), 0) FROM onec_document_lines l
               WHERE l.onec_document_id = d.onec_document_id AND l.line_section IN ('goods', 'works') AND l.removed_in_onec_at IS NULL
                 AND l.unit_code = 'm2') AS m2,
             -- Any line whose unit is not recognised voids the evidence, except the explicitly known non-area units (hours).
             EXISTS (SELECT 1 FROM onec_document_lines l
                      WHERE l.onec_document_id = d.onec_document_id AND l.line_section IN ('goods', 'works') AND l.removed_in_onec_at IS NULL
                        AND l.unit_code IS NULL AND lower(btrim(coalesce(l.unit_name, ''))) NOT IN ('ч', 'час', 'часы')) AS unsure_unit
        FROM onec_documents d
       WHERE d.doc_kind = 'customer_order' AND NOT d.deleted_in_onec AND d.counterparty_ref_key IS NOT NULL AND d.amount > 0),
    doc_order AS (SELECT doc.*, ${erpOrderOfOnecOrderSql('doc.source_id', 'doc.onec_ref_key', '$1')} AS order_id FROM doc),
    order_hit AS (
      SELECT o.client_id, x.ref, o.order_id, x.onec_document_id, o.final_amount AS amount, round(coalesce(o.total_area, 0)::numeric, 2) AS area
        FROM doc_order x
        JOIN orders o ON o.order_id = x.order_id AND NOT o.delete_flag
        JOIN cl ON cl.client_id = o.client_id
       WHERE o.final_amount IS NOT NULL AND o.final_amount = x.amount AND NOT x.unsure_unit
         AND CASE WHEN x.m2 > 0 THEN round(coalesce(o.total_area, 0)::numeric, 2) = round(x.m2::numeric, 2)
                  ELSE coalesce(o.total_area, 0) = 0 END),
    hit AS (
      SELECT cl.client_id, cp.ref, 'name'::text AS reason, NULL::bigint AS order_id, NULL::bigint AS onec_document_id, NULL::jsonb AS evidence
        FROM cl JOIN cp ON cp.n = cl.n WHERE cl.n <> ''
      UNION ALL
      SELECT clp.client_id, cpp.ref, 'phone', NULL, NULL, NULL FROM clp JOIN cpp ON cpp.p = clp.p JOIN cp ON cp.ref = cpp.ref WHERE length(cpp.p) = 10
      UNION ALL
      SELECT h.client_id, h.ref, 'order', h.order_id, h.onec_document_id,
             jsonb_build_object('orderId', h.order_id, 'onecDocumentId', h.onec_document_id, 'amount', h.amount, 'area', h.area)
        FROM order_hit h JOIN cp ON cp.ref = h.ref),
    pair AS (
      SELECT client_id, ref, array_agg(DISTINCT reason ORDER BY reason) AS reasons,
             array_remove(array_agg(DISTINCT order_id), NULL) AS order_ids,
             array_remove(array_agg(DISTINCT onec_document_id), NULL) AS onec_document_ids,
             coalesce(jsonb_agg(evidence ORDER BY order_id) FILTER (WHERE evidence IS NOT NULL), '[]'::jsonb) AS order_evidence
        FROM hit GROUP BY client_id, ref),
    counted AS (
      SELECT pair.*, count(*) OVER (PARTITION BY pair.client_id)::int AS client_pairs, count(*) OVER (PARTITION BY pair.ref)::int AS ref_pairs
        FROM pair),
    -- A person decided about the link of the client or of the counterparty (unlinked, replaced, merged): never overruled.
    manual AS (
      SELECT a.event, a.entity_id, lower(a.before_json->>'refKey1c') AS before_ref, lower(a.after_json->>'refKey1c') AS after_ref
        FROM audit_log a
       WHERE a.event IN ('client.counterparty_linked', 'client.counterparty_unlinked', 'client.merged')
         AND coalesce(a.metadata_json->>'via', '') <> 'auto'),
    blocked_client AS (
      SELECT DISTINCT entity_id FROM manual
       WHERE event IN ('client.counterparty_unlinked', 'client.merged')
          OR (event = 'client.counterparty_linked' AND before_ref IS NOT NULL AND before_ref IS DISTINCT FROM after_ref)),
    blocked_ref AS (
      SELECT DISTINCT before_ref AS ref FROM manual WHERE before_ref IS NOT NULL AND before_ref IS DISTINCT FROM after_ref)
  SELECT counted.client_id, counted.ref, counted.reasons, counted.order_ids, counted.onec_document_ids, counted.order_evidence,
         counted.client_pairs, counted.ref_pairs,
         EXISTS (SELECT 1 FROM clients h WHERE lower(h.ref_key_1c::text) = counted.ref) AS held,
         EXISTS (SELECT 1 FROM blocked_client b WHERE b.entity_id = counted.client_id::text) AS client_blocked,
         EXISTS (SELECT 1 FROM blocked_ref b WHERE b.ref = counted.ref) AS ref_blocked
    FROM counted
   ${focus ? 'WHERE counted.client_id = $2 OR counted.ref = $3' : ''}
   ORDER BY counted.client_id, counted.ref`;

export interface AutolinkCandidateRow {
  client_id: string;
  ref: string;
  reasons: string[];
  order_ids: string[];
  onec_document_ids: string[];
  /** Per matched order: the compared amount and m² area (equal on both sides by the rule). */
  order_evidence: Array<{ orderId: number; onecDocumentId: number; amount: string; area: string }>;
  client_pairs: number;
  ref_pairs: number;
  held: boolean;
  client_blocked: boolean;
  ref_blocked: boolean;
}

/** The pair may be linked automatically: two signals at least, unique both ways, free, nobody decided otherwise. */
export function eligible(row: AutolinkCandidateRow): boolean {
  return row.reasons.length >= 2 && row.client_pairs === 1 && row.ref_pairs === 1 && !row.held && !row.client_blocked && !row.ref_blocked;
}
