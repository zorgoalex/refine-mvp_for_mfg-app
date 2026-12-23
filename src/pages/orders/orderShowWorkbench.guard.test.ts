import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const show = readFileSync('src/pages/orders/show.tsx', 'utf8');
const layout = readFileSync('src/ui-evolution/shell/EvolutionWorkspaceLayout.tsx', 'utf8');

describe('order card under the NewLine variant', () => {
  it('keeps the CAD entry in Details and the embedded Cut tab for the same visible order', () => {
    expect(show).toContain("const cadDesktop = supportsCadEntry(variant) && tier === 'desktop'");
    expect(show).toMatch(/const cadVisible = cadDesktop && !deletedOrder && cadOrderId > 0 && cadOrderId === Number\(currentOrderId\)\s+&& can\('orders.view'\) && can\('cad.view'\)/);
    expect(show).toContain('const cadActions = cadVisible &&');
    expect(show).toContain('onClick={() => openCad()}>Фрезеровки CAD</Button>');
    expect(show).toContain("{activeInfoPanel !== 'cut' && cadActions}");
    expect(show).toContain("{activeInfoPanel === 'cut' && cadActions && <div style={{ marginBottom: 8 }}>{cadActions}</div>}");
    expect(show).toContain('render: supportsCadEntry(variant) ? (value, detail) => <CadPosition');
  });

  it('keeps the original five sections for every variant', () => {
    for (const key of ['groups', 'deadlines', 'finance', 'cut', 'additional']) {
      expect(show).toContain(`{ key: '${key}',`);
    }
  });

  it('adds the «Детали» tab only in NewLine and never drops a section', () => {
    expect(show).toContain("? [{ key: 'details', panel: null, label: 'Детали', color: 'inherit', count: details.length }, ...visibleOrderInfoTabs]");
    expect(show).toContain(': visibleOrderInfoTabs;');
  });

  it('keeps «Ход производства» collapsed by default, on a phone too', () => {
    expect(show).toContain('const [workbenchFlowOpen, setWorkbenchFlowOpen] = useState(false);');
    expect(show).toContain('aria-expanded={workbenchFlowOpen}');
  });

  it('keeps every page action reachable from the NewLine head', () => {
    for (const key of ['refresh', 'print', 'excel', 'pdf-production', 'excel-without-prices', 'json', 'move-project', 'delete-order']) {
      expect(show).toContain(`if (key === '${key}')`);
    }
    expect(show).toContain('Добавить платёж');
    expect(show).toContain('workbenchEditButton');
  });

  it('positions sticky elements below the app chrome, not under it', () => {
    expect(show).toContain("'--wb-order-sticky-top': `${workbenchChromeBottom}px`");
    expect(show).toContain('{ offsetHeader: workbenchChromeBottom + workbenchBarHeight }');
    expect(show).toContain("'--wb-order-bar-height': `${workbenchBarHeight}px`");
  });

  it('keeps every head action in the scrolled bar as an icon with a hint, and the materials of the order', () => {
    const bar = show.slice(show.indexOf('const workbenchBarActions ='), show.indexOf('// Classic desktop head: its «⋯» menu'));
    for (const label of ['Добавить платёж', 'Печать и экспорт', 'Изменить', 'Ещё действия']) {
      expect(bar).toContain(`<Tooltip title="${label}">`);
      expect(bar).toContain(`aria-label="${label}"`);
    }
    expect(bar).toContain('{orderSendAction}');
    expect(bar).toContain('ref={setClientScreenBarSlot}');
    expect(bar).toContain('items: workbenchPrintItems');
    expect(bar).toContain('items: workbenchMoreItems');
    expect(bar).not.toContain('</Button>');
    expect(show).toMatch(/compactActions=\{workbenchBarActions\}[\s\S]{0,120}detailMaterialNames=\{headerMaterialNames\}/);
  });

  it('lets the right column be folded and remembers it per browser', () => {
    expect(show).toContain("const WORKBENCH_SIDE_COLLAPSED_KEY = 'erp.orderShow.sideCollapsed';");
    expect(show).toContain('hidden={workbenchSideCollapsed}');
    expect(show).toContain("isWorkbench && workbenchSideCollapsed ? 'order-show-page--workbench-wide' : ''");
  });

  it('keeps every block of «Дополнительная информация» under its class hook', () => {
    for (const hook of ['order-additional__summary', 'order-additional__materials', 'order-additional__files', 'order-additional__labels', 'order-additional__meta']) {
      expect(show).toContain(`className="${hook}"`);
    }
  });

  it('keeps a thin rail to bring the folded column back', () => {
    expect(show).toContain('className="wb-order-side-rail"');
    expect(show).toContain('aria-controls="order-show-side"');
  });

  it('heads every group and hides the ХДФ column without ХДФ only in NewLine', () => {
    expect(show).toContain('includeLeadingSeparator: cutSelectionShown || isWorkbench');
    expect(show).toContain(".filter((column) => !isWorkbench || orderHasHdf || column.key !== 'hdf_parameter_override_mm')");
  });

  it('keeps the two original material tables for the other variants', () => {
    expect(show).toContain('{isWorkbench ? (\n                        <OrderMaterialsWorkbenchTable');
    expect(show).toContain("<div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Пленка</div>");
    expect(show).toContain("<div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Листовые материалы</div>");
  });

  it('loads the orders stylesheet of the variant with the shell', () => {
    expect(layout).toContain("import '../styles/workbench-orders.css';");
  });

  it('«Раскрой» split: no empty space under the task (the job list spans 80 rows; antd Space sets its row gap inline)', () => {
    const css = readFileSync('src/ui-evolution/styles/workbench-orders.css', 'utf8');
    const split = css.slice(css.indexOf(':root[data-ui-variant="workbench"] .cut-page-modern--wb-split {'));
    expect(split.slice(0, split.indexOf('}'))).toContain('row-gap: 0 !important;');
    expect(css).toContain('grid-row: span 80;');
  });
});
