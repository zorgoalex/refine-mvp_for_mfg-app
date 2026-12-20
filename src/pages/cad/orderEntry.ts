import type { SheetOrder } from '@shared/cad-sheets';
import type { cadApi } from '../../api/cadApi';

export function supportsCadEntry(variant: string | undefined) {
  return variant === 'evolution' || variant === 'workbench';
}

type Capabilities = Awaited<ReturnType<typeof cadApi.capabilities>>;
export function canPlan(caps: Capabilities | undefined, can: (right: string) => boolean) {
  return !!(
    caps?.enabled &&
    caps.editorEnabled &&
    caps.independentInstances &&
    caps.sheetsEnabled &&
    can('orders.view') &&
    can('cad.view') &&
    can('cad.edit') &&
    can('cut.view')
  );
}

type Position = { id: number; pos: number; n: number; w: number; h: number; stock: number };
type Detail = {
  detail_id?: number;
  detail_number?: number;
  quantity?: number;
  width?: number;
  height?: number;
  sheet_material_type_id?: number | null;
};
type Transfer = { owner: string; orderId: number; mode: 'focus' | 'jobs'; rows: Position[] };

export function snapshotRows(details: Detail[], ids: number[]): Position[] | null {
  const wanted = new Set(ids);
  if (!wanted.size || wanted.size !== ids.length) return null;
  const rows: Position[] = [];
  for (const d of details) {
    const id = Number(d.detail_id);
    if (!wanted.delete(id)) continue;
    const pos = Number(d.detail_number),
      n = Number(d.quantity),
      stock = Number(d.sheet_material_type_id);
    const w = Number(d.width),
      h = Number(d.height);
    if (
      ![id, pos, n, stock].every((v) => Number.isSafeInteger(v) && v > 0) ||
      ![w, h].every((v) => Number.isFinite(v) && v > 0)
    )
      return null;
    rows.push({ id, pos, n, w, h, stock });
  }
  return wanted.size ? null : rows;
}

// The editor expands the server snapshot in its original order, independent of the card's sort and grouping.
export function resolveTransfer(request: Transfer, orders: SheetOrder[]): number[] | null {
  if (orders.length !== 1 || orders[0].id !== request.orderId) return null;
  const wanted = new Map(request.rows.map((row) => [row.id, row]));
  const ids: number[] = [];
  let offset = 0;
  for (const row of orders[0].details) {
    if (!Number.isSafeInteger(row.n) || row.n < 1 || offset + row.n > 1000) return null;
    const before = wanted.get(row.id);
    if (before) {
      if (
        before.pos !== row.pos ||
        before.n !== row.n ||
        before.w !== row.w ||
        before.h !== row.h ||
        before.stock !== row.stock
      )
        return null;
      for (let i = 0; i < row.n; i++) ids.push(offset + i);
      wanted.delete(row.id);
    }
    offset += row.n;
  }
  if (wanted.size || !ids.length) return null;
  return request.mode === 'focus' ? [ids[0]] : ids;
}

// Only the nonce travels in history. A newer click supersedes any pending transfer.
let pending: { key: string; request: Transfer } | undefined;
export function createTransfer(request: Transfer) {
  const key = crypto.randomUUID();
  pending = { key, request };
  return key;
}
export function takeTransfer(key: unknown, owner: string, orderId: number, navigation: string) {
  if (!pending || pending.key !== key) return;
  const { request } = pending;
  pending = undefined;
  if (navigation === 'PUSH' && request.owner === owner && request.orderId === orderId) return request;
}
