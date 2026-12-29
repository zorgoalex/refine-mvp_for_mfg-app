import type { OrderDetail, OrderHdfDetail } from '../../types/orders';
import { formatNumber } from '../../utils/numberFormat';

type Milling =
  | { id: number; hdfEnabled?: boolean; hdfEdgeMm?: number | null }
  | { milling_type_id: number; hdf_enabled?: boolean; hdf_edge_mm?: number | null };

export interface HdfDisplay {
  heightMm: number | null;
  widthMm: number | null;
  quantity: number | null;
  areaM2: number;
  status: string;
  isStale: boolean;
}

export interface HdfRow extends HdfDisplay {
  detail: OrderDetail;
  part?: OrderHdfDetail;
}

function rank(part: OrderHdfDetail) {
  if (part.is_stale) return 0;
  if (part.status === 'ok') return 4;
  if (part.status === 'too_narrow') return 3;
  if (part.status === 'config_missing') return 2;
  return 1;
}

// The milling card synchronizes its active automatic ХДФ resource to hdf_enabled.
// A saved calculation is evidence only when the reference is unavailable. An
// override by itself is just a number, and can survive a change of milling.
export function buildOrderHdfRows(
  details: readonly OrderDetail[],
  parts: readonly OrderHdfDetail[],
  millings: readonly Milling[],
  editing = false,
) {
  const byMilling = new Map<number, { enabled?: boolean; edge?: number | null }>();
  for (const milling of millings) {
    if ('milling_type_id' in milling) {
      byMilling.set(Number(milling.milling_type_id), { enabled: milling.hdf_enabled, edge: milling.hdf_edge_mm });
    } else {
      byMilling.set(Number(milling.id), { enabled: milling.hdfEnabled, edge: milling.hdfEdgeMm });
    }
  }
  const bySource = new Map<number, OrderHdfDetail>();
  for (const part of parts) {
    const id = Number(part.source_order_detail_id ?? part.source_order_detail_id_snapshot);
    if (!Number.isSafeInteger(id) || id <= 0 || part.status === 'disabled') continue;
    const previous = bySource.get(id);
    if (!previous || rank(part) > rank(previous)) bySource.set(id, part);
  }

  const rows = new Map<string, HdfRow>();
  for (const detail of details) {
    const key = editing ? detail.temp_id ?? detail.detail_id : detail.detail_id;
    if (key == null || detail.is_placeholder || detail.delete_flag) continue;
    const part = bySource.get(Number(detail.detail_id));
    const millingId = Number(detail.milling_type_id);
    const milling = byMilling.get(millingId);
    // A linked result survives a milling change on the server. Keep its cut
    // and saved dimensions only when the new milling still requires ХДФ.
    const differentMilling = part?.milling_type_id != null && Number(part.milling_type_id) !== millingId;
    if (!(milling?.enabled ?? (!!part && !differentMilling))) continue;
    const edge = detail.hdf_parameter_override_mm ?? milling?.edge;
    const changed = part && (
      differentMilling
      || (part.source_height_mm != null && Number(part.source_height_mm) !== Number(detail.height))
      || (part.source_width_mm != null && Number(part.source_width_mm) !== Number(detail.width))
      || (part.source_quantity != null && Number(part.source_quantity) !== Number(detail.quantity))
      || (edge !== undefined && part.edge_mm !== undefined && Number(part.edge_mm) !== Number(edge))
    );
    rows.set(String(key), {
      detail, part,
      heightMm: part?.hdf_height_mm ?? null,
      widthMm: part?.hdf_width_mm ?? null,
      quantity: part?.quantity ?? detail.quantity ?? null,
      areaM2: part?.area_m2 ?? 0,
      status: changed ? 'source_changed' : part?.status ?? 'pending',
      isStale: !!part?.is_stale,
    });
  }
  return rows;
}

const labels: Record<string, string> = {
  too_narrow: 'Узкая деталь',
  invalid_dimensions: 'Неверный размер',
  config_missing: 'нет настр.',
  source_changed: 'деталь изм.',
  pending: 'Нет расчёта',
};

export function hdfNumber(value: number | null) {
  return value == null || !(value > 0) ? '—' : formatNumber(value, value % 1 === 0 ? 0 : 1);
}

export function hdfStatus(row: HdfDisplay) {
  if (row.isStale) return 'устар.';
  if (row.status !== 'ok') return labels[row.status] ?? 'Нет расчёта';
  return null;
}

export function hdfCellText(display: HdfDisplay | null, parameterMm: unknown, withQuantity = false): string | null {
  if (display && display.status !== 'pending') {
    const status = hdfStatus(display);
    if (status) return status;
    const size = `${hdfNumber(display.heightMm)}×${hdfNumber(display.widthMm)}`;
    return withQuantity ? `${size}, ${hdfNumber(display.quantity)} шт.` : size;
  }
  const parameter = Number(parameterMm);
  if (parameter > 0) return `${formatNumber(parameter, parameter % 1 === 0 ? 0 : 2)} мм`;
  return display ? hdfStatus(display) : null;
}
