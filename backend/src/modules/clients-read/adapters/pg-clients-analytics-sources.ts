import type { DatabaseClient } from '../../../database/database.types';
import { activeTotalsSql } from '../../bazis-saw-orders/adapters/pg-bazis-saw-read-repository';
import { EFFECTIVE_CARD } from '../../ldsp-board/adapters/pg-ldsp-board-repository';
import {
  ACTIVE_DAYS,
  LDSP_STAGES,
  ONEC_CHART_CURRENCY,
  type ClientAnalyticsCardSourcesDto,
  type ClientsAnalyticsSources,
  type ClientsDashboardQuery,
  type ClientsDashboardSourcesDto,
  type LdspStage,
  type OnecMoneyDto,
} from '../application/clients-analytics.types';

/**
 * The other sources of the clients analytics: 1C documents of the counterparty, Bazis saw orders, the «ЛДСП-работы»
 * board, the «Переделка» rounds of ERP orders. Read-only; a source the reader may not see is not queried at all.
 *
 * Links to a client:
 * - 1C document: `onec_documents.counterparty_ref_key = clients.ref_key_1c` (the link the client card shows);
 *   only posted documents of a customer count (purchase documents are never read);
 * - saw order: its live «linked» 1C customer order → the counterparty of that order → the client (the «Клиент» column
 *   of «Заказы Базис-распила»); a saw order merged into another is not counted;
 * - board card: the saw order of the card;
 * - rework round: the ERP order of the round (real orders only); a round closed as a false alarm is not counted.
 */

/** A posted document that is still in 1C. */
const POSTED = `d.posted AND NOT d.deleted_in_onec AND d.missing_in_source_at IS NULL`;
const SHIPMENT = `d.doc_kind = 'sales_shipment'`;
const RECEIPT = `d.doc_kind IN ('cash_receipt', 'bank_receipt')`;
const REFUND = `d.doc_kind IN ('cash_refund', 'bank_refund')`;
const ORDER_1C = `d.doc_kind = 'customer_order'`;
const CUSTOMER_KINDS = `d.doc_kind IN ('customer_order', 'sales_shipment', 'cash_receipt', 'bank_receipt', 'cash_refund', 'bank_refund')`;
const CLIENT_DOCUMENTS = `onec_documents d JOIN clients c ON c.ref_key_1c = d.counterparty_ref_key`;

/** Saw orders and their clients (a saw order of no client is absent). */
const SAW_CLIENTS = `SELECT DISTINCT so.bazis_saw_order_id, c.client_id
  FROM bazis_saw_orders so
  JOIN bazis_saw_order_onec_links l ON l.bazis_saw_order_id = so.bazis_saw_order_id AND l.removed_at IS NULL AND l.kind = 'linked'
  JOIN onec_documents d ON d.source_id = l.source_id AND d.onec_ref_key = l.onec_ref_key AND d.doc_kind = 'customer_order'
  JOIN clients c ON c.ref_key_1c = d.counterparty_ref_key
  WHERE so.merged_into_order_id IS NULL`;
/**
 * The totals of the saw order `so` that count, as «Заказы Базис-распила» shows them: over the chosen cuttings when a
 * material folder holds several, otherwise the totals the Bazis agent sent.
 */
const EFFECTIVE_TOTALS = `COALESCE(${activeTotalsSql('so')}, so.totals)`;
/** A number of the totals that count, or NULL when there is none. */
const SAW_TOTAL = (key: string) =>
  `(SELECT CASE WHEN jsonb_typeof(t.v -> '${key}') = 'number' THEN (t.v ->> '${key}')::numeric END FROM (SELECT ${EFFECTIVE_TOTALS} AS v) t)`;
const SHEETS = SAW_TOTAL('sheetCount');
const AREA = SAW_TOTAL('partsAreaM2');

const REAL_ORDER = `o.delete_flag = false AND o.order_kind = 'production_order'`;
const LIVE_ROUND = `r.close_reason IS DISTINCT FROM 'false_positive'`;
/** The current reason of a round; the system reason «Уточнить» (`unclarified`) is no reason yet — NULL, «не уточнена». */
const REASON = `CASE WHEN rr.code = 'unclarified' THEN NULL ELSE rr.name::text END`;

