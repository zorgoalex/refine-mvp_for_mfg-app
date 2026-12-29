import { describe, expect, it } from 'vitest';
import type { OrderDetail, OrderHdfDetail } from '../../types/orders';
import { buildOrderHdfRows, hdfCellText } from './hdfDetailRows';

const detail = {
  detail_id: 7, temp_id: 71, detail_number: 1, height: 600, width: 400, quantity: 2, milling_type_id: 12,
} as OrderDetail;
const part: OrderHdfDetail = {
  order_hdf_detail_id: 80, source_order_detail_id_snapshot: 7, milling_type_id: 12,
  hdf_height_mm: 479, hdf_width_mm: 279, quantity: 2, status: 'ok', area_m2: 0.27, version: 1,
};
const milling = { milling_type_id: 12, hdf_enabled: true };

describe('ХДФ в строках деталей', () => {
  it('requires the milling flag even when a parameter or an old linked cut remains', () => {
    const off = { ...milling, hdf_enabled: false };
    const source = { ...detail, hdf_parameter_override_mm: 60 };
    expect(buildOrderHdfRows([source], [], []).size).toBe(0);
    expect(buildOrderHdfRows([source], [part], [off]).size).toBe(0);
    expect(buildOrderHdfRows([{ ...source, milling_type_id: 34 }], [part], [milling]).size).toBe(0);
    expect(buildOrderHdfRows([detail], [{ ...part, status: 'disabled' }], []).size).toBe(0);
  });

  it('shows a pending row without reusing the source dimensions or its job', () => {
    const rows = buildOrderHdfRows([detail], [], [milling]);
    const row = rows.get('7')!;
    expect(row).toMatchObject({ status: 'pending', heightMm: null, widthMm: null, quantity: 2 });
    expect(hdfCellText(row, null)).toBe('Нет расчёта');
    expect(row.part).toBeUndefined();
  });

  it('uses the same saved source for the edit key and the show key and ignores placeholders', () => {
    const hidden = { ...detail, temp_id: 333, is_placeholder: true };
    const editor = buildOrderHdfRows([detail, hidden], [part], [{ id: 12, hdfEnabled: true }], true);
    expect([...editor.keys()]).toEqual(['71']);
    expect(editor.get('71')?.part).toBe(part);
    expect(buildOrderHdfRows([detail], [part], []).get('7')?.part).toBe(part);
    expect(buildOrderHdfRows([detail], [part], [{ id: 12, hdfEnabled: false }]).size).toBe(0);
    expect(buildOrderHdfRows([detail], [{ ...part, source_order_detail_id: 42 }], []).size).toBe(0);
  });

  it('keeps linked cuts marked changed across enabled millings, never on a disabled one', () => {
    const linked = { ...part, bazis_cut_sets: [{ bazisCutSetId: 81, name: 'Тест' }] };
    const next = { ...detail, milling_type_id: 34 };
    const other = { milling_type_id: 34, hdf_enabled: true };
    const row = buildOrderHdfRows([next], [linked], [milling, other]).get('7');
    expect(row).toMatchObject({ status: 'source_changed', heightMm: 479, part: linked });
    expect(buildOrderHdfRows([next], [linked], [{ ...other, hdf_enabled: false }]).size).toBe(0);
  });

  it('detects a cleared override from the effective edge for both lookup formats', () => {
    const saved = { ...part, edge_mm: 60 };
    for (const ref of [{ ...milling, hdf_edge_mm: 67 }, { id: 12, hdfEnabled: true, hdfEdgeMm: 67 }]) {
      const row = (edge: number | null) =>
        buildOrderHdfRows([{ ...detail, hdf_parameter_override_mm: edge }], [saved], [ref]).get('7');
      expect(row(60)?.status).toBe('ok');
      expect(row(null)?.status).toBe('source_changed');
    }
  });

  it('marks a missing edge as changed when a positive override is entered', () => {
    const source = { ...detail, hdf_parameter_override_mm: 60 };
    const previous = { ...part, edge_mm: null, status: 'invalid_dimensions' };
    expect(buildOrderHdfRows([source], [previous], [milling]).get('7')?.status).toBe('source_changed');
  });

  it('prefers a fresh result and marks stale and changed source data', () => {
    const stale = { ...part, is_stale: true };
    const rows = buildOrderHdfRows([detail], [stale, part], [milling]);
    expect(rows.get('7')?.part).toBe(part);
    expect(hdfCellText(rows.get('7')!, null, true)).toBe('479×279, 2 шт.');
    expect(hdfCellText(buildOrderHdfRows([detail], [stale], []).get('7')!, null)).toBe('устар.');
    const changed = buildOrderHdfRows([detail], [{ ...part, source_width_mm: 500 }], []);
    expect(changed.get('7')?.status).toBe('source_changed');
  });
});
