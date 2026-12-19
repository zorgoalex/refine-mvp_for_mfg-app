import { createHash, randomUUID } from 'node:crypto';
import { auditService } from '../../common/audit/audit.service';
import { ApiError } from '../../common/errors/api-error';
import type { DatabaseService } from '../../database/database.service';
import type { CurrentUser } from '../../permissions/current-user';
import { loadEvaluationUsersWith } from '../../permissions/user-authorization-snapshot';
import { resolveDrawings, type SheetDetail } from '../../shared/cad-bindings';
import { sheetDrawing } from '../../shared/cad-sheet-drawings';
import type { DrawingRequest, DrawingFile } from '../../shared/cad-sheets';
import type { CadRecipeRef } from '../../shared/cad-workspace';
import type { CadClient } from './cad-client';
import { cadDigest } from './cad-editor-rules';
import { missing, sheetSource } from './cad-sheet-source';
import { invalidPath, VectorDrawing } from './cad-vector';

export function previewPart(key: number, d: SheetDetail, recipe: CadRecipeRef) {
  return {
    part_id: String(key),
    side: 'front',
    width_mm: d.w,
    height_mm: d.h,
    quantity: 1,
    material: d.material,
    thickness_mm: d.t,
    recipe,
    metadata: {
      detailId: d.id,
      edgeType: d.edge,
      excludedOperations: ['obkat'],
    },
  };
}

function requireExport(user: CurrentUser | undefined): asserts user is CurrentUser {
  if (
    !user ||
    !user.permissions.includes('cad.export') ||
    !user.permissions.includes('cad.view') ||
    !user.permissions.includes('cad.edit') ||
    !user.permissions.includes('orders.view') ||
    !user.permissions.includes('cut.view')
  )
    throw new ApiError(403, 'PERMISSION_DENIED', 'Drawing export permission required');
}
function stale(): never {
  throw new ApiError(409, 'CAD_SHEET_CONFLICT', 'Drawing source changed');
}