/**
 * The stage of the saw orders `o` on the «ЛДСП-работы» board, as the board shows it: the latest row of the order or of
 * a copy merged into it (`EFFECTIVE_CARD` of the board), an order without a row stands in «К распилу».
 */
const STAGE = `COALESCE(c.stage, 'to_saw')`;
/**
 * When the saw order `o` was first moved to «Готово» (the journal of moves, the order and the copies merged into it).
 * The first time counts: reopening an order and finishing it again does not move its completion, and confirming a
 * changed composition (which rewrites the time of the stage) is not a completion. NULL — never finished.
 */
const DONE_AT = `(SELECT min(m.moved_at) FROM ldsp_board_moves m
    WHERE m.kind = 'move' AND m.to_stage = 'done'
      AND (m.bazis_saw_order_id = o.bazis_saw_order_id
           OR m.bazis_saw_order_id IN (SELECT merged.bazis_saw_order_id FROM bazis_saw_orders merged
                                        WHERE merged.merged_into_order_id = o.bazis_saw_order_id)))`;
/**
 * Days from the moment ERP first received the saw order `o` — it or a copy merged into it, the earliest, since a copy
 * finished on the board before the merge brings its completion along — to its first «Готово».
 */
const RECEIVED_AT = `(SELECT min(x.first_seen_at) FROM bazis_saw_orders x
    WHERE x.bazis_saw_order_id = o.bazis_saw_order_id OR x.merged_into_order_id = o.bazis_saw_order_id)`;
const DAYS_TO_DONE = (doneAt: string) => `extract(epoch FROM (${doneAt} - ${RECEIVED_AT})) / 86400`;

const money = (expression: string) => `coalesce(${expression}, 0)::numeric(14,2)::text`;
const count = (value: unknown) => Number(value ?? 0);
const nullableNumber = (value: string | null | undefined) => (value === null || value === undefined ? null : Number(value));
const roundDays = (value: string | null | undefined) => (value === null || value === undefined ? null : Math.round(Number(value) * 10) / 10);

type MoneyRow = { currency: string | null; ordered: string; shipped: string; received: string; refunded: string };
const moneyColumns = `d.currency,
  ${money(`sum(d.amount) FILTER (WHERE ${ORDER_1C})`)} AS ordered,
  ${money(`sum(d.amount) FILTER (WHERE ${SHIPMENT})`)} AS shipped,
  ${money(`sum(d.amount) FILTER (WHERE ${RECEIPT})`)} AS received,
  ${money(`sum(d.amount) FILTER (WHERE ${REFUND})`)} AS refunded`;
const toMoney = (row: MoneyRow): OnecMoneyDto =>
  ({ currency: row.currency, ordered: row.ordered, shipped: row.shipped, received: row.received, refunded: row.refunded });

function byStage(rows: Array<{ stage: LdspStage; cards: string }>): Array<{ stage: LdspStage; cards: number }> {
  return LDSP_STAGES.map((stage) => ({ stage, cards: count(rows.find((row) => row.stage === stage)?.cards) }));
}

