// src/pages/orders/components/tables/OrderDetailTable.detailGrouping.test.ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const table = readFileSync(join(__dirname, 'OrderDetailTable.tsx'), 'utf8');
const tab = readFileSync(join(__dirname, '../tabs/OrderDetailsTab.tsx'), 'utf8');
const form = readFileSync(join(__dirname, '../OrderForm.tsx'), 'utf8');

describe('edit-form detail grouping', () => {
  it('tab owns grouping state and renders controls', () => {
    expect(tab).toContain('useDetailGrouping');
    expect(tab).toContain('<DetailGroupingControls');
    expect(tab).toContain('groupField');
  });
  it('table builds grouped rows and marks the table grouped', () => {
    expect(table).toContain('buildGroupedRows');
    expect(table).toContain("'separator'");
    expect(table).toContain("'summary'");
    expect(table).toContain('details-grouped');
  });
  it('uses the paginated detail grid plus prepared rows when separation is off (no clustering)', () => {
    expect(table).toMatch(/groupingActive\s*\?\s*[^:]*buildGroupedRows[\s\S]*?:\s*spreadsheetNavigationDetails/);
  });
  it('disables column sorters when grouping is active', () => {
    expect(table).toMatch(/groupingActive[\s\S]{0,80}(sorter|defaultSortOrder)/);
  });
  it('makes row selection separator-aware', () => {
    expect(table).toContain('getCheckboxProps');
  });
  it('renders group summaries with the same total columns and colors as the overall summary', () => {
    expect(table).toContain('renderGroupedSummaryValue');
    expect(table).toContain("key === 'quantity'");
    expect(table).toContain("key === 'area'");
    expect(table).toContain("key === 'detail_cost'");
    expect(table).toContain("color: '#1890ff'");
    expect(table).toContain("color: '#52c41a'");
    expect(table).toContain('detail-group-summary');
  });
  it('renders summary totals without layout measuring or text scaling', () => {
    expect(table).toContain('SUMMARY_TEXT_BASE_STYLE');
    expect(table).toContain("width: 'max-content'");
    expect(table).toContain("whiteSpace: 'nowrap'");
    expect(table).toContain("fontVariantNumeric: 'tabular-nums'");
    expect(table).toContain('fontSize: 13.2');
    expect(table).not.toContain('ResizeObserver');
    expect(table).not.toContain('scrollWidth');
    expect(table).not.toContain('clientWidth');
    expect(table).not.toContain('scaleX');
  });
  it('shows the live detail-cost total in the bottom summary row', () => {
    expect(table).toContain('LiveOrderDetailCostSummary');
    expect(table).toContain('calculateLiveOrderDetailCostTotal(details, editingKey, editingValue)');
    expect(table).toContain('Итого по сумме:');
  });
  it('keeps requested spreadsheet columns at 70% of their previous widths', () => {
    expect(table).toContain('ORDER_DETAIL_COLUMN_WIDTHS');
    expect(table).toContain('detailNumber: 44');
    expect(table).toContain('height: 67');
    expect(table).toContain('width: 67');
    expect(table).toContain('quantity: 54');
    expect(table).toContain('area: 90');
    expect(table).toContain('millingType: 119');
    expect(table).toContain('edgeType: 73');
    expect(table).toContain('sheetMaterial: 126');
    expect(table).toContain('millingCostPerSqm: 78');
    expect(table).toContain('detailCost: 105');
    for (const key of [
      'height',
      'width',
      'quantity',
      'area',
      'millingType',
      'edgeType',
      'sheetMaterial',
      'millingCostPerSqm',
      'detailCost',
    ]) {
      expect(table).toContain(`width: ORDER_DETAIL_COLUMN_WIDTHS.${key}`);
    }
  });
  it('renders a persisted-only group checkbox + group label on separators when cutSelectable', () => {
    expect(table).toContain('cutSelectable');
    expect(table).toContain('groupCheckboxState');
    expect(table).toContain('toggleGroupSelection');
    expect(table).toMatch(/detail_id\s*!=\s*null/); // groupKeyOf excludes temp-only rows
    expect(table).toContain('groupLabelOf');
    expect(table).toContain('groupValueOf');
    expect(table).toContain('row as any).label');
  });
  it('edit tab wires add-to-cut with persisted-id mapping + group-selectable table', () => {
    expect(tab).toContain('AddToCutModal');
    expect(tab).toContain('Добавить выбранные в раскрой');
    expect(tab).toContain('cutSelectable');
    expect(tab).toContain('selectedDetailIds');
    expect(tab).toContain('orderNames={[header.order_name]}');
  });
  it('wires persisted detail transfer into row context menu', () => {
    expect(table).toContain("key: 'action:transfer'");
    expect(table).toContain('Перенести детали');
    expect(table).toContain('onTransferRows(contextTransferRowKeys)');
    expect(tab).toContain('getTransferRowsDisabledReason={getTransferRowsDisabledReason}');
    expect(tab).toContain('onTransferRows={handleTransferRows}');
  });
  it('edit detail table exposes a cut.view-gated Раскрой column refreshed by cut ready events', () => {
    expect(tab).toContain("const cutColumnEnabled = featureFlags.useBackendCut && can('cut.view')");
    expect(tab).toContain('useCutDetailLastReady');
    expect(tab).toContain('cutJobByDetailId={cutColumnEnabled ? cutJobMaps.cutJobByDetailId : undefined}');
    expect(tab).toContain('bathCutJobByDetailId={cutColumnEnabled ? cutJobMaps.bathCutJobByDetailId : undefined}');
    expect(table).toContain("key: 'cut_job'");
    expect(table).toContain("key: 'bath_cut_job'");
    expect(table).toContain('const ORDER_DETAIL_TABLE_CUT_JOB_COLUMN_WIDTH = 180');
    expect(table).toContain('const ORDER_DETAIL_TABLE_CUT_JOB_NAME_FONT_SIZE = 7.7');
    expect(table).toContain('nameFontSize={ORDER_DETAIL_TABLE_CUT_JOB_NAME_FONT_SIZE}');
    expect(table).toContain('cutJobDeepLink(ref)');
  });
  it('quick-adds a new detail row on ArrowDown from the last row and preserves the target column', () => {
    expect(table).toContain('requestQuickAddFromLastRow');
    expect(table).toContain("direction === 'down' && isLastSpreadsheetRow(record)");
    expect(table).toContain('currentRecord && isLastSpreadsheetRow(currentRecord)');
    expect(table).toContain('getSpreadsheetNavigationRowKeys().at(-1) === String(getRowKey(detail))');
    expect(table).toContain('isLastOrderDetailRow(spreadsheetNavigationDetails, detail)');
    expect(table).toContain("editorDirection === 'down'");
    expect(table).toContain('pendingQuickAddFocusFieldRef.current = columnKey');
    expect(table).toContain('focusSpreadsheetCoordinate({');
    expect(tab).toContain('const handleQuickAdd = async (skipCurrentSave = false): Promise<boolean>');
  });
  it('leaves ArrowDown to all five native Select controls and keeps virtualization enabled', () => {
    expect(table).not.toMatch(/onKeyDown=.*handleArrowDownFromEditableCell.*milling_type_id/);
    expect(table).not.toMatch(/onKeyDown=.*handleArrowDownFromEditableCell.*edge_type_id/);
    expect(table).not.toMatch(/onKeyDown=.*handleArrowDownFromEditableCell.*sheet_material_type_id/);
    expect(table).not.toMatch(/handleArrowDownFromEditableCell\(e, d, 'film_id'\)/);
    expect(table).not.toMatch(/onKeyDown=.*handleArrowDownFromEditableCell.*production_status_id/);
    expect(table.match(/\bvirtual\b/g)?.length ?? 0).toBeGreaterThanOrEqual(5);
    expect(table).not.toContain('dropdownMatchSelectWidth={false}');
  });
  it('ranks detail references by current-order history over catalog order', () => {
    for (const field of [
      'milling_type_id',
      'edge_type_id',
      'sheet_material_type_id',
      'film_id',
      'production_status_id',
    ]) {
      expect(table).toContain(`'${field}'`);
    }
    expect(table).toContain('sheetMaterials.catalogOptions');
    expect(table).toContain('promoteOrderDetailOptions');
  });
  it('keeps placeholders out of business selection but in keyboard navigation', () => {
    expect(table).toContain('realSortedDetails');
    expect(table).toContain('placeholderDetails');
    expect(table).toContain('isOrderDetailPlaceholder');
    expect(table).toContain('sortedDetails[currentIndex + 1]');
    expect(form).toContain('ensureMinimumDetailRows(MIN_ORDER_DETAIL_GRID_ROWS');
    expect(form).toContain('businessOrderDetails(formValues.details ?? [])');
    expect(table).toContain('{ ...values, is_placeholder: false }');
    expect(table).toContain('startInitialHeightEdit');
    expect(tab).toContain('tableRef.current.startInitialHeightEdit(firstDetail)');
  });
});
