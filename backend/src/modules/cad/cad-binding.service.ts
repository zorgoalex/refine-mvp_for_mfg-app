import { randomUUID } from 'node:crypto';
import type { DatabaseService } from '../../database/database.service';
import type { DatabaseClient } from '../../database/database.types';
import type { CurrentUser } from '../../permissions/current-user';
import { appendOrderReadScopeSql } from '../../permissions/policies/order-read-scope-sql';
import { policyScopeSetsForUser } from '../../permissions/policies/scope';
import { ApiError } from '../../common/errors/api-error';
import { auditService } from '../../common/audit/audit.service';
import type { BindingTarget, SheetBindingCommand, SheetOrder } from '../../shared/cad-sheets';
import { validateComposition, type CadRecipeRef, type CadVariant } from '../../shared/cad-workspace';
import { cadDigest, compareCadSource } from './cad-editor-rules';
import { bindingScope, missing, sheetSource } from './cad-sheet-source';
import type { CadClient } from './cad-client';

const broad = (body: BindingTarget) => ['base', 'material', 'size'].includes(body.level);
function conflict(): never {
  throw new ApiError(409, 'CAD_BINDING_STALE', 'Refresh the order before changing assignments');
}
function invalid(): never {
  throw new ApiError(422, 'CAD_BINDING_INVALID', 'Invalid planning assignment');
}
export function bindingAccess(user: CurrentUser) {
  const individual =
    user.permissions.includes('cad.view') &&
    user.permissions.includes('cad.edit') &&
    user.permissions.includes('orders.view') &&
    user.permissions.includes('cut.view') &&
    user.permissions.includes('cad.technology');
  return {
    individual,
    shared:
      individual &&
      user.permissions.includes('references.manage') &&
      policyScopeSetsForUser(user).orders.view.includes('all'),
  };
}

export async function visibleBindingAccess(db: DatabaseClient, user: CurrentUser, ids: number[]) {
  const rights = bindingAccess(user);
  if (rights.individual && ids.length === 1 && (await inScope(db, user, ids[0]))) return rights;
  return { individual: false, shared: false };
}
async function access(db: DatabaseClient, user: CurrentUser, target: BindingTarget, lock = false) {
  const rights = bindingAccess(user);
  if (!rights.individual || (broad(target) && !rights.shared))
    throw new ApiError(403, 'PERMISSION_DENIED', 'CAD technology permission required');
  if (!(await inScope(db, user, target.orderId, lock))) missing();
}
async function inScope(db: DatabaseClient, user: CurrentUser, id: number, lock = false) {
  if (lock) {
    // READ COMMITTED: wait for the order writer before taking a fresh scope
    // snapshot. Keep any qualifying membership alive until this commit.
    await db.query('SELECT order_id FROM orders WHERE order_id=$1 FOR SHARE', [id]);
    const scopes = policyScopeSetsForUser(user).orders.view;
    if (scopes.includes('assigned') && !scopes.includes('all')) {
      const membership = await db.query(
        `SELECT w.order_id FROM order_workshops w JOIN users u ON u.employee_id=w.responsible_employee_id
        WHERE w.order_id=$1 AND NOT w.delete_flag AND u.is_active AND u.user_id=$2 FOR SHARE OF w,u`,
        [id, user.id]
      );
      if (!membership.rowCount) {
        if (!scopes.includes('own')) return false;
        return !!(
          await db.query(
            `SELECT 1 FROM orders WHERE order_id=$1 AND NOT delete_flag AND order_kind='production_order' AND (created_by=$2 OR manager_id=$2)`,
            [id, user.id]
          )
        ).rowCount;
      }
    }
  }
  const params: unknown[] = [id];
  const { predicate } = appendOrderReadScopeSql(params, user, 'o');
  const result = await db.query(
    `SELECT 1 FROM orders o WHERE o.order_id=$1 AND NOT o.delete_flag AND o.order_kind='production_order' AND (${predicate})`,
    params
  );
  return !!result.rowCount;
}
async function basis(db: DatabaseClient, user: CurrentUser, target: BindingTarget) {
  const edges: Array<number | null> = [];
  const source = await sheetSource(db, user, [target.orderId], edges);
  if (!source || cadDigest({ source, edges }) !== target.sourceHash) conflict();
  const detail = source.orders[0].details.find((d) => d.id === target.detailId);
  if (!detail?.millingId || (target.level === 'instance') !== target.ordinal > 0 || target.ordinal > detail.n) invalid();
  return { detail, order: source.orders[0] };
}

