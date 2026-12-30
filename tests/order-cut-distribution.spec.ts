import { expect, test, type Locator, type Page } from '@playwright/test';
import { createWorkflowMockDb, setupWorkflowMockApi } from './helpers/mockWorkflowApi';

const first = { cutJobId: 810, resultNo: 2, cutNumber: '41', name: 'Тест фасады.nc' };
const second = { cutJobId: 821, resultNo: 1, cutNumber: '12', name: 'Тест щит.tap' };
const last = { cutJobId: 830, resultNo: 3, cutNumber: '33', name: 'Тест переделка.gcode' };
const placements = [
  { ...first, orderDetailId: 1, quantity: 2 },
  { ...second, orderDetailId: 1, quantity: 1 },
  { ...first, orderDetailId: 2, quantity: 2 },
  { ...second, orderDetailId: 2, quantity: 2 },
  { ...last, orderDetailId: 2, quantity: 1 },
  { ...first, orderDetailId: 3, quantity: 3 },
  { ...second, orderDetailId: 3, quantity: 3 },
].map((row) => ({ ...row, inBasket: row.orderDetailId !== 3 || row.cutJobId !== first.cutJobId }));

function mockPreferences() {
  return {
    expanded: false, writes: [] as unknown[], reads: 0, fail: false, theme: 'light' as 'light' | 'dark',
    placements,
    columns: {} as Record<string, { order: string[]; hidden: string[] }>,
    failLayout: false,
    pauseLayout: null as Promise<void> | null,
    pauseRead: null as Promise<void> | null,
  };
}

async function openOrder(page: Page, allowed = true, state = mockPreferences()) {
  const pageError = new Promise<never>((_, reject) => page.once('pageerror', reject));
  const db = createWorkflowMockDb();
  db.orders.push({
    order_id: 15, order_name: 'Тест распределения', client_id: 1, order_date: '2026-12-01',
    order_status_id: 1, payment_status_id: 1, production_status_id: 1,
    total_amount: 0, final_amount: 0, paid_amount: 0, parts_count: 16, total_area: 3.84, version: 1, delete_flag: false,
  });
  for (const id of [1, 2, 3, 4]) {
    db.order_details.push({
      detail_id: id, order_id: 15, detail_number: id, detail_name: `Тест позиция ${id}`,
      height: 600, width: 400, quantity: 4, area: 0.96, sheet_material_type_id: 1,
      material_id: null, film_id: 1, production_status_id: 1, version: 1, delete_flag: false,
    });
  }
  await setupWorkflowMockApi(page, db, {
    uiVariant: 'workbench', themeMode: state.theme, runtimeConfig: { backendCut: true, backendOrdersRead: false },
    authUser: {
      id: '1', user_id: 1, username: 'Тест', role: 'manager', role_id: 2,
      permissions: ['orders.view', 'orders.update', 'clients.view', ...(allowed ? ['cut.view'] : [])],
    },
  });
  await page.route(/\/api\/v1\/me\/preferences$/, async (route) => {
    let pause = route.request().method() === 'GET' ? state.pauseRead : null;
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON();
      if (body.orderDetailColumns) {
        if (state.failLayout) return route.fulfill({ status: 503, json: {} });
        state.columns = body.orderDetailColumns;
        pause = state.pauseLayout;
      }
      if ('orderCutExpanded' in body) {
        state.writes.push(body);
        state.expanded = body.orderCutExpanded;
      }
    }
    const preferences = {
      themeMode: state.theme, uiSize: 'default', uiVariant: 'workbench', tabletMode: false,
      orderCutExpanded: state.expanded, orderDetailColumns: state.columns,
    };
    if (pause) await pause;
    await route.fulfill({ json: { preferences } });
  });
  await page.route(/\/api\/v1\/cut-jobs\/detail-last-ready\?/, (route) => route.fulfill({
    json: { details: [second, last, second, null].map((cutJob, index) => ({ orderDetailId: index + 1, cutJob, bathCutJob: null })) },
  }));
  await page.route('**/api/v1/cut-jobs/order-issues?*', (route) => route.fulfill({ json: { jobs: [] } }));
  await page.route(/\/api\/v1\/cut-jobs\/order-distribution\?orderId=15$/, async (route) => {
    state.reads += 1;
    await route.fulfill(state.fail ? { status: 503, json: {} } : { json: { placements: state.placements } });
  });
  await page.goto('/orders/show/15', { waitUntil: 'domcontentloaded' });
  await Promise.race([
    pageError,
    expect(page.locator('.order-show-details-table tr[data-row-key="1"]')).toBeVisible({ timeout: 120_000 }),
  ]);
  return state;
}

