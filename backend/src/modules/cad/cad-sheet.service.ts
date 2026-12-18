import { randomUUID } from 'node:crypto';
import type { DatabaseService } from '../../database/database.service';
import type { DatabaseClient } from '../../database/database.types';
import type { CurrentUser } from '../../permissions/current-user';
import { ApiError } from '../../common/errors/api-error';
import { auditService } from '../../common/audit/audit.service';
import type {
  DrawingRequest,
  SheetAck,
  SheetSave,
  SheetSource,
  SheetState,
  SheetPreview,
  SheetGeometry,
  SheetProject,
} from '../../shared/cad-sheets';
import type { CadClient } from './cad-client';
import { allVisible, missing, sheetSource, validateSheets } from './cad-sheet-source';
import { visibleBindingAccess } from './cad-binding.service';
import { resolveDrawings, hasBindings, withoutBindings } from '../../shared/cad-bindings';
import { sheetDrawing } from '../../shared/cad-sheet-drawings';
import { previewPart, sheetExport } from './cad-sheet-export';
import { cadDigest } from './cad-editor-rules';

import type { CadPath } from '../../shared/cad-api';

// Keep the sheet wire format (polylines) and bound expansion before allocating.
// Sample in native Y-up coordinates. The studio flips Y exactly once on display.
export function sheetPolyline(path: Pick<CadPath, 'points' | 'segments'>, budget: number) {
  if (!path.segments?.some((s) => s.segment_type === 'arc'))
    return path.points.length >= 2 && path.points.length <= budget ? path.points : null;
  if (path.segments.length + 1 > budget) return null;
  const points = [path.segments[0].start];
  for (const { segment_type, start, end, center, radius_mm: radius, clockwise } of path.segments) {
    if (points.length >= budget) return null;
    if (segment_type === 'arc') {
      if (!center || !radius || radius <= 0) return null;
      const from = Math.atan2(start.y - center.y, start.x - center.x);
      let angle = Math.atan2(end.y - center.y, end.x - center.x) - from;
      if (clockwise && angle >= 0) angle -= 2 * Math.PI;
      if (!clockwise && angle <= 0) angle += 2 * Math.PI;
      // At most 0.1 mm chord error and at least 12 edges per quarter turn.
      const step = Math.min(Math.PI / 24, 2 * Math.acos(Math.max(-1, 1 - 0.1 / radius)));
      const n = Math.ceil(Math.abs(angle) / step);
      if (!Number.isFinite(n) || points.length + n > budget) return null;
      for (let i = 1; i < n; i++) {
        const a = from + (angle * i) / n;
        points.push({ x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) });
      }
    }
    points.push(end);
  }
  return points;
}

type Row = SheetAck & { source_hash: string; source: SheetSource; order_ids: string[]; state: SheetState };
const ack = ({ id, name, revision }: SheetAck) => ({ id, name, revision });
function conflict(): never {
  throw new ApiError(409, 'CAD_SHEET_CONFLICT', 'Project or source has changed');
}