/** Sections of the dashboard. `$1`/`$2` — the period, `$3` — the person type or NULL, as in the ERP part. */
export async function dashboardSources(
  database: DatabaseClient, query: ClientsDashboardQuery, sources: ClientsAnalyticsSources,
): Promise<ClientsDashboardSourcesDto> {
  const params = [query.dateFrom, query.dateTo, query.personType ?? null];
  const typeIs = (placeholder: string) => `(${placeholder}::text IS NULL OR c.person_type = ${placeholder}::text)`;
  const ofType = typeIs('$3');
  const docsOfPeriod = `${CLIENT_DOCUMENTS} WHERE ${POSTED} AND d.doc_date >= $1::date AND d.doc_date <= $2::date AND ${ofType}`;
  const clientSawOf = (placeholder: string) => `SELECT sc.bazis_saw_order_id, c.client_id, c.client_name::text AS client_name
    FROM (${SAW_CLIENTS}) sc JOIN clients c ON c.client_id = sc.client_id WHERE ${typeIs(placeholder)}`;
  const clientSaw = clientSawOf('$3');

  const onec = sources.onec ? Promise.all([
    database.query<MoneyRow>(
      `SELECT ${moneyColumns} FROM ${docsOfPeriod} AND ${CUSTOMER_KINDS} GROUP BY d.currency ORDER BY d.currency NULLS LAST`, params),
    database.query<{ linked: string; buyers: string }>(
      `SELECT (SELECT count(*) FROM clients c WHERE ${ofType} AND c.ref_key_1c IS NOT NULL) AS linked,
              (SELECT count(DISTINCT c.client_id) FROM ${docsOfPeriod} AND ${SHIPMENT}) AS buyers`, params),
    database.query<{ day: string; shipped: string; received: string; shipments: string }>(
      `SELECT to_char(g.day, 'YYYY-MM-DD') AS day,
              ${money(`sum(x.amount) FILTER (WHERE x.doc_kind = 'sales_shipment')`)} AS shipped,
              ${money(`sum(x.amount) FILTER (WHERE x.doc_kind IN ('cash_receipt', 'bank_receipt'))`)} AS received,
              count(*) FILTER (WHERE x.doc_kind = 'sales_shipment') AS shipments
         FROM generate_series($1::date, $2::date, interval '1 day') AS g(day)
         LEFT JOIN (SELECT d.doc_date, d.doc_kind, d.amount FROM ${docsOfPeriod}
                     AND d.currency = $4 AND (${SHIPMENT} OR ${RECEIPT})) x ON x.doc_date = g.day::date
        GROUP BY g.day ORDER BY g.day`, [...params, ONEC_CHART_CURRENCY]),
    database.query<{ client_id: string; client_name: string; shipments: string; shipped: string; received: string; last_shipment: string }>(
      `SELECT c.client_id, c.client_name::text AS client_name, count(*) FILTER (WHERE ${SHIPMENT}) AS shipments,
              ${money(`sum(d.amount) FILTER (WHERE ${SHIPMENT})`)} AS shipped,
              ${money(`sum(d.amount) FILTER (WHERE ${RECEIPT})`)} AS received,
              to_char(max(d.doc_date) FILTER (WHERE ${SHIPMENT}), 'YYYY-MM-DD') AS last_shipment
         FROM ${docsOfPeriod} AND d.currency = $4 AND (${SHIPMENT} OR ${RECEIPT})
        GROUP BY c.client_id, c.client_name HAVING count(*) FILTER (WHERE ${SHIPMENT}) > 0
        ORDER BY sum(d.amount) FILTER (WHERE ${SHIPMENT}) DESC NULLS LAST, c.client_id LIMIT 10`, [...params, ONEC_CHART_CURRENCY]),
  ]) : null;

  const saw = sources.saw ? Promise.all([
    database.query<{ all_orders: string; without_client: string; orders: string; clients: string; sheets: string; area: string }>(
      `WITH own AS (${clientSaw}),
            own_orders AS (SELECT DISTINCT so.bazis_saw_order_id, ${SHEETS} AS sheets, ${AREA} AS area
                             FROM bazis_saw_orders so JOIN own ON own.bazis_saw_order_id = so.bazis_saw_order_id
                            WHERE so.order_date >= $1::date AND so.order_date <= $2::date)
       SELECT (SELECT count(*) FROM bazis_saw_orders so
                WHERE so.merged_into_order_id IS NULL AND so.order_date >= $1::date AND so.order_date <= $2::date) AS all_orders,
              -- of no client at all, whatever the person type chosen: no live 1C order or its counterparty is no client
              (SELECT count(*) FROM bazis_saw_orders so
                WHERE so.merged_into_order_id IS NULL AND so.order_date >= $1::date AND so.order_date <= $2::date
                  AND so.bazis_saw_order_id NOT IN (SELECT sc.bazis_saw_order_id FROM (${SAW_CLIENTS}) sc)) AS without_client,
              (SELECT count(*) FROM own_orders) AS orders,
              (SELECT count(DISTINCT own.client_id) FROM own JOIN own_orders oo ON oo.bazis_saw_order_id = own.bazis_saw_order_id) AS clients,
              (SELECT coalesce(sum(sheets), 0) FROM own_orders)::bigint AS sheets,
              (SELECT coalesce(sum(area), 0) FROM own_orders)::numeric(14,2)::text AS area`, params),
    database.query<{ day: string; orders: string }>(
      `WITH own AS (${clientSaw})
       SELECT to_char(g.day, 'YYYY-MM-DD') AS day, count(x.bazis_saw_order_id) AS orders
         FROM generate_series($1::date, $2::date, interval '1 day') AS g(day)
         LEFT JOIN (SELECT DISTINCT so.bazis_saw_order_id, so.order_date FROM bazis_saw_orders so
                      JOIN own ON own.bazis_saw_order_id = so.bazis_saw_order_id
                     WHERE so.order_date >= $1::date AND so.order_date <= $2::date) x ON x.order_date = g.day::date
        GROUP BY g.day ORDER BY g.day`, params),
    database.query<{ client_id: string; client_name: string; orders: string; sheets: string; last_order_date: string }>(
      `WITH own AS (${clientSaw})
       SELECT own.client_id, own.client_name, count(*) AS orders, coalesce(sum(${SHEETS}), 0)::bigint AS sheets,
              to_char(max(so.order_date), 'YYYY-MM-DD') AS last_order_date
         FROM own JOIN bazis_saw_orders so ON so.bazis_saw_order_id = own.bazis_saw_order_id
        WHERE so.order_date >= $1::date AND so.order_date <= $2::date
        GROUP BY own.client_id, own.client_name
        ORDER BY count(*) DESC, own.client_id LIMIT 10`, params),
  ]) : null;

  const ldsp = sources.ldsp ? Promise.all([
    // the saw orders of clients as they stand on the board now do not depend on the period: the person type alone ($1)
    database.query<{ stage: LdspStage; cards: string }>(
      `SELECT ${STAGE} AS stage, count(*) AS cards
         FROM bazis_saw_orders o ${EFFECTIVE_CARD}
        WHERE o.bazis_saw_order_id IN (SELECT cs.bazis_saw_order_id FROM (${clientSawOf('$1')}) cs)
        GROUP BY 1`, [query.personType ?? null]),
    database.query<{ done: string; average_days: string | null }>(
      `SELECT count(*) AS done, avg(${DAYS_TO_DONE('o.done_at')}) AS average_days
         FROM (SELECT o.*, ${DONE_AT} AS done_at FROM bazis_saw_orders o
                WHERE o.bazis_saw_order_id IN (SELECT cs.bazis_saw_order_id FROM (${clientSaw}) cs)) o
        WHERE o.done_at::date >= $1::date AND o.done_at::date <= $2::date`, params),
  ]) : null;

  // one row per reason and the grand total (GROUPING = 1) of the period
  const rework = database.query<{ reason: string | null; rounds: string; orders: string; is_total: boolean }>(
    `SELECT ${REASON} AS reason, count(*) AS rounds, count(DISTINCT r.order_id) AS orders, GROUPING(${REASON}) = 1 AS is_total
       FROM order_production_rounds r
       JOIN orders o ON o.order_id = r.order_id
       JOIN clients c ON c.client_id = o.client_id
       LEFT JOIN order_rework_reasons rr ON rr.order_rework_reason_id = r.reason_id
      WHERE ${REAL_ORDER} AND ${ofType} AND ${LIVE_ROUND}
        AND r.started_at::date >= $1::date AND r.started_at::date <= $2::date
      GROUP BY GROUPING SETS ((${REASON}), ())
      ORDER BY GROUPING(${REASON}), count(*) DESC, 1`, params);

  const [onecRows, sawRows, ldspRows, reworkRows] = await Promise.all([onec, saw, ldsp, rework]);
  const reworkTotal = reworkRows.rows.find((row) => row.is_total);
  const result: ClientsDashboardSourcesDto = {
    sources,
    rework: {
      rounds: count(reworkTotal?.rounds),
      orders: count(reworkTotal?.orders),
      byReason: reworkRows.rows.filter((row) => !row.is_total).map((row) => ({ reason: row.reason, rounds: count(row.rounds) })),
    },
  };
  if (onecRows) {
    const [totals, counts, days, top] = onecRows;
    result.onec = {
      linkedClients: count(counts.rows[0]?.linked),
      buyers: count(counts.rows[0]?.buyers),
      totals: totals.rows.map(toMoney),
      byDay: days.rows.map((row) => ({ date: row.day, shipped: row.shipped, received: row.received, shipments: count(row.shipments) })),
      topClients: top.rows.map((row) => ({
        clientId: Number(row.client_id), clientName: row.client_name, shipments: count(row.shipments),
        shipped: row.shipped, received: row.received, lastShipmentDate: row.last_shipment,
      })),
    };
  }
  if (sawRows) {
    const [totals, days, top] = sawRows;
    const total = totals.rows[0];
    result.saw = {
      allOrders: count(total?.all_orders),
      withoutClient: count(total?.without_client),
      orders: count(total?.orders),
      clients: count(total?.clients),
      sheets: count(total?.sheets),
      areaM2: total?.area ?? '0.00',
      byDay: days.rows.map((row) => ({ date: row.day, orders: count(row.orders) })),
      topClients: top.rows.map((row) => ({
        clientId: Number(row.client_id), clientName: row.client_name, orders: count(row.orders), sheets: count(row.sheets), lastOrderDate: row.last_order_date,
      })),
    };
  }
  if (ldspRows) {
    const [stages, done] = ldspRows;
    result.ldsp = {
      byStage: byStage(stages.rows),
      done: count(done.rows[0]?.done),
      averageDaysToDone: roundDays(done.rows[0]?.average_days),
    };
  }
  return result;
}

