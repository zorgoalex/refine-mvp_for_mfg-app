import type { DatabaseClient } from '../../database/database.types';
import type { CurrentUser } from '../../permissions/current-user';
import { appendOrderReadVisibilitySql } from '../../permissions/policies/order-read-scope-sql';
import { ApiError } from '../../common/errors/api-error';
import { sheetRow, sheetOptions, type SheetSource, type SheetState } from '../../shared/cad-sheets';
import { mergeCutParams, resolveGrainRules } from '../cut/adapters/pg-cut-config-repository';

// ERP permits extra Freecut keys at every level. Only the read projection
// discards them. Clients must still send the exact sheetOptions schema.
const profileProjection = sheetOptions.strip().extend({
  trim_mm: sheetOptions.shape.trim_mm.strip(),
  vacuum: sheetOptions.shape.vacuum.unwrap().strip().optional(),
  group_shift: sheetOptions.shape.group_shift.unwrap().strip().optional(),
});
export function visibleOrders(params: unknown[], user: CurrentUser) {
  return `o.order_kind='production_order' AND NOT o.delete_flag AND (${appendOrderReadVisibilitySql(params, user, 'o')})`;
}
export function allVisible(params: unknown[], user: CurrentUser) {
  return `NOT EXISTS (SELECT FROM unnest(p.order_ids) requested(id)
    WHERE NOT EXISTS (SELECT FROM orders o WHERE o.order_id=requested.id AND ${visibleOrders(params, user)}))`;
}
export function missing(): never {
  throw new ApiError(404, 'CAD_SHEET_NOT_FOUND', 'Project or order not available');
}
function invalid(): never {
  throw new ApiError(422, 'CAD_SHEET_INVALID', 'Invalid sheet plan');
}

// Aliases d and s are shared by the read, impact count and binding command.
export const bindingScope = (
  level: string
) => `cad_binding_scope(${level},d.sheet_material_type_id,s.thickness_mm::numeric,d.edge_type_id,
 d.width::numeric,d.height::numeric,d.order_id,d.detail_id,d.detail_number::integer,d.quantity::numeric)`;
type SourceRow = {
  orders: { id: number; name: string; details: unknown[] | null }[] | null;
  profiles: { name: string; params: unknown }[] | null;
  grain: Parameters<typeof resolveGrainRules>[0];
};
// One statement snapshot, including the eligibility predicate on every order.
// Returning null for a changed/unsupported basis lets a saved project stay readable.
export async function sheetSource(
  db: DatabaseClient,
  user: CurrentUser,
  ids: number[],
  edgeIds?: Array<number | null>
): Promise<SheetSource | null> {
  const params: unknown[] = [ids];
  const result = await db.query<SourceRow>(
    `
   WITH eligible AS (
     SELECT o.order_id, o.order_name FROM orders o WHERE o.order_id=ANY($1::bigint[]) AND ${visibleOrders(params, user)}
   ), positions AS (
     SELECT d.order_id,d.detail_number,d.detail_id,jsonb_build_object(
       'id',d.detail_id,'pos',d.detail_number,'n',d.quantity,'w',d.width,'h',d.height,
       'stock',s.sheet_material_type_id,'material',s.name,'t',s.thickness_mm,'sheetW',s.width_mm,'sheetH',s.height_mm,
       'texture',s.texture::text,'film',coalesce(f.film_name,''),'filmId',d.film_id,'textured',coalesce(f.film_texture,false),
       'milling',coalesce(m.milling_type_name,''),'millingId',d.milling_type_id,'recipe',r.recipe,
       'bindings',(SELECT jsonb_agg(jsonb_build_object('level',b.level,'ordinal',b.ordinal,'revision',b.revision,
          'recipe',b.recipe,'title',b.title) ORDER BY b.level,b.ordinal) FROM cad_sheet_bindings b
          WHERE b.milling_id=d.milling_type_id AND b.scope IN (${['base', 'material', 'size', 'position']
            .map((k) => bindingScope("'" + k + "'"))
            .join(',')})),
       'edgeId',d.edge_type_id,'edge',coalesce(e.edge_type_name,'')) AS part
     FROM order_details d JOIN eligible o ON o.order_id=d.order_id
     LEFT JOIN sheet_material_types s ON s.sheet_material_type_id=d.sheet_material_type_id
     LEFT JOIN films f ON f.film_id=d.film_id
     LEFT JOIN milling_types m ON m.milling_type_id=d.milling_type_id
     LEFT JOIN edge_types e ON e.edge_type_id=d.edge_type_id
     LEFT JOIN cad_recipe_mappings r ON r.milling_type_id=d.milling_type_id
     WHERE NOT d.delete_flag ORDER BY d.order_id,d.detail_number,d.detail_id LIMIT 1001
   )
   SELECT (SELECT jsonb_agg(jsonb_build_object('id',o.order_id,'name',o.order_name,
     'details',(SELECT jsonb_agg(part ORDER BY detail_number,detail_id) FROM positions d WHERE d.order_id=o.order_id))
     ORDER BY array_position($1::bigint[],o.order_id)) FROM eligible o) AS orders,
    (SELECT jsonb_agg(jsonb_build_object('name',name,'params',params)
       ORDER BY (name=(SELECT value->>'param_profile' FROM cut_settings WHERE key='defaults')) DESC NULLS LAST,
       is_default DESC,name,cut_param_profile_id)
       FROM cut_param_profiles WHERE is_active) AS profiles,
    (SELECT value FROM cut_settings WHERE key='grain.rules') AS grain`,
    params
  );
  const row = result.rows[0];
  if (row.orders?.length !== ids.length) missing();
  let grain: SheetSource['grain'];
  const profiles: SheetSource['profiles'] = [];
  try {
    grain = resolveGrainRules(row.grain);
    for (const p of row.profiles ?? [{ name: 'Стандартный', params: null }]) {
      // Ignore unknown Freecut extensions. Bad current settings must not
      // make the frozen snapshot of a previously saved project unreadable.
      const supported = profileProjection.safeParse(mergeCutParams(p.params));
      if (!supported.success) return null;
      profiles.push({ name: p.name, params: supported.data });
    }
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 422) return null;
    throw error;
  }
  const orders: SheetSource['orders'] = [];
  let instances = 0;
  for (const order of row.orders) {
    if (!order.details?.length || !order.name) return null;
    const details: SheetSource['orders'][number]['details'] = [];
    for (const raw of order.details) {
      const parsed = sheetRow.safeParse(raw);
      if (!parsed.success || (instances += parsed.data.n) > 1000) return null;
      // Include identity in the binding confirmation, never in the legacy plan hash.
      if (edgeIds) edgeIds.push((raw as { edgeId: number | null }).edgeId);
      const d = parsed.data;
      if (!d.bindings) delete d.bindings;
      details.push({ ...d, locked: grain[d.textured ? 'textured' : 'plain'].rotation === 'forbid' });
    }
    orders.push({ ...order, details });
  }
  return profiles.length <= 100 ? { orders, profiles, grain } : null;
}

