import { expect, test, type Page } from '@playwright/test';
import { createWorkflowMockDb, setupWorkflowMockApi } from './helpers/mockWorkflowApi';

const first = { cutJobId: 810, resultNo: 2, cutNumber: '41', name: 'Тест фасады' };
const second = { cutJobId: 821, resultNo: 1, cutNumber: '12', name: 'Тест добор' };
const last = { cutJobId: 830, resultNo: 3, cutNumber: '33', name: 'Тест переделка' };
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
  await page.route(/\/api\/v1\/cut-jobs\/order-distribution\?orderId=15$/, async (route) => {
    state.reads += 1;
    await route.fulfill(state.fail ? { status: 503, json: {} } : { json: { placements } });
  });
  await page.goto('/orders/show/15', { waitUntil: 'domcontentloaded' });
  await Promise.race([
    pageError,
    expect(page.locator('.order-show-details-table tr[data-row-key="1"]')).toBeVisible({ timeout: 120_000 }),
  ]);
  return state;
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
    await expect(row(1).getByText(second.name, { exact: true })).toBeVisible();
    await expect(row(1).getByText(first.name, { exact: true })).toHaveCount(0);
    await expect(row(2).getByText(last.name, { exact: true })).toBeVisible();
    const color = (n: number, name: string) => row(n).getByText(name, { exact: true }).evaluate((e) => getComputedStyle(e).color);
    await expect.poll(async () => (await color(1, second.name)) !== (await color(2, last.name))).toBe(true);
    const red = await color(2, last.name);
    const normal = await color(1, second.name);
    const header = table.locator('thead th').filter({ has: page.getByRole('button', { name: /распределение по раскроям/i }) });
    await expect(header).toHaveCount(1);
    const [r, g, b] = red.match(/\d+/g)!.map(Number);
    expect(r).toBeGreaterThan(1.3 * Math.max(g, b));
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(header).not.toHaveAttribute('aria-sort', /ascending|descending/);
    await expect(row(1)).toContainText('3 из 4');
    await expect(row(1)).toContainText(/Без раскроя\s*1 шт/);
    const link = row(1).getByRole('link', { name: /Тест фасады/ });
    await expect(link).toHaveAttribute('href', '/cut?job=810&result=2');
    await expect(link).toContainText('2 шт.');
    await expect(row(1).getByRole('link', { name: /Тест добор/ })).toContainText('1 шт.');
    await expect(row(2)).toContainText(/сверх\s*1 шт/i);
    await expect(row(3)).toContainText(/сверх\s*2 шт/i);
    await expect(row(3)).toContainText('Убрано из корзины');
    await expect(row(4)).toContainText(/Без раскроя\s*4 шт/);
    await table.locator('tr[data-row-key="1"] .order-cut-breakdown').scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('order-expanded.png') });
    expect(await color(2, first.name)).toBe(normal);
    expect(await color(2, second.name)).toBe(normal);
    expect(await color(2, last.name)).toBe(red);
    expect(await color(3, second.name)).toBe(red);
    await expect.poll(() => state.writes).toEqual([{ orderCutExpanded: true }]);
    expect(state.reads).toBe(1);
    await page.goto('/orders/edit/15', { waitUntil: 'domcontentloaded' });
    const edit = page.locator('.order-details-table');
    const editToggle = edit.getByRole('button', { name: /распределение по раскроям/i });
    await expect(editToggle).toHaveAttribute('aria-expanded', 'true', { timeout: 60_000 });
    await expect(edit).toContainText('3 из 4', { timeout: 45_000 });
    await expect(edit).toContainText('Сверх 2 шт.');
    await expect.poll(() => edit.locator('.ant-table-body').evaluate((body) => body.scrollHeight - body.clientHeight))
      .toBeLessThanOrEqual(1);
    await edit.locator('.order-cut-breakdown').first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('order-edit-expanded.png') });
    const firstEditRow = edit.locator('tbody tr[data-row-key]').filter({ hasText: '3 из 4' }).first();
    const quantity = firstEditRow.locator('[data-order-detail-column-key="quantity"]');
    await quantity.dblclick();
    const input = edit.locator('[data-order-detail-column-key="quantity"] input').first();
    await input.fill('2');
    const editingRow = edit.locator('tr[data-row-key]').filter({ has: page.locator('[data-order-detail-column-key="quantity"] input') });
    await expect(editingRow).toContainText('3 из 2');
    await expect(editingRow).toContainText('Сверх 1 шт.');
    await expect(editingRow.getByText(second.name, { exact: true })).toHaveCSS('color', red);
    await input.fill('4');
    await expect(editingRow).toContainText('3 из 4');
    await expect(editingRow).not.toContainText('Сверх');
    await editToggle.click();
    await expect(edit.getByText(first.name, { exact: true })).toHaveCount(0);
    await expect.poll(() => state.writes).toEqual([{ orderCutExpanded: true }, { orderCutExpanded: false }]);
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
    await expect(row.getByRole('link', { name: /Тест добор/ })).toHaveAttribute('href', '/cut?job=821&result=1');
    state.fail = false;
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('erp:cut-job-ready', {
      detail: { cutJobId: 810, name: 'Тест фасады', detailIds: [1], orderIds: [15] },
    })));
    await expect(row).toContainText('3 из 4');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(table.getByText(last.name, { exact: true })).toHaveCSS('color', 'rgb(255, 144, 150)');
  });

  test('never reads the distribution without cut.view', async ({ page }) => {
    const state = await openOrder(page, false);
    await expect(page.getByRole('button', { name: /распределение по раскроям/i })).toHaveCount(0);
    expect(state.reads).toBe(0);
  });
});
