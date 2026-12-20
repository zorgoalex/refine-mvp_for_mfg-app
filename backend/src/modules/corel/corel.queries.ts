import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../permissions/current-user';
import { orderAssignmentExistsSql } from '../../permissions/policies/order-read-scope-sql';
import { policyScopeSetsForUser } from '../../permissions/policies/scope';
import { mdfDemandMaterialSql } from '../../shared/cnc-material';

export const key = z.string().regex(/^[1-9]\d{0,18}$/).refine(s => s.length < 19 || s <= '9223372036854775807');
export const searchInput = z.strictObject({
  search: z.string().trim().max(80).regex(/^[^\x00-\x1f]*$/).default(''),
  before: z.union([key, z.literal('')]).optional(),
});
export const pageSize = 50;
export const rowLimit = 5000;
export const maxBytes = 8 * 1024 * 1024;

export function scopeParams(user: CurrentUser) {
  const { view, export: download } = policyScopeSetsForUser(user).orders;
  return [user.id, view.includes('all'), view.includes('own'), view.includes('assigned'),
    download.includes('all'), download.includes('own'), download.includes('assigned')];
}

const own = '(o.created_by = $1 OR o.manager_id = $1)';
const assigned = orderAssignmentExistsSql('o', 1);
const visible = `NOT o.delete_flag AND o.order_kind = 'production_order'
  AND ($2::boolean OR ($3::boolean AND ${own}) OR ($4::boolean AND ${assigned}))
  AND ($5::boolean OR ($6::boolean AND ${own}) OR ($7::boolean AND ${assigned}))`;

// Authorization only. Never fetch the payload from the primary.
export const verifyOrders = `SELECT o.order_id::text AS order_id FROM orders o
  WHERE o.order_id = ANY($8::bigint[]) AND ${visible}`;

const eligible = `${visible} AND EXISTS (
  SELECT 1 FROM order_details candidate
  LEFT JOIN sheet_material_types mt ON mt.sheet_material_type_id = candidate.sheet_material_type_id
  LEFT JOIN materials m ON m.material_id = candidate.material_id
  WHERE candidate.order_id = o.order_id AND NOT candidate.delete_flag
    AND ${mdfDemandMaterialSql('mt', 'm')}
)`;
const numberSql = "COALESCE(p.code || '-' || o.order_name, o.order_name)";
const header = `o.order_id::text AS order_id, ${numberSql} AS order_name, o.order_name AS short_name,
  o.order_date::text AS order_date, s.order_status_name AS status_name`;
const source = `FROM orders o LEFT JOIN projects p ON p.project_id = o.project_id
  LEFT JOIN order_statuses s ON s.order_status_id = o.order_status_id`;

export const operations = {
  'corel.orders.search': `SELECT ${header}, totals.positions, totals.quantity, totals.area
    ${source}
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS positions,
        CASE WHEN count(d.quantity) = count(*) THEN sum(d.quantity)::float8 END AS quantity,
        CASE WHEN bool_and(d.height IS NOT NULL AND d.width IS NOT NULL AND d.quantity IS NOT NULL)
          THEN round(sum(d.height::numeric * d.width * d.quantity) / 1000000, 2)::float8 END AS area
      FROM order_details d WHERE d.order_id = o.order_id AND NOT d.delete_flag
    ) totals
    WHERE ${eligible} AND ($8::bigint IS NULL OR o.order_id < $8)
      AND (starts_with(lower(o.order_name), lower($9::text))
        OR starts_with(lower(${numberSql}), lower($9::text)))
    ORDER BY o.order_id DESC LIMIT ${pageSize + 1}`,
  'corel.orders.details': `SELECT ${header}, o.version::text AS order_version,
    o.production_round::int AS order_round, d.detail_id::text AS detail_id,
    d.version::text AS detail_version, d.production_round::int AS production_round,
    d.detail_number::float8 AS detail_number, d.detail_name, d.height::float8 AS height,
    d.width::float8 AS width, d.quantity::float8 AS quantity, d.area::float8 AS area,
    COALESCE(sheet.name, material.material_name) AS material_name,
    sheet.thickness_mm::float8 AS thickness_mm, mill.milling_type_name, edge.edge_type_name,
    film.film_name, d.doweling, d.note
    ${source}
    JOIN order_details d ON d.order_id = o.order_id AND NOT d.delete_flag
    LEFT JOIN sheet_material_types sheet ON sheet.sheet_material_type_id = d.sheet_material_type_id
    LEFT JOIN materials material ON material.material_id = d.material_id
    LEFT JOIN milling_types mill ON mill.milling_type_id = d.milling_type_id
    LEFT JOIN edge_types edge ON edge.edge_type_id = d.edge_type_id
    LEFT JOIN films film ON film.film_id = d.film_id
    WHERE o.order_id = $8::bigint AND ${eligible}
    ORDER BY d.detail_number, d.detail_id`,
};

const text = z.string().nullable();
const numeric = z.number().nullable();
const common = {
  order_id: key, order_name: z.string().min(1), short_name: z.string().min(1),
  order_date: text, status_name: text,
};
const order = z.strictObject({ ...common, positions: z.number().int().positive(), quantity: numeric, area: numeric });
const detail = z.strictObject({
  ...common, order_version: z.string(), order_round: numeric, detail_id: key, detail_version: z.string(),
  production_round: numeric, detail_number: numeric, detail_name: text, height: numeric, width: numeric,
  quantity: numeric, area: numeric, material_name: text, thickness_mm: numeric, milling_type_name: text,
  edge_type_name: text, film_name: text, doweling: z.boolean().nullable(), note: text,
});
export type Operation = keyof typeof operations;
export interface Result {
  columns: { name: string; type: string }[];
  rows: unknown[][];
  complete: boolean;
}

export const unavailable = () => new ApiError(503, 'COREL_UNAVAILABLE', 'Чтение ERP временно недоступно');
export const missing = () => new ApiError(404, 'COREL_NOT_FOUND', 'Заказ недоступен');
export const tooLarge = () => new ApiError(422, 'COREL_LIMIT', 'Превышен размер ответа');

export function project(result: Result, orderId?: string) {
  const { rows, columns } = result;
  const names = columns.map(c => c.name);
  const fields = Object.keys(orderId ? detail.shape : order.shape);
  if (!result.complete || rows.length > (orderId ? rowLimit : pageSize + 1)) throw tooLarge();
  if (new Set(names).size !== fields.length || names.length !== fields.length ||
      fields.some(f => !names.includes(f))) throw unavailable();
  const records = rows.map(row => {
    if (row.length !== names.length) throw unavailable();
    return Object.fromEntries(names.map((name, i) => [name, row[i]]));
  });
  if (orderId) {
    if (!rows.length) throw missing();
    const items = records.map(r => detail.parse(r));
    if (items.some(r => r.order_id !== orderId || r.order_name !== items[0].order_name)
        || new Set(items.map(r => r.detail_id)).size !== items.length) throw unavailable();
    const revision = createHash('sha256').update(JSON.stringify(items)).digest('hex');
    return { ids: [orderId], body: { order_id: orderId, revision, count: items.length, items } };
  }
  const page = records.map(r => order.parse(r));
  const ids = page.map(r => r.order_id);
  if (ids.some((id, i) => i > 0 && BigInt(id) >= BigInt(ids[i - 1]))) throw unavailable();
  return { ids, body: { items: page.slice(0, pageSize), before: page.length > pageSize ? ids[pageSize - 1] : null } };
}