export function validateSheets(state: SheetState, source: SheetSource) {
  const original = source.orders.map((o) => o.details.flatMap((row) => Array.from({ length: row.n }, () => row)));
  const { docs, presets } = state;
  if (
    state.o >= docs.length ||
    docs.length < original.length ||
    presets.length !== source.profiles.length ||
    state.last >= presets.length
  )
    invalid();
  function resolve(key: string) {
    const [order, v, i] = key.split(':').map(Number);
    const row = original[order]?.[i];
    if (!row || !docs[order].vs[v - 1]) invalid();
    return row;
  }
  state.checked.forEach(resolve);
  let pages = 0,
    placements = 0,
    parts = 0;
  for (const [j, doc] of docs.entries()) {
    if (!doc.vs[doc.v - 1] || Boolean(doc.sources) !== j >= original.length) invalid();
    const rows = doc.sources?.map(resolve) ?? original[j];
    for (const v of doc.vs) {
      if (v.parts.length !== rows.length || (parts += rows.length) > 10000 || (pages += v.pages.length) > 200) invalid();
      const membership = new Map<number, number>(),
        groups = new Set<number>();
      type Slot = (typeof v.pages)[number]['items'][number];
      const check = (items: Slot[], sameStock: boolean) => {
        const ids = new Set<number>(),
          stocks = new Set<string>();
        for (const o of items) {
          if (!rows[o.i] || ids.has(o.i) || (o.gid && membership.get(o.i) !== o.gid)) invalid();
          ids.add(o.i);
          stocks.add(`${rows[o.i].stock}:${v.parts[o.i].surface.t}`);
        }
        if (sameStock && stocks.size > 1) invalid();
      };
      for (const g of v.groups) {
        if (groups.has(g.id) || g.id > v.groupSerial) invalid();
        groups.add(g.id);
        for (const o of g.parts) {
          if (membership.has(o.i) || o.gid !== g.id) invalid();
          membership.set(o.i, g.id);
        }
        check(g.parts, true);
      }
      const uids = new Set<number>();
      for (const cfg of [v.cfg, ...v.pages]) {
        if (!presets[cfg.profile] || cfg.b + cfg.right >= cfg.w || cfg.top + cfg.bottom >= cfg.h) invalid();
      }
      for (const p of v.pages) {
        if (uids.has(p.uid) || p.uid > v.serial || (p.kind !== 'work' && p.uid < 1) || (p.kind === 'work' && p.items.length))
          invalid();
        uids.add(p.uid);
        if ((placements += p.items.length) > 5000) invalid();
        check(p.items, true);
        check(p.layout, false);
      }
    }
  }
  return { sheets: pages, placements };
}