export class CadSheetService {
  constructor(private readonly db: DatabaseService, private readonly client: CadClient, private readonly enabled: boolean) {}
  async available() {
    return (
      this.enabled &&
      (
        await this.db.query<{ ready: boolean }>(
          "SELECT to_regclass('cad_sheet_plans') IS NOT NULL AND to_regclass('cad_sheet_bindings') IS NOT NULL AS ready"
        )
      ).rows[0].ready
    );
  }
  async require(user: CurrentUser) {
    if (
      !user.permissions.includes('cad.view') ||
      !user.permissions.includes('cad.edit') ||
      !user.permissions.includes('orders.view') ||
      !user.permissions.includes('cut.view')
    )
      throw new ApiError(403, 'PERMISSION_DENIED', 'Sheet planning permission required');
    if (!(await this.available())) throw new ApiError(503, 'CAD_DISABLED', 'Sheet planning is disabled');
  }
  private async read(db: DatabaseClient, user: CurrentUser, id: string, lock = false) {
    const params: unknown[] = [user.id, id];
    const row = (
      await db.query<Row>(
        `SELECT p.* FROM cad_sheet_plans p WHERE p.owner_id=$1 AND p.id=$2
      AND ${allVisible(params, user)} ${lock ? 'FOR UPDATE' : ''}`,
        params
      )
    ).rows[0];
    return row ?? missing();
  }
  async list(user: CurrentUser, page: number) {
    await this.require(user);
    const params: unknown[] = [user.id, (page - 1) * 25];
    const { rows } = await this.db.query<SheetAck>(
      `SELECT p.id,p.name,p.revision FROM cad_sheet_plans p
      WHERE p.owner_id=$1 AND ${allVisible(params, user)} ORDER BY updated_at DESC,id LIMIT 26 OFFSET $2`,
      params
    );
    return { plans: rows.slice(0, 25), more: rows.length > 25 };
  }
  async prepare(user: CurrentUser, ids: number[], aware = true): Promise<SheetProject> {
    await this.require(user);
    const edges: Array<number | null> = [];
    const source = await sheetSource(this.db, user, ids, edges);
    if (!source) throw new ApiError(422, 'CAD_SHEET_SOURCE', 'Check quantities, dimensions and sheet materials');
    if (!aware && hasBindings(source)) conflict();
    return {
      source,
      sourceHash: cadDigest(source),
      ...(aware
        ? { bindingHash: cadDigest({ source, edges }), bindingAccess: await visibleBindingAccess(this.db, user, ids) }
        : {}),
    };
  }
  async get(user: CurrentUser, id: string, aware = true): Promise<SheetProject> {
    await this.require(user);
    const row = await this.read(this.db, user, id);
    if (!aware && hasBindings(row.source)) conflict();
    const current = await sheetSource(this.db, user, row.order_ids.map(Number));
    return {
      plan: ack(row),
      source: row.source,
      state: row.state,
      sourceHash: row.source_hash,
      stale: cadDigest(current) !== row.source_hash,
    };
  }
  async drawing(user: CurrentUser, body: DrawingRequest, requestId: string) {
    await this.require(user);
    return sheetExport(this.db, this.client, user, body, requestId);
  }
  async preview(user: CurrentUser, body: SheetPreview, aware = true): Promise<SheetGeometry> {
    await this.require(user);
    let source =
      'planId' in body
        ? (await this.read(this.db, user, body.planId)).source
        : await sheetSource(this.db, user, body.orderIds);
    if (!aware && source && hasBindings(source)) {
      if ('planId' in body) conflict();
      source = withoutBindings(source);
    }
    if (!source || ('sourceHash' in body && cadDigest(source) !== body.sourceHash)) conflict();
    const rows = resolveDrawings(source).drawings.filter((d) => body.detailIds.includes(d.key));
    if (rows.length !== body.detailIds.length) missing();
    const parts = rows.flatMap(({ row: d, key }) => {
      const { recipe } = sheetDrawing(d);
      if (!recipe) return [];
      return [previewPart(key, d, recipe)];
    });
    const geometry: SheetGeometry = {};
    if (!parts.length) return geometry;
    const { items } = await this.client.preview({ units: 'mm', parts });
    let budget = 50000;
    let axisBudget = 1024; // Never displace a drawing to fit a clearance axis.
    itemLoop: for (const item of items) {
      const paths = item.result?.geometry?.milling;
      const part = parts.find((p) => p.part_id === item.part_id);
      if (item.status !== 'succeeded' || !paths || item.result?.errors?.length || !part) continue;
      if (!paths.length && part.recipe.code !== 'contour_only') continue;
      let remaining = budget;
      let remainingAxis = axisBudget;
      const lines: SheetGeometry[number] = [];
      for (const [index, path] of paths.entries()) {
        const points = sheetPolyline(path, remaining);
        if (!points) continue itemLoop;
        remaining -= points.length;
        const line: SheetGeometry[number][number] = { closed: path.closed, points };
        lines.push(line);
        const cut = item.result?.clearance?.[index];
        if (!cut || cut.path_id !== path.path_id || (cut.axis?.length ?? 0) > remainingAxis) continue;
        const area = path.closed && ['through_cut', 'pocket'].includes(path.operation);
        const shifted = path.operation === 'integrated_handle_clear' || !!path.metadata?.inward_shift_mm;
        if (area !== (cut.quality === 'area') || shifted !== !!cut.axis) continue;
        const depth = path.depth_mm ?? undefined;
        if (area ? cut.radius_mm !== 0 : !depth || depth <= 0 || cut.radius_mm <= 0) continue;
        remainingAxis -= cut.axis?.length ?? 0;
        line.cut = {
          quality: cut.quality,
          radius: cut.radius_mm,
          depth,
          slot: path.slot ?? undefined,
          tolerance: path.segments?.some((s) => s.segment_type === 'arc') ? 0.1 : 0,
          axis: cut.axis,
        };
      }
      budget = remaining;
      axisBudget = remainingAxis;
      geometry[Number(item.part_id)] = lines;
    }
    return geometry;
  }
  async save(user: CurrentUser, key: string, requestId: string, body: SheetSave, aware = true): Promise<SheetAck> {
    await this.require(user);
    if (!key?.trim() || key.length > 200) throw new ApiError(422, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency key required');
    const hash = cadDigest({ operation: 'cad.sheet_plan.save', body });
    return this.db.transaction(
      async (db) => {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`cad-command:${user.id}:${key}`]);
        const old = (
          await db.query<{ request_hash: string; result: SheetAck; access_order_ids: string[] }>(
            'SELECT request_hash,result,access_order_ids FROM cad_commands WHERE actor_id=$1 AND idempotency_key=$2',
            [user.id, key]
          )
        ).rows[0];
        if (old) {
          if (old.request_hash !== hash) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Request changed');
          const plan = await this.read(db, user, old.result.id);
          if (plan.order_ids.join() !== old.access_order_ids.join() || plan.order_ids.join() !== body.orderIds.join())
            missing();
          return old.result;
        }
        const prior = body.id ? await this.read(db, user, body.id, true) : null;
        if (
          prior &&
          (prior.order_ids.join() !== body.orderIds.join() ||
            prior.revision !== body.revision ||
            prior.source_hash !== body.sourceHash)
        )
          conflict();
        let source = await sheetSource(db, user, body.orderIds);
        // Existing tabs may still need to save a pre-deployment draft. Only the
        // old, exact server hash is admissible and never over a layered plan.
        if (!aware && source) {
          if (prior && hasBindings(prior.source)) conflict();
          source = withoutBindings(source);
        }
        if (!source || cadDigest(source) !== body.sourceHash) conflict();
        const counts = validateSheets(body.state, source);
        const result = { id: body.id ?? randomUUID(), revision: body.revision + 1, name: body.name };
        const params = [result.id, user.id, body.name, JSON.stringify(body.state)];
        if (prior) {
          const changed = await db.query(
            `UPDATE cad_sheet_plans SET name=$3,state=$4,revision=revision+1,updated_at=clock_timestamp()
          WHERE id=$1 AND owner_id=$2 AND revision=$5`,
            [...params, body.revision]
          );
          if (!changed.rowCount) conflict();
        } else {
          await db.query(
            `INSERT INTO cad_sheet_plans(id,owner_id,name,state,revision,order_ids,source_hash,source)
          VALUES ($1,$2,$3,$4,1,$5,$6,$7)`,
            [...params, body.orderIds, body.sourceHash, JSON.stringify(source)]
          );
        }
        const metadata = { revision: result.revision, orders: source.orders.length, ...counts, digest: hash };
        const event = 'cad.sheet_plan_saved',
          eventId = randomUUID();
        const links = source.orders.flatMap((o) => o.details.map((d) => ({ ord: o.id, detail: d.id })));
        const audit = await auditService.record(db, {
          event,
          entityType: 'cad_sheet_plan',
          entityId: result.id,
          actorUserId: user.id,
          actorUsername: user.username,
          actorRole: user.role,
          requestId,
          source: 'backend',
          metadata,
          relatedOrderId: body.orderIds[0],
          before: prior ? { revision: prior.revision } : null,
          after: { revision: result.revision },
          diff: { revision: [body.revision, result.revision] },
          relatedEntities: [
            ...body.orderIds.map((entityId) => ({ entityType: 'order', entityId })),
            ...links.map((l) => ({ entityType: 'order_detail', entityId: l.detail })),
          ],
        });
        await db.query(
          `INSERT INTO cad_events(id,event,entity_id,actor_id,request_id,audit_id,metadata)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [eventId, event, result.id, user.id, cadDigest([user.id, key]), audit, JSON.stringify({ ...metadata, requestId })]
        );
        await db.query(
          `INSERT INTO cad_event_sources(event_id,order_id,detail_id)
        SELECT $1,ord,detail FROM jsonb_to_recordset($2::jsonb) AS t(ord bigint,detail bigint)`,
          [eventId, JSON.stringify(links)]
        );
        await db.query(
          `INSERT INTO cad_commands(actor_id,idempotency_key,request_hash,result,access_order_ids)
        VALUES ($1,$2,$3,$4,$5)`,
          [user.id, key, hash, JSON.stringify(result), body.orderIds]
        );
        return result;
      },
      { isolation: 'read committed' }
    );
  }
}