async function expectDistribution(cell: Locator, numbers: string[], quantities: string[]) {
  const table = cell.locator('.order-cut-matrix');
  await expect(table.getByRole('row')).toHaveCount(2);
  const headers = table.getByRole('columnheader');
  const amounts = table.getByRole('cell');
  await expect(headers).toHaveText(numbers);
  await expect(amounts).toHaveText(quantities);
  await expect(table.getByRole('link')).toHaveCount(numbers.length);
  const centers = (cells: Locator) => cells.evaluateAll((items) => items.map((item) => {
    const rect = item.getBoundingClientRect();
    return Math.round(rect.left + rect.width / 2);
  }));
  expect(await centers(amounts)).toEqual(await centers(headers));
}

test.describe('Распределение деталей по раскроям', () => {
  test.setTimeout(240_000);
  test.use({ viewport: { width: 1600, height: 900 } });

  test('shows counts, marks only excess per position and remembers the column in view and edit', async ({ page }) => {
    const state = await openOrder(page);
    const table = page.locator('.order-show-details-table');
    const row = (n: number) => table.locator(`tr[data-row-key="${n}"]`);
    const toggle = table.getByRole('button', { name: /распределение по раскроям/i });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const link = (n: number, job: typeof first) => row(n).locator(`a[href="/cut?job=${job.cutJobId}&result=${job.resultNo}"]`);
    await expect(link(1, second)).toHaveText('12');
    await expect(link(1, first)).toHaveCount(0);
    await expect(link(2, last)).toHaveText('33');
    const expectNoFiles = async (container: Locator) => {
      for (const job of [first, second, last]) {
        await expect(container).not.toContainText(job.name);
        await expect(container.locator(`[title*="${job.name}"], [aria-label*="${job.name}"]`)).toHaveCount(0);
      }
    };
    await expectNoFiles(table);
    const color = (n: number, job: typeof first) => link(n, job).locator('span').evaluate((e) => getComputedStyle(e).color);
    await expect.poll(async () => (await color(1, second)) !== (await color(2, last))).toBe(true);
    const red = await color(2, last);
    const normal = await color(1, second);
    const header = table.locator('thead th').filter({ has: page.getByRole('button', { name: /распределение по раскроям/i }) });
    await expect(header).toHaveCount(1);
    const [r, g, b] = red.match(/\d+/g)!.map(Number);
    expect(r).toBeGreaterThan(1.3 * Math.max(g, b));
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(header).not.toHaveAttribute('aria-sort', /ascending|descending/);
    await expectDistribution(row(1), ['41', '12'], ['2', '1']);
    await expectDistribution(row(2), ['41', '12', '33'], ['2', '2', '1']);
    await expectDistribution(row(3), ['41', '12'], ['3', '3']);
    await expectNoFiles(table);
    await expect(row(1).locator('.order-cut-matrix')).toHaveAttribute('title', '3 из 4 · Без раскроя 1 шт.');
    await expect(link(1, first)).toHaveText('41');
    await expect(link(1, second)).toHaveText('12');
    await expect(link(2, last)).toHaveAttribute('title', /Сверх 1 шт/);
    await expect(link(3, second)).toHaveAttribute('title', /Сверх 2 шт/);
    await expect(link(3, first)).toHaveAttribute('title', /Убрано из корзины/);
    await expect(row(4).locator('.order-cut-note')).toHaveAttribute('title', /Без раскроя 4 шт/);
    await row(1).locator('.order-cut-matrix').scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('order-expanded.png') });
    const top = (await header.boundingBox())!;
    const bottom = (await row(4).boundingBox())!;
    await page.screenshot({
      path: test.info().outputPath('order-cut-column.png'),
      clip: { ...top, height: bottom.y + bottom.height - top.y },
    });
    expect(await color(2, first)).toBe(normal);
    expect(await color(2, second)).toBe(normal);
    expect(await color(2, last)).toBe(red);
    expect(await color(3, second)).toBe(red);
    await expect.poll(() => state.writes).toEqual([{ orderCutExpanded: true }]);
    expect(state.reads).toBe(1);
    // The order of the filenames is deliberately the opposite of the job numbers.
    await header.getByText('Раскрой', { exact: true }).click({ position: { x: 4, y: 8 } });
    await expect(header).toHaveAttribute('aria-sort', 'ascending');
    await expect(table.locator('tr[data-row-key] .order-cut-matrix th:last-child a')).toHaveText(['12', '12', '33']);
    await page.goto('/orders/edit/15', { waitUntil: 'domcontentloaded' });
    const edit = page.locator('.order-details-table');
    const editToggle = edit.getByRole('button', { name: /распределение по раскроям/i });
    await expect(editToggle).toHaveAttribute('aria-expanded', 'true', { timeout: 60_000 });
    const firstEditRow = edit.locator('tr[data-row-key]').filter({ has: page.locator('.order-cut-matrix[title^="3 из 4"]') });
    await expectDistribution(firstEditRow, ['41', '12'], ['2', '1']);
    await expect(edit.locator('.order-cut-matrix a[title*="Сверх 2 шт."]')).toHaveText('12');
    await expectNoFiles(edit);
    await expect.poll(() => edit.locator('.ant-table-body').evaluate((body) => body.scrollHeight - body.clientHeight))
      .toBeLessThanOrEqual(1);
    await firstEditRow.locator('.order-cut-matrix').scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('order-edit-expanded.png') });
    const quantity = firstEditRow.locator('[data-order-detail-column-key="quantity"]');
    await quantity.dblclick();
    const input = edit.locator('[data-order-detail-column-key="quantity"] input').first();
    await input.fill('2');
    const editingRow = edit.locator('tr[data-row-key]').filter({ has: page.locator('[data-order-detail-column-key="quantity"] input') });
    const matrix = editingRow.locator('.order-cut-matrix');
    await expect(matrix).toHaveAttribute('title', '3 из 2');
    await expect(matrix.locator('a[title*="Сверх 1 шт."]')).toHaveText('12');
    await expect(matrix.getByText('12', { exact: true })).toHaveCSS('color', red);
    await input.fill('4');
    await expect(matrix).toHaveAttribute('title', /3 из 4/);
    await expect(matrix.locator('.order-cut-excess')).toHaveCount(0);
    await editToggle.click();
    await expect(edit.locator('.order-cut-matrix')).toHaveCount(0);
    await expect(edit.locator('a.order-cut-number')).toHaveText(['12', '33', '12']);
    await expectNoFiles(edit);
    await expect.poll(() => state.writes).toEqual([{ orderCutExpanded: true }, { orderCutExpanded: false }]);
  });

  test('keeps long numbers paired with quantities and scrolls inside one cell', async ({ page }) => {
    const many = [1, 2, 1, 12, 3, 10].map((quantity, i) => ({
      ...placements[0], cutJobId: 900 + i, cutNumber: `Р-01234${i}`, quantity,
    }));
    await openOrder(page, true, { ...mockPreferences(), expanded: true, placements: many });
    const row = page.locator('.order-show-details-table tr[data-row-key="1"]');
    await expectDistribution(row, many.map((job) => job.cutNumber), many.map((job) => String(job.quantity)));
    const scroll = row.locator('.order-cut-scroll');
    const dimensions = await scroll.evaluate((el) => ({
      viewport: el.clientWidth, content: el.scrollWidth, column: el.closest('td')!.clientWidth,
    }));
    expect(dimensions.content).toBeGreaterThan(dimensions.viewport);
    expect(dimensions.viewport).toBeLessThanOrEqual(dimensions.column);
    const lastLink = scroll.getByRole('link').last();
    await lastLink.focus();
    await expect(lastLink).toBeInViewport();
    await expect(lastLink).toHaveAttribute('href', '/cut?job=905&result=2');
    await expect(scroll.locator('.order-cut-excess')).toHaveText(many.slice(3).map((job) => job.cutNumber));
  });

  test('shares the saved mode across tabs during a concurrent layout save', async ({ page, context }) => {
    const state = await openOrder(page);
    const other = await context.newPage();
    await openOrder(other, true, state);
    const toggle = (p: Page) => p.getByRole('button', { name: /распределение по раскроям/i });
    await expect(toggle(other)).toHaveAttribute('aria-expanded', 'false');
    let release!: () => void;
    state.pauseLayout = new Promise((resolve) => { release = resolve; });
    const dialog = other.getByRole('dialog', { name: 'Настройка колонок деталей' });
    try {
      await other.getByRole('button', { name: 'Настроить колонки деталей' }).click();
      await dialog.getByRole('checkbox', { name: 'Раскрой', exact: true }).uncheck();
      await expect.poll(() => state.columns.orderShow?.hidden).toContain('cut_job');
      await expect(toggle(other)).toHaveCount(0);
      await toggle(page).click();
      await expect.poll(() => state.expanded).toBe(true);
    } finally {
      state.pauseLayout = null;
      release();
    }
    await expect(dialog.getByText('Сохраняется автоматически')).toBeVisible();
    await dialog.getByRole('checkbox', { name: 'Раскрой', exact: true }).check();
    await dialog.getByRole('button', { name: 'Закрыть' }).click();
    await expect(toggle(other)).toHaveAttribute('aria-expanded', 'true');
    await toggle(other).click();
    await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  });

  test('waits for the saved layout and keeps both changes while two saves overlap', async ({ page }) => {
    const state = await openOrder(page);
    const edit = { order: ['height', 'quantity'], hidden: ['width'] };
    state.columns = { orderShow: { order: ['quantity', 'height', 'width'], hidden: ['width'] }, orderEdit: edit };
    const dialog = page.getByRole('dialog', { name: 'Настройка колонок деталей' });
    const gear = page.getByRole('button', { name: 'Настроить колонки деталей' });
    let release!: () => void;
    state.pauseRead = new Promise((ok) => { release = ok; });
    try {
      await Promise.all([page.waitForRequest((r) => r.url().endsWith('/me/preferences') && r.method() === 'GET'), gear.click()]);
      await expect(dialog).toHaveCount(0);
    } finally {
      state.pauseRead = null;
      release();
    }
    const checkbox = (name: string) => dialog.getByRole('checkbox', { name, exact: true });
    await expect(checkbox('Ширина')).not.toBeChecked();
    const header = page.locator('.order-show-details-table thead');
    // The dialog loaded a newer layout than the initial screen. A failed first write
    // must keep that layout for the table and for any retry without closing the dialog.
    state.failLayout = true;
    await checkbox('Раскрой').click();
    await expect(dialog.getByText('Ошибка сохранения')).toBeVisible();
    await expect(checkbox('Раскрой')).toBeChecked();
    await expect(checkbox('Ширина')).not.toBeChecked();
    await expect(header).not.toContainText('Ширина');
    state.failLayout = false;
    let firstSave!: () => void;
    let lastSave!: () => void;
    state.pauseLayout = new Promise((ok) => { firstSave = ok; });
    try {
      await checkbox('Раскрой').uncheck();
      await expect.poll(() => state.columns.orderShow.hidden).toContain('cut_job');
      state.pauseLayout = new Promise((ok) => { lastSave = ok; });
      await checkbox('Высота').uncheck();
      await expect(header).not.toContainText('Высота');
      firstSave();
      await expect.poll(() => state.columns.orderShow.hidden).toContain('height');
      await expect(dialog.getByText('Сохранение...', { exact: true })).toBeVisible();
      await expect(header).not.toContainText('Высота');
    } finally {
      state.pauseLayout = null;
      firstSave();
      lastSave?.();
    }
    await expect(dialog.getByText('Сохраняется автоматически')).toBeVisible();
    expect(state.columns.orderShow.hidden).toEqual(expect.arrayContaining(['width', 'cut_job', 'height']));
    expect(state.columns.orderShow.order.slice(0, 3)).toEqual(['detail_number', 'quantity', 'height']);
    expect(state.columns.orderEdit).toEqual(edit);

    // Close during the read preceding a PATCH. Reopening must not use that stale layout.
    state.pauseRead = new Promise((ok) => { release = ok; });
    try {
      await Promise.all([
        page.waitForRequest((r) => r.url().endsWith('/me/preferences') && r.method() === 'GET'),
        checkbox('Кол-во').uncheck(),
      ]);
      await dialog.getByRole('button', { name: 'Закрыть' }).click();
      await expect(dialog).toHaveCount(0);
      await gear.click();
      await expect(gear).toHaveClass(/ant-btn-loading/);
    } finally {
      state.pauseRead = null;
      release();
    }
    await expect(dialog).toBeVisible();
    await expect(checkbox('Кол-во')).not.toBeChecked();
    await checkbox('Раскрой').check();
    await expect.poll(() => state.columns.orderShow.hidden).not.toContain('cut_job');
    expect(state.columns.orderShow.hidden).toEqual(expect.arrayContaining(['width', 'height', 'quantity']));
    await expect(dialog.getByText('Сохраняется автоматически')).toBeVisible();

    // A rejected change restores the last confirmed layout, including the draft after reopening.
    state.failLayout = true;
    await checkbox('Раскрой').click();
    await expect(dialog.getByText('Ошибка сохранения')).toBeVisible();
    await expect(checkbox('Раскрой')).toBeChecked();
    await expect(header.getByRole('button', { name: /распределение по раскроям/i })).toBeVisible();
    await dialog.getByRole('button', { name: 'Закрыть' }).click();
    await expect(dialog).toHaveCount(0);
    await gear.click();
    await expect(checkbox('Раскрой')).toBeChecked();
    await expect(checkbox('Кол-во')).not.toBeChecked();
  });

  test('keeps the last link on a failed read and recovers when cutting completes', async ({ page }) => {
    const state = await openOrder(page, true, { ...mockPreferences(), fail: true, theme: 'dark' });
    const table = page.locator('.order-show-details-table');
    const row = table.locator('tr[data-row-key="1"]');
    await table.getByRole('button', { name: /распределение по раскроям/i }).click();
    await expect(row).toContainText('Нет данных');
    await expect(row).not.toContainText('Без раскроя');
    await expect(row.getByRole('link', { name: '12', exact: true })).toHaveAttribute('href', '/cut?job=821&result=1');
    state.fail = false;
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('erp:cut-job-ready', {
      detail: { cutJobId: 810, name: 'Тест фасады.nc', detailIds: [1], orderIds: [15] },
    })));
    await expectDistribution(row, ['41', '12'], ['2', '1']);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(table.locator('a[href="/cut?job=830&result=3"] .order-cut-excess')).toHaveCSS('color', 'rgb(255, 144, 150)');
  });

  test('never reads the distribution without cut.view', async ({ page }) => {
    const state = await openOrder(page, false);
    await expect(page.getByRole('button', { name: /распределение по раскроям/i })).toHaveCount(0);
    expect(state.reads).toBe(0);
  });
});
