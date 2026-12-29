import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const showSource = readFileSync(fileURLToPath(new URL('./show.tsx', import.meta.url)), 'utf8');
const orderFormSource = readFileSync(fileURLToPath(new URL('./components/OrderForm.tsx', import.meta.url)), 'utf8');
const headerSource = readFileSync(fileURLToPath(new URL('./components/sections/OrderShowHeader.tsx', import.meta.url)), 'utf8');
const editHeaderSource = readFileSync(fileURLToPath(new URL('./components/sections/OrderHeaderSummary.tsx', import.meta.url)), 'utf8');
const editDetailTableSource = readFileSync(fileURLToPath(new URL('./components/tables/OrderDetailTable.tsx', import.meta.url)), 'utf8');
const appCss = readFileSync(fileURLToPath(new URL('../../styles/app.css', import.meta.url)), 'utf8');
const operationalCss = readFileSync(fileURLToPath(new URL('../../ui-operational/operational.css', import.meta.url)), 'utf8');
const operationalHeaderSource = headerSource.match(/if \(isOperational\) \{[\s\S]*?\n  \}\n\n  if \(compactSticky\)/)?.[0] ?? '';
const operationalEditHeaderSource = editHeaderSource.match(/if \(isOperational\) \{[\s\S]*?\n  \}\n\n  return \(/)?.[0] ?? '';
const compactHeaderSource = headerSource.match(/if \(compactSticky\) \{[\s\S]*?\n  \}\n\n  return \(/)?.[0] ?? '';
const compactLineCss = appCss.match(/\.order-show-header__compact-line \{[\s\S]*?\n\}/)?.[0] ?? '';

describe('OrderShow sticky detail header guards', () => {
  it('keeps the order summary, tabs, detail actions, and detail header in the sticky stack', () => {
    expect(showSource).toContain('order-show-summary-tabs-sticky');
    expect(showSource).toContain('order-show-tabs-shell');
    expect(showSource).toContain('order-show-details-toolbar');
    expect(showSource).toContain('order-show-details-table');
    expect(showSource).toContain('orderShowStickyEnabled');
  });

  it('uses the shared hysteresis helper to resolve the stuck sticky summary state', () => {
    expect(showSource).toContain("import { resolveStickySummaryStuck } from './utils/stickySummaryStuck';");
    expect(showSource).toContain('resolveStickySummaryStuck({');
    expect(orderFormSource).toContain("import { resolveStickySummaryStuck } from '../utils/stickySummaryStuck';");
    expect(orderFormSource).toContain('resolveStickySummaryStuck({');
  });

  it('keeps the order edit summary sticky only when the details list exceeds the viewport', () => {
    expect(orderFormSource).toContain('orderFormDetailsBlockRef');
    expect(orderFormSource).toContain('orderFormStickyEnabled');
    expect(orderFormSource).toContain("activeTab === 'details'");
    expect(orderFormSource).toContain('block.scrollHeight > Math.max(320, availableHeight)');
    expect(orderFormSource).toContain('order-show-page--sticky-enabled');
    expect(orderFormSource).toContain('order-show-summary-tabs-sticky');
    expect(orderFormSource).toContain('compactSticky={orderFormStickyEnabled && orderFormSummaryStuck}');
    expect(orderFormSource).toContain('<OrderHeaderSummary compactSticky={orderFormStickyEnabled && orderFormSummaryStuck} />\n              </div>\n              <Tabs');
    expect(orderFormSource).toContain('<OrderHeaderSummary compactSticky={orderFormStickyEnabled && orderFormSummaryStuck} />\n        </div>\n\n        {/* Editable tabs */}\n        <Tabs');
    expect(editHeaderSource).toContain('compactSticky?: boolean');
    expect(editHeaderSource).toContain("order-show-operational-summary--compact");
    expect(editHeaderSource).toContain('order-show-header--compact-sticky');
    expect(operationalCss).toMatch(/\.order-form-operational__workspace[\s\S]*overflow:\s*visible/);
  });

  it('switches the order summary to the compact one-line variant only when stuck', () => {
    expect(headerSource).toContain('compactSticky?: boolean');
    expect(showSource).toContain('compactSticky={orderShowStickyEnabled && orderShowSummaryStuck}');
    expect(headerSource).toContain('order-show-header--compact-sticky');
    expect(headerSource).toContain('order-show-header__compact-line');
  });

  it('repeats every classic head action in the scrolled bar as an icon, with the short materials', () => {
    const bar = showSource.slice(showSource.indexOf('const classicBarActions ='), showSource.indexOf('const workbenchLinkItems'));
    for (const label of ['Изменить', 'Обновить', 'Печать', 'Экспорт в Excel', 'PDF для производства', 'Ещё действия']) {
      expect(bar).toContain(`<Tooltip title="${label}">`);
      expect(bar).toContain(`aria-label="${label}"`);
    }
    expect(bar).toContain('{orderSendAction}');
    expect(bar).toContain('ref={setClientScreenBarSlot}');
    expect(bar).not.toContain('</Button>');
    expect(showSource.match(/menu=\{classicMoreMenu\}/g)?.length).toBe(2);
    expect(showSource).toContain('compactActions={classicBarActions}');
    expect(showSource).toContain('const ORDER_SHOW_COMPACT_HEADER_TALL_HEIGHT = 60;');
    expect(headerSource.match(/<OrderShowCompactBar/g)?.length).toBe(2);
    expect(headerSource.match(/shortOrderMaterials\(materialSummaryItems/g)?.length).toBe(2);
  });

  it('shows actual order and payment statuses in the operational summary', () => {
    expect(operationalHeaderSource).toContain("{withRoundSuffix(record?.order_status_name || 'Не назначен', record?.production_round)}");
    expect(operationalHeaderSource).toContain("{record?.payment_status_name || 'Не назначен'}");
    expect(operationalHeaderSource).not.toContain("{isAtRisk ? 'Под риском' : 'В работе'}");
    expect(operationalHeaderSource).not.toContain('`${paymentPercent}%`');
  });

  it('shows the same actual statuses in the operational edit summary', () => {
    expect(operationalEditHeaderSource).toContain("{withRoundSuffix(orderStatusData?.data?.order_status_name || 'Не назначен', header.production_round)}");
    expect(operationalEditHeaderSource).toContain("{paymentStatusData?.data?.payment_status_name || 'Не назначен'}");
    expect(operationalEditHeaderSource).not.toContain("{daysToDeadline != null && daysToDeadline < 0 ? 'Под риском' : 'В работе'}");
    expect(operationalEditHeaderSource).not.toContain('`${paymentPercent}%`');
  });

  it('keeps the compact stuck summary dense enough to avoid horizontal scrolling', () => {
    expect(compactHeaderSource).toContain('<StarOutlined aria-hidden');
    expect(headerSource).toContain('paidAmount > 0 ? `опл.');
    expect(compactHeaderSource).toContain('поз.');
    expect(compactHeaderSource).toContain('дет.');
    expect(compactHeaderSource).not.toContain('приоритет {record?.priority');
    expect(compactHeaderSource).not.toContain('оплачено ${formatNumber(paidAmount');
    expect(compactHeaderSource).not.toContain('Примечание: {record?.notes');
    expect(compactHeaderSource).not.toContain('Материал: <Text strong>{materialsSummary}</Text>');
    expect(compactHeaderSource).not.toContain('Площадь: <Text strong>{formatNumber(totals.total_area');
    expect(compactLineCss).toContain('overflow: hidden;');
    expect(compactLineCss).not.toContain('overflow-x: auto;');
  });

  it('shows detail Basis project numbers before the doweling fallback in the order summary', () => {
    expect(headerSource).toContain("import { collectOrderBasisProjects } from './orderBasisProjects';");
    expect(editHeaderSource).toContain("import { collectOrderBasisProjects } from './orderBasisProjects';");
    expect(headerSource).toContain('const basisProjects = useMemo(() => collectOrderBasisProjects(details || []), [details]);');
    expect(editHeaderSource).toContain('const basisProjects = useMemo(() => collectOrderBasisProjects(businessDetails), [businessDetails]);');
    expect(headerSource).toContain('basisProjects.length > 0 ? basisProjects.join');
    expect(editHeaderSource).toContain('basisProjects.length > 0 ? basisProjects.join');
    expect(headerSource).toContain('latestDowelingLink?.doweling_order?.doweling_order_name');
    expect(editHeaderSource).toContain('latestDowelingLink?.doweling_order?.doweling_order_name');
    expect(headerSource).toContain('record?.doweling_order_name');
    expect(editHeaderSource).toContain('header.doweling_order_name');
    // в карточке заказа Базис-проекты — красные ссылки на свои карточки (с возвратом в заказ)
    expect(headerSource).toContain('Базис-проект: <Text strong className="order-show-header__compact-text">{basisProjectNodes}</Text>');
    expect(headerSource).toContain('Базис-проект: <strong>{basisProjectNodes}</strong>');
    expect(headerSource).toContain("onClick={(event) => { event.preventDefault(); openWithOrigin(item.to as string); }}");
    expect(headerSource).toContain("canOpenBazisProjects && resolved.projectId ? `/bazis/projects/${resolved.projectId}` : null");
    expect(headerSource).toContain("style={{ color: '#DC2626', fontWeight: 600 }}");
    // имя без XML-проекта — присадка: из связей заказа, иначе поиск по имени в «Базис-проектах»
    expect(headerSource).toContain("filters: [{ field: 'doweling_order_name', operator: 'in', value: unresolvedBasisNames }],");
    expect(headerSource).toContain("?? getDowelingOrderShowPath(dowelingIdByName.get(name) ?? foundByName.get(name)),");
    const dowelingCard = readFileSync(fileURLToPath(new URL('../doweling_orders/show.tsx', import.meta.url)), 'utf8');
    const bazisCard = readFileSync(fileURLToPath(new URL('../bazis/BazisProjectViewPage.tsx', import.meta.url)), 'utf8');
    expect(dowelingCard).toContain('<BackToOriginButton');
    expect(bazisCard).toContain('<BackToOriginButton');
    expect(editHeaderSource).toContain('Базис-проект: <Text strong className="order-show-header__compact-text">{basisProjectSummary}</Text>');
    expect(headerSource).not.toContain('Присадка: <Text strong');
    expect(editHeaderSource).not.toContain('Присадка: <Text strong');
    expect(headerSource).not.toContain('basisProjects.length > 0 ? `Базис:');
    expect(editHeaderSource).not.toContain('basisProjects.length > 0 ? `Базис:');
  });

  it('keeps calculated HDF in the material summary line instead of separate metrics', () => {
    expect(headerSource).toContain('buildOrderHeaderMaterialSummaryItems(resolvedMaterialNames, hdfDetails)');
    expect(editHeaderSource).toContain('buildOrderHeaderMaterialSummaryItems(resolvedMaterialNames, hdfDetails || [])');
    expect(headerSource).toContain('materialSummaryItems.map((item) => item.label).join');
    expect(editHeaderSource).toContain('materialSummaryItems.map((item) => item.label).join');
    expect(headerSource).toContain('materialSummaryItems.map((item, index) =>');
    expect(editHeaderSource).toContain('materialSummaryItems.map((item, index) =>');
    expect(headerSource).not.toContain('const hdfSummary');
    expect(editHeaderSource).not.toContain('const hdfSummary');
    expect(headerSource).not.toContain('ХДФ: <Text strong>{formatNumber(hdfAreaM2');
    expect(editHeaderSource).not.toContain('ХДФ: <Text strong>{formatNumber(hdfAreaM2');
  });

  it('pins the stack below workspace tabs and keeps table headers below the sticky toolbar', () => {
    const stickyStackStart = showSource.indexOf('ref={orderShowSummaryTabsRef}');
    const toolbarRender = showSource.indexOf('{orderShowDetailsToolbar}', stickyStackStart);
    const infoPanelRender = showSource.indexOf('{activeInfoPanel &&', stickyStackStart);
    const detailsSection = showSource.indexOf('className="order-show-details-section"', stickyStackStart);

    expect(stickyStackStart).toBeGreaterThan(-1);
    expect(toolbarRender).toBeGreaterThan(stickyStackStart);
    expect(toolbarRender).toBeLessThan(infoPanelRender);
    expect(toolbarRender).toBeLessThan(detailsSection);
    expect(appCss).toMatch(/\.order-show-page--sticky-enabled \.order-show-summary-tabs-sticky[\s\S]*position:\s*sticky/);
    expect(appCss).toContain('top: var(--order-show-sticky-top)');
    expect(showSource).toContain('const orderShowDetailTableSticky = useMemo');
    expect(showSource).toContain('sticky={orderShowDetailTableSticky}');
    expect(showSource).toContain('offsetHeader: orderShowTableHeaderTop');
    expect(showSource).toContain('ORDER_SHOW_COMPACT_HEADER_STICKY_HEIGHT');
    expect(showSource).toContain('orderShowTabsShellHeight');
    expect(showSource).toContain('orderShowDetailsToolbarHeight');
    expect(showSource).toContain('orderShowStickyStackMeasured');
    expect(showSource).not.toContain('Math.ceil(workspaceTabsHeight + orderShowSummaryTabsHeight)');
    expect(showSource).not.toContain('orderShowDetailsToolbarNode.getBoundingClientRect().bottom');
    expect(showSource).not.toContain('updateOrderShowTableHeaderTop');
    expect(showSource).not.toContain('workspaceTabsHeight + orderShowSummaryTabsHeight + orderShowDetailsToolbarHeight');
    expect(appCss).toContain('--order-show-compact-header-height: 40px;');
    expect(appCss).toContain('min-height: var(--order-show-compact-header-height);');
    expect(appCss).not.toMatch(/\.order-show-page--sticky-enabled \.order-show-details-toolbar[\s\S]*position:\s*sticky/);
    expect(appCss).not.toMatch(/\.order-show-details-table \.ant-table-thead > tr > th[\s\S]*position:\s*sticky/);
    expect(appCss).not.toContain('order-show-page--table-header-ready');
    expect(appCss).not.toMatch(/\.order-show-page--sticky-enabled \.order-show-details-table \.ant-table-thead > tr > th[\s\S]*position:\s*sticky/);
  });

  it('keeps detail cell component identities stable across sticky state changes', () => {
    expect(showSource).toContain('const ORDER_SHOW_DETAIL_TABLE_COMPONENTS = {');
    expect(showSource).toContain('components={ORDER_SHOW_DETAIL_TABLE_COMPONENTS}');
    expect(showSource).not.toContain('components={{\n                header:');
    expect(showSource).toContain('shouldCellUpdate: (row: any, previousRow: any) => {');
  });

  it('does not reconcile the full detail table when only sticky summary state changes', () => {
    expect(showSource).toContain('function useStableOrderShowColumns');
    expect(showSource).toContain('const MemoizedOrderShowTable = memo(');
    expect(showSource).toContain('<MemoizedOrderShowTable');
    expect(showSource).toContain('renderVersion={orderShowDetailTableRenderVersion}');
    expect(showSource).toContain('columns={stableRenderedDetailColumns}');
    expect(showSource).toContain("order-show-summary-tabs-sticky--stuck");
    expect(showSource).not.toContain("order-show-page--summary-stuck");
    expect(appCss).toContain('.order-show-summary-tabs-sticky--stuck');
  });

  it('uses CSS row hover without Ant Table per-cell mouse handlers', () => {
    expect(showSource).toContain('const OrderShowDetailBodyCell = forwardRef<');
    expect(showSource).toContain('onMouseEnter: _onMouseEnter');
    expect(showSource).toContain('onMouseLeave: _onMouseLeave');
    expect(showSource).toContain('body: { cell: OrderShowDetailBodyCell, row: HdfBodyRow }');
  });

  it('keeps show details sortable with a fixed position column and horizontal edge button', () => {
    expect(showSource).toContain('const [orderShowActiveSorter, setOrderShowActiveSorter] = useState<OrderShowActiveSorter>(() => (');
    expect(showSource).toContain('readOrderShowSorterCheckpoint(restoredShowCheckpoint?.activeSorter)');
    expect(showSource).toContain("lockVisible: true, lockPosition: 'start'");
    expect(showSource).toContain("key: 'detail_number',");
    expect(showSource).toContain("fixed: 'left',");
    expect(showSource).toContain('sorter: true');
    expect(showSource).toContain('sortOrder: column.key === orderShowActiveSorter?.key ? orderShowActiveSorter.order : null');
    expect(showSource).toContain('setOrderShowActiveSorter({ key: String(next.columnKey), order: next.order });');
    expect(showSource).toContain('<TableTopScroll className="order-show-details-table-wrap" horizontalEdgeScrollButton horizontalBackScrollButton={isWorkbench}>');
    expect(editDetailTableSource).toContain('horizontalEdgeScrollButton');
  });
});