type Resolution = { recipe: CadRecipeRef | null; ordinals: number[] };
async function resolve(
  db: DatabaseClient,
  body: SheetBindingCommand,
  { order }: { order: SheetOrder },
  lock = false
): Promise<Resolution> {
  const { choice, ordinal, orderId, detailId } = body;
  if (choice.kind === 'reset') return { recipe: null, ordinals: [ordinal] };
  if (choice.kind === 'catalog')
    return { recipe: { code: choice.code, version: choice.version, parameters: {} }, ordinals: [ordinal] };
  if (body.level !== 'instance') invalid();
  const { rows } = await db.query<{ data: CadVariant }>(
    `SELECT v.data FROM cad_variants v JOIN cad_workspaces w ON w.id=v.workspace_id
 WHERE v.id=$1 AND w.order_id=$2 AND v.revision=$3 AND v.kind='working' ${lock ? 'FOR SHARE OF v,w' : ''}`,
    [choice.variantId, orderId, choice.revision]
  );
  const v = rows[0]?.data;
  if (!v || v.sources.length !== 1 || v.sources[0].orderId !== orderId || validateComposition(v.groups, v.sources).length)
    conflict();
  if (
    compareCadSource(v.sources[0], {
      ...v.sources[0],
      orderName: order.name,
      parts: order.details.map((d) => ({
        orderId,
        detailId: d.id,
        detailNumber: d.pos,
        widthMm: d.w,
        heightMm: d.h,
        quantity: d.n,
        thicknessMm: d.t,
        material: d.material,
        millingTypeId: d.millingId,
        millingName: d.milling,
        edgeName: d.edge,
        recipe: d.recipe,
      })),
    }).stale
  )
    conflict();
  let offset = 0;
  for (const g of v.groups) {
    if (g.detailId !== detailId || g.orderId !== orderId) continue;
    if (g.id === choice.groupId) {
      if (!g.recipe || ordinal !== offset + 1) invalid();
      return { recipe: g.recipe, ordinals: Array.from({ length: g.quantity }, (_, i) => offset + i + 1) };
    }
    offset += g.quantity;
  }
  invalid();
}

const scopeOfTarget = `SELECT ${bindingScope('$1::text')} AS scope FROM order_details d
 JOIN sheet_material_types s ON s.sheet_material_type_id=d.sheet_material_type_id
 WHERE d.order_id=$2 AND d.detail_id=$3 AND NOT d.delete_flag`;