export async function sheetExport(
  db: DatabaseService,
  client: CadClient,
  user: CurrentUser,
  body: DrawingRequest,
  requestId: string
): Promise<DrawingFile> {
  requireExport(user);
  const { target, format, orderIds, sourceHash } = body;
  const source = await sheetSource(db, user, orderIds);
  if (!source || cadDigest(source) !== sourceHash) stale();
  const owners = new Map(source.orders.flatMap((order) => order.details.map((d) => [d.id, order] as const)));
  const resolved = resolveDrawings(source).drawings;
  const rows = new Map(resolved.map((d) => [d.key, d.row]));
  const placements = 'items' in target ? target.items : [{ key: target.key, x: 0, y: 0, r: false }];
  const first = rows.get(placements[0].key) ?? missing();
  const dims = 'items' in target ? target : first;

  const orders = new Set<number>(),
    details = new Set<number>();
  const copies = new Map<number, typeof placements>();
  for (const p of placements) {
    const row = rows.get(p.key) ?? missing();
    const order = owners.get(row.id)!;
    orders.add(order.id);
    details.add(row.id);
    const kind = sheetDrawing(row).kind;
    if (kind !== 'assigned' && kind !== 'plain')
      throw new ApiError(422, 'CAD_DRAWING_ASSIGNMENT', 'Assign a template before export', {
        order: order.name,
        pos: row.pos,
      });
    const list = copies.get(p.key) ?? [];
    list.push(p);
    copies.set(p.key, list);
  }

  const signal = AbortSignal.timeout(25000);
  const deadline = Date.now() + 25000;
  function checkTime() {
    if (signal.aborted || Date.now() >= deadline)
      throw new ApiError(504, 'CAD_DRAWING_TIMEOUT', 'Drawing time limit exceeded');
  }
  // Retain a single batch of raw geometry. A drawing key can appear more than
  // once even for quantity one (combined sheets across working variants).
  const keys = [...copies.keys()];
  let text: string;
  if (format === 'motion') {
    if (!('items' in target)) invalidPath();
    if (placements.length > 150 || dims.w > 20000 || dims.h > 20000)
      throw new ApiError(413, 'CAD_MOTION_LIMIT', 'Sheet too large');
    const assignment = new Map(resolved.map((d) => [d.key, d]));
    const pieces = placements.map((p) => {
      const row = rows.get(p.key)!;
      if (row.stock !== first.stock || row.t !== first.t)
        throw new ApiError(422, 'CAD_MOTION_MIXED', 'Inconsistent sheet stock');
      if (copies.get(p.key)!.length > assignment.get(p.key)!.quantity)
        throw new ApiError(422, 'CAD_MOTION_DUPLICATE', 'Duplicate sheet instances');
      return {
        x: p.x,
        y: p.y,
        r: p.r,
        w: row.w,
        h: row.h,
        edge: row.edge,
        material: row.material,
        recipe: row.recipe ?? null,
      };
    });
    const output = await client.motion({ w: dims.w, h: dims.h, t: first.t, items: pieces }, signal);
    const count = placements.length;
    if (
      output.w !== dims.w ||
      output.h !== dims.h ||
      output.t !== first.t ||
      output.passes.some((p) => p.part >= count) ||
      output.issues.some((e) => e.part >= count || (e.other !== null && e.other >= count))
    )
      invalidPath();
    if (
      output.text &&
      new Set(
        output.passes
          .filter((p) => p.kind === 'outline' && p.slot === 8 && Math.abs(p.depth - first.t) < 0.00005)
          .map((p) => p.part)
      ).size !== count
    )
      invalidPath();
    const parts = placements.map((p, i) => {
      const { row, ordinal } = assignment.get(p.key)!;
      const owner = owners.get(row.id)!;
      const label =
        '№ ' + owner.name + ' / ' + row.pos + (row.n > 1 && ordinal ? '.' + ordinal : '') + ' · на листе №' + (i + 1);
      return { label, x: p.x, y: dims.h - p.y - (p.r ? row.w : row.h), w: p.r ? row.h : row.w, h: p.r ? row.w : row.h };
    });
    text = JSON.stringify({ ...output, material: first.material, parts });
  } else {
    const drawing = new VectorDrawing(format, dims.w, dims.h);
    for (let i = 0; i < keys.length; i += 20) {
      checkTime();
      const batch = keys.slice(i, i + 20);
      const parts = batch.flatMap((key) => {
        const row = rows.get(key)!;
        return row.recipe ? [previewPart(key, row, row.recipe)] : [];
      });
      const { items } = parts.length ? await client.preview({ units: 'mm', parts }, signal) : { items: [] };
      const byId = new Map(items.map((item) => [item.part_id, item]));
      if (byId.size !== parts.length || items.length !== parts.length) invalidPath();
      for (const key of batch) {
        const row = rows.get(key)!;
        const item = byId.get(String(key));
        const g = item?.result?.geometry;
        if (
          row.recipe &&
          (item?.status !== 'succeeded' ||
            item.result?.errors?.length ||
            !g ||
            (!g.milling.length && row.recipe.code !== 'contour_only'))
        )
          invalidPath();
        const { w, h } = row;
        const geometry = row.recipe
          ? g!
          : {
              boundaries: [
                {
                  path_id: 'outer',
                  layer: 'part_outer',
                  operation: 'part_outer',
                  closed: true,
                  metadata: {},
                  segments: [],
                  points: [
                    { x: 0, y: 0 },
                    { x: w, y: 0 },
                    { x: w, y: h },
                    { x: 0, y: h },
                  ],
                },
              ],
              milling: [],
            };
        for (const p of copies.get(key)!) drawing.add(geometry, h, p);
      }
    }
    text = drawing.finish();
  }
  checkTime();
  const sheet = 'items' in target;
  const number = owners
    .get(first.id)!
    .name.replace(/[^\p{L}\p{N}_-]/gu, '_')
    .slice(0, 50);
  const stem = sheet ? 'sheet-' + target.w + 'x' + target.h : number + '-pos-' + first.pos;
  const name =
    format === 'motion'
      ? 'sheet-motion.json'
      : 'draft-' + stem + (format === 'svg' ? '.svg' : format === 'tools' ? '-layers.dxf' : '-flat.dxf');
  const digest = createHash('sha256').update(text).digest('hex');
  await db.transaction(async (tx) => {
    const fresh = (await loadEvaluationUsersWith(tx, [user.id], { requireActiveRole: true })).get(user.id);
    requireExport(fresh);
    if (fresh.permissionsVersion !== user.permissionsVersion || fresh.roleId !== user.roleId)
      throw new ApiError(401, 'ACCESS_TOKEN_PERMISSIONS_STALE', 'Permissions changed');
    const current = await sheetSource(tx, fresh, orderIds);
    if (!current || cadDigest(current) !== sourceHash) stale();
    const audit = await auditService.record(tx, {
      event: 'cad.sheet_drawing.downloaded',
      entityType: 'cad_sheet_drawing',
      entityId: randomUUID(),
      actorUserId: fresh.id,
      actorUsername: fresh.username,
      actorRole: fresh.role,
      source: 'backend',
      requestId,
      relatedOrderId: [...orders][0],
      statusCode: format,
      before: null,
      after: null,
      diff: null,
      metadata: {
        format,
        scope: sheet ? 'sheet' : 'part',
        itemCount: placements.length,
        uniqueKeys: keys.length,
        digest,
        sourceHash,
        draft: true,
      },
      relatedEntities: [
        ...[...orders].map((entityId) => ({ entityType: 'order', entityId })),
        ...[...details].map((entityId) => ({
          entityType: 'order_detail',
          entityId,
        })),
      ],
    });
    if (!audit) throw new ApiError(500, 'CAD_DRAWING_AUDIT', 'Drawing audit failed');
  });
  return { name, text };
}