/**
 * The clients among `clientIds` with a posted 1C document or a saw order of the last {@link ACTIVE_DAYS} days, from the
 * sources the reader may see: the latest such date per client.
 */
export async function activeElsewhere(
  database: DatabaseClient, clientIds: number[], sources: ClientsAnalyticsSources,
): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  if (clientIds.length === 0 || (!sources.onec && !sources.saw)) return result;
  const parts: string[] = [];
  if (sources.onec) {
    parts.push(`SELECT c.client_id, max(d.doc_date) AS day FROM ${CLIENT_DOCUMENTS}
      WHERE c.client_id = ANY($1::bigint[]) AND ${POSTED} AND ${CUSTOMER_KINDS} AND d.doc_date > CURRENT_DATE - ${ACTIVE_DAYS}
      GROUP BY c.client_id`);
  }
  if (sources.saw) {
    parts.push(`SELECT sc.client_id, max(so.order_date) AS day FROM (${SAW_CLIENTS}) sc
      JOIN bazis_saw_orders so ON so.bazis_saw_order_id = sc.bazis_saw_order_id
      WHERE sc.client_id = ANY($1::bigint[]) AND so.order_date > CURRENT_DATE - ${ACTIVE_DAYS}
      GROUP BY sc.client_id`);
  }
  const rows = await database.query<{ client_id: string; day: string }>(
    `SELECT x.client_id, to_char(max(x.day), 'YYYY-MM-DD') AS day FROM (${parts.join(' UNION ALL ')}) x GROUP BY x.client_id`,
    [clientIds],
  );
  for (const row of rows.rows) result.set(Number(row.client_id), row.day);
  return result;
}

