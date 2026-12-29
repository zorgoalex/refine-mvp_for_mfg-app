import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const table = readFileSync(
  fileURLToPath(new URL('./OrderDetailTable.tsx', import.meta.url)),
  'utf8',
);
const show = readFileSync(
  fileURLToPath(new URL('../../show.tsx', import.meta.url)),
  'utf8',
);
const hdfTab = readFileSync(
  fileURLToPath(new URL('../tabs/OrderHdfTab.tsx', import.meta.url)),
  'utf8',
);
const appStyles = readFileSync(
  fileURLToPath(new URL('../../../../styles/app.css', import.meta.url)),
  'utf8',
);

describe('order HDF display guards', () => {
  it('uses the same ХДФ rows, controls and conditional column in both order tables', () => {
    for (const source of [show, table]) {
      expect(source).toContain('buildOrderHdfRows(');
      expect(source).toContain('<OrderHdfRows');
      expect(source).toContain('<HdfHeader />');
      expect(source).toContain('<HdfCell rowKey=');
      expect(source).toContain("column.key !== 'hdf_parameter_override_mm'");
      expect(source).toContain('HdfBodyRow');
    }
    expect(table).toContain('<Form.Item name="hdf_parameter_override_mm"');
    expect(show).toContain('<HdfCell rowKey={detail.detail_id} withQuantity />');
  });

  it('uses the live ХДФ parameter in the customer screen mirror after Tab', () => {
    expect(table).toContain('hdf_parameter: hdf ? hdfCellText(hdf, hdf.detail.hdf_parameter_override_mm) : null');
  });

  it('keeps the HDF tab compact and includes original source dimensions', () => {
    expect(hdfTab).toContain('className="order-hdf-table"');
    expect(hdfTab).toContain('tableLayout="fixed"');
    expect(hdfTab).not.toContain('scroll={{ x:');
    expect(hdfTab).toContain("dataIndex: 'source_height_mm'");
    expect(hdfTab).toContain("dataIndex: 'source_width_mm'");
    expect(hdfTab).toContain("dataIndex: 'source_quantity'");
    expect(hdfTab).toContain("hdfHeader('Исх.', 'выс.')");
    expect(hdfTab).toContain("hdfHeader('Исх.', 'шир.')");
    expect(hdfTab).toContain("hdfHeader('Исх.', 'кол.')");
    expect(hdfTab).toContain("hdfHeader('Раскрой')");
    expect(hdfTab).toContain("hdfHeader('Базис', 'раскрой')");
    expect(hdfTab).toContain('hdfDetailIds={selectedHdfDetailIds}');
    expect(hdfTab).toContain('припуск 0,5 мм/стор.');
    expect(appStyles).toContain('.order-hdf-table__header');
    expect(appStyles).toContain('text-wrap: balance');
    expect(appStyles).toContain('.order-hdf-table__number');
    expect(appStyles).toContain('.order-hdf-table__link');
    expect(appStyles).toContain('.order-detail-hdf-cell__size');
  });
});