export class CadBindingService {
  constructor(private readonly db: DatabaseService, private readonly client: CadClient) {}
  async impact(user: CurrentUser, target: BindingTarget) {
    if (!broad(target)) invalid();
    await access(this.db, user, target);
    const { detail } = await basis(this.db, user, target);
    const result = await this.db.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM order_details d
     JOIN orders o USING(order_id) JOIN sheet_material_types s ON s.sheet_material_type_id=d.sheet_material_type_id
     WHERE o.order_kind='production_order' AND NOT o.delete_flag AND NOT d.delete_flag AND d.milling_type_id=$4
       AND ${bindingScope('$1::text')}=(${scopeOfTarget})`,
      [target.level, target.orderId, target.detailId, detail.millingId]
    );
    return result.rows[0];
  }
  async assign(user: CurrentUser, key: string, requestId: string, body: SheetBindingCommand) {
    if (!key?.trim() || key.length > 200) invalid();
    const { orderId, detailId, level, choice } = body;
    const hash = cadDigest({ operation: 'sheet.binding', body });
    const replay = async (db: DatabaseClient) => {
      const prior = (
        await db.query<{ request_hash: string; result: { count: number } }>(
          'SELECT request_hash,result FROM cad_commands WHERE actor_id=$1 AND idempotency_key=$2',
          [user.id, key]
        )
      ).rows[0];
      if (prior && prior.request_hash !== hash) conflict();
      return prior?.result;
    };
    await access(this.db, user, body);
    const old = await replay(this.db);
    if (old) return old;
    let prepared: Resolution;
    try {
      prepared = await resolve(this.db, body, await basis(this.db, user, body));
    } catch (error) {
      // A parallel retry may have committed between the first lookup and the snapshot read.
      await access(this.db, user, body);
      const committed = await replay(this.db);
      if (committed) return committed;
      throw error;
    }
    const { recipe } = prepared;
    let title = '',
      snapshot = '';
    if (recipe) {
      const catalog = await this.client.catalog();
      const version = catalog.recipes.find((t) => t.code === recipe.code && t.version === recipe.version);
      if (!version || version.configuration_errors?.length) invalid();
      if (choice.kind === 'catalog' && version.snapshot_hash !== choice.snapshot) conflict();
      const [evaluation] = await this.client.evaluate([recipe]);
      if (!evaluation || evaluation.errors.length || Buffer.byteLength(JSON.stringify(recipe)) > 12000) invalid();
      if (evaluation.snapshot_hash && evaluation.snapshot_hash !== version.snapshot_hash) conflict();
      title = version.display_name;
      snapshot = version.snapshot_hash;
    }
    return this.db
      .transaction(
        async (db) => {
          await db.query("SET LOCAL lock_timeout='3s'");
          await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`cad-command:${user.id}:${key}`]);
          await db.query('LOCK TABLE cad_sheet_bindings IN SHARE ROW EXCLUSIVE MODE');
          await db.query('LOCK TABLE cad_recipe_mappings IN SHARE MODE');
          await access(db, user, body, true);
          const previous = await replay(db);
          if (previous) return previous;
          await db.query('SELECT detail_id FROM order_details WHERE order_id=$1 FOR SHARE', [orderId]);
          await db.query(
            `SELECT s.sheet_material_type_id FROM order_details d JOIN sheet_material_types s USING(sheet_material_type_id)
      WHERE d.order_id=$1 FOR SHARE OF s`,
            [orderId]
          );
          const checked = await basis(db, user, body);
          const d = checked.detail;
          const current = await resolve(db, body, checked, true);
          if (cadDigest(current) !== cadDigest(prepared)) conflict();
          const { ordinals } = current;
          const before = d.bindings?.filter((b) => b.level === level && ordinals.includes(b.ordinal)) ?? [];
          if (!recipe && !before.some((b) => b.recipe)) invalid();
          const provenance = choice.kind === 'variant' ? { ...choice, snapshot } : { kind: choice.kind, snapshot };
          const written = await db.query(
            `WITH target AS (${scopeOfTarget})
       INSERT INTO cad_sheet_bindings(id,milling_id,level,scope,ordinal,recipe,title,provenance,actor_id)
       SELECT gen_random_uuid(),$4,$1,scope,i,$6::jsonb,$7,$8::jsonb,$9 FROM target CROSS JOIN unnest($5::int[]) AS idx(i)
       ON CONFLICT(milling_id,scope,level,ordinal) DO UPDATE SET revision=cad_sheet_bindings.revision+1,
         recipe=excluded.recipe,title=excluded.title,provenance=excluded.provenance,actor_id=excluded.actor_id,updated_at=now()
       RETURNING id,ordinal,revision`,
            [
              level,
              orderId,
              detailId,
              d.millingId,
              ordinals,
              recipe ? JSON.stringify(recipe) : null,
              title,
              JSON.stringify(provenance),
              user.id,
            ]
          );
          if (written.rowCount !== ordinals.length) conflict();
          const entityId = written.rows[0].id;
          const event = 'cad.sheet_binding.updated',
            metadata = {
              level,
              ordinals,
              position: d.pos,
              millingId: d.millingId,
              origin: choice.kind,
              command: cadDigest([user.id, key]),
              target: cadDigest(written.rows),
            };
          const audit = await auditService.record(db, {
            event,
            entityType: 'cad_sheet_binding',
            entityId,
            actorUserId: user.id,
            actorUsername: user.username,
            actorRole: user.role,
            requestId,
            source: 'backend',
            relatedOrderId: orderId,
            relatedEntities: [
              { entityType: 'order', entityId: orderId },
              { entityType: 'order_detail', entityId: detailId },
            ],
            before: { digest: cadDigest(before), versions: before.map((b) => b.recipe?.version) },
            after: { digest: cadDigest(recipe), version: recipe?.version ?? null, title },
            diff: { level, ordinals },
            metadata,
          });
          const id = randomUUID();
          await db.query(
            `INSERT INTO cad_events(id,event,entity_id,actor_id,request_id,audit_id,metadata)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,
            [id, event, entityId, user.id, metadata.command, audit, JSON.stringify({ ...metadata, requestId })]
          );
          await db.query('INSERT INTO cad_event_sources(event_id,order_id,detail_id) VALUES($1,$2,$3)', [
            id,
            orderId,
            detailId,
          ]);
          const result = { count: ordinals.length };
          await db.query(
            'INSERT INTO cad_commands(actor_id,idempotency_key,request_hash,result,access_order_ids) VALUES($1,$2,$3,$4::jsonb,$5)',
            [user.id, key, hash, JSON.stringify(result), [orderId]]
          );
          return result;
        },
        { isolation: 'read committed' }
      )
      .catch((err: unknown) => {
        if (['40001', '40P01', '55P03', '23505'].includes((err as { code?: string })?.code ?? '')) conflict();
        throw err;
      });
  }
}