/** Sections of the card of one client; `lastOrderDate` is the latest ERP order of the client (YYYY-MM-DD) or null. */
export async function cardSources(
  database: DatabaseClient, clientId: number, sources: ClientsAnalyticsSources, lastOrderDate: string | null,
): Promise<ClientAnalyticsCardSourcesDto> {
  const id = [clientId];
  const clientDocs = `${CLIENT_DOCUMENTS} WHERE c.client_id = $1 AND ${POSTED} AND ${CUSTOMER_KINDS}`;
  const ownSaw = `SELECT so.* FROM bazis_saw_orders so
    WHERE so.bazis_saw_order_id IN (SELECT sc.bazis_saw_order_id FROM (${SAW_CLIENTS}) sc WHERE sc.client_id = $1)`;
  const months = `generate_series(date_trunc('month', CURRENT_DATE) - interval '11 months', date_trunc('month', CURRENT_DATE), interval '1 month') AS m(month)`;

  const onec = sources.onec ? Promise.all([
    database.query<{ linked: boolean }>(`SELECT c.ref_key_1c IS NOT NULL AS linked FROM clients c WHERE c.client_id = $1`, id),
    database.query<MoneyRow>(`SELECT ${moneyColumns} FROM ${clientDocs} GROUP BY d.currency ORDER BY d.currency NULLS LAST`, id),
    database.query<{ orders: string; shipments: string; receipts: string; refunds: string; first_date: string | null; last_date: string | null }>(
      `SELECT count(*) FILTER (WHERE ${ORDER_1C}) AS orders, count(*) FILTER (WHERE ${SHIPMENT}) AS shipments,
              count(*) FILTER (WHERE ${RECEIPT}) AS receipts, count(*) FILTER (WHERE ${REFUND}) AS refunds,
              to_char(min(d.doc_date), 'YYYY-MM-DD') AS first_date, to_char(max(d.doc_date), 'YYYY-MM-DD') AS last_date
         FROM ${clientDocs}`, id),
    database.query<{ month: string; shipped: string; received: string }>(
      `SELECT to_char(m.month, 'YYYY-MM') AS month,
              ${money(`sum(x.amount) FILTER (WHERE x.doc_kind = 'sales_shipment')`)} AS shipped,
              ${money(`sum(x.amount) FILTER (WHERE x.doc_kind IN ('cash_receipt', 'bank_receipt'))`)} AS received
         FROM ${months}
         LEFT JOIN (SELECT date_trunc('month', d.doc_date) AS month, d.doc_kind, d.amount FROM ${clientDocs}
                     AND d.currency = $2 AND (${SHIPMENT} OR ${RECEIPT})) x ON x.month = m.month
        GROUP BY m.month ORDER BY m.month`, [clientId, ONEC_CHART_CURRENCY]),
  ]) : null;

  const saw = sources.saw ? Promise.all([
    database.query<{ orders: string; sheets: string; area: string; first_date: string | null; last_date: string | null }>(
      `SELECT count(*) AS orders, coalesce(sum(${SHEETS}), 0)::bigint AS sheets, coalesce(sum(${AREA}), 0)::numeric(14,2)::text AS area,
              to_char(min(so.order_date), 'YYYY-MM-DD') AS first_date, to_char(max(so.order_date), 'YYYY-MM-DD') AS last_date
         FROM (${ownSaw}) so`, id),
    database.query<{ month: string; orders: string }>(
      `SELECT to_char(m.month, 'YYYY-MM') AS month, count(x.bazis_saw_order_id) AS orders
         FROM ${months}
         LEFT JOIN (SELECT date_trunc('month', so.order_date) AS month, so.bazis_saw_order_id FROM (${ownSaw}) so) x ON x.month = m.month
        GROUP BY m.month ORDER BY m.month`, id),
    database.query<{ id: string; folder_name: string; order_date: string | null; sheets: string | null; stage: LdspStage | null }>(
      `SELECT so.bazis_saw_order_id AS id, so.folder_name, to_char(so.order_date, 'YYYY-MM-DD') AS order_date, ${SHEETS} AS sheets,
              ${sources.ldsp ? STAGE : 'NULL::text'} AS stage
         FROM (${ownSaw}) so${sources.ldsp ? `
         JOIN bazis_saw_orders o ON o.bazis_saw_order_id = so.bazis_saw_order_id ${EFFECTIVE_CARD}` : ''}
        ORDER BY so.order_date DESC NULLS LAST, so.bazis_saw_order_id DESC LIMIT 10`, id),
  ]) : null;

  const ldsp = sources.ldsp ? Promise.all([
    database.query<{ stage: LdspStage; cards: string }>(
      `SELECT ${STAGE} AS stage, count(*) AS cards
         FROM bazis_saw_orders o ${EFFECTIVE_CARD}
        WHERE o.bazis_saw_order_id IN (SELECT so.bazis_saw_order_id FROM (${ownSaw}) so)
        GROUP BY 1`, id),
    database.query<{ average_days: string | null }>(
      `SELECT avg(${DAYS_TO_DONE('o.done_at')}) AS average_days
         FROM (SELECT o.*, ${DONE_AT} AS done_at FROM bazis_saw_orders o
                WHERE o.bazis_saw_order_id IN (SELECT so.bazis_saw_order_id FROM (${ownSaw}) so)) o
        WHERE o.done_at IS NOT NULL`, id),
  ]) : null;

  const rework = Promise.all([
    database.query<{ rounds: string; orders: string; last_started: string | null }>(
      `SELECT count(*) AS rounds, count(DISTINCT r.order_id) AS orders, to_char(max(r.started_at), 'YYYY-MM-DD') AS last_started
         FROM order_production_rounds r JOIN orders o ON o.order_id = r.order_id
        WHERE o.client_id = $1 AND ${REAL_ORDER} AND ${LIVE_ROUND}`, id),
    database.query<{ reason: string | null; rounds: string }>(
      `SELECT ${REASON} AS reason, count(*) AS rounds
         FROM order_production_rounds r JOIN orders o ON o.order_id = r.order_id
         LEFT JOIN order_rework_reasons rr ON rr.order_rework_reason_id = r.reason_id
        WHERE o.client_id = $1 AND ${REAL_ORDER} AND ${LIVE_ROUND}
        GROUP BY 1 ORDER BY count(*) DESC, 1`, id),
  ]);

  const [onecRows, sawRows, ldspRows, [reworkTotals, reworkReasons]] = await Promise.all([onec, saw, ldsp, rework]);
  const reworkTotal = reworkTotals.rows[0];
  const result: ClientAnalyticsCardSourcesDto = {
    sources,
    lastActivity: { date: lastOrderDate, source: lastOrderDate ? 'order' : null },
    rework: {
      rounds: count(reworkTotal?.rounds),
      orders: count(reworkTotal?.orders),
      lastStartedAt: reworkTotal?.last_started ?? null,
      byReason: reworkReasons.rows.map((row) => ({ reason: row.reason, rounds: count(row.rounds) })),
    },
  };
  const later = (date: string | null, source: 'onec' | 'saw') => {
    if (date && (result.lastActivity.date === null || date > result.lastActivity.date)) result.lastActivity = { date, source };
  };
  if (onecRows) {
    const [link, totals, docs, byMonth] = onecRows;
    const doc = docs.rows[0];
    result.onec = {
      linked: link.rows[0]?.linked === true,
      totals: totals.rows.map((row) => ({
        ...toMoney(row),
        // shipped minus what is received net of refunds — the balance of the 1C documents card of the client
        balance: (Number(row.shipped) - (Number(row.received) - Number(row.refunded))).toFixed(2),
      })),
      documents: { orders: count(doc?.orders), shipments: count(doc?.shipments), receipts: count(doc?.receipts), refunds: count(doc?.refunds) },
      firstDate: doc?.first_date ?? null,
      lastDate: doc?.last_date ?? null,
      byMonth: byMonth.rows.map((row) => ({ month: row.month, shipped: row.shipped, received: row.received })),
    };
    later(result.onec.lastDate, 'onec');
  }
  if (sawRows) {
    const [totals, byMonth, latest] = sawRows;
    const total = totals.rows[0];
    result.saw = {
      orders: count(total?.orders),
      sheets: count(total?.sheets),
      areaM2: total?.area ?? '0.00',
      firstOrderDate: total?.first_date ?? null,
      lastOrderDate: total?.last_date ?? null,
      byMonth: byMonth.rows.map((row) => ({ month: row.month, orders: count(row.orders) })),
      latest: latest.rows.map((row) => ({
        sawOrderId: Number(row.id), folderName: row.folder_name, orderDate: row.order_date, sheets: nullableNumber(row.sheets), ldspStage: row.stage,
      })),
    };
    later(result.saw.lastOrderDate, 'saw');
  }
  if (ldspRows) {
    const [stages, average] = ldspRows;
    result.ldsp = { byStage: byStage(stages.rows), averageDaysToDone: roundDays(average.rows[0]?.average_days) };
  }
  return result;
}
