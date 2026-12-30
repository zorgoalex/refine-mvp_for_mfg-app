import { expect, test, type Page } from '@playwright/test';
import { createWorkflowMockDb, setupWorkflowMockApi } from './helpers/mockWorkflowApi';

async function setup(page: Page, variant: 'legacy' | 'workbench' = 'workbench', distribution = false, grouped = false) {
  const db = createWorkflowMockDb();
  db.milling_types[0].hdf_enabled = false;
  db.milling_types.push({ ...db.milling_types[0], milling_type_id: 2, milling_type_name: 'Тест рамка', hdf_enabled: true });
  db.milling_types.push({ ...db.milling_types[0], milling_type_id: 3, milling_type_name: 'Тест архив', is_active: false, hdf_enabled: true });
  await setupWorkflowMockApi(page, db, {
    uiVariant: variant, preserveStorage: true,
    runtimeConfig: { backendOrdersRead: true, backendCut: true, bazisCut: true, orderRealtime: false },
    authUser: {
      id: '1', user_id: 1, username: 'Тест', role: 'manager', role_id: 2,
      permissions: ['references.view', 'orders.view', 'orders.update', 'clients.view', 'cut.view'],
    },
  });
  await page.route(/\/api\/v1\/orders\/(15|16|17|18|19|20)$/, async (route) => {
    const orderId = Number(route.request().url().split('/').pop());
    const ids = Array.from({ length: orderId === 20 ? 10 : orderId === 18 ? 12 : 4 }, (_, i) => i + 1);
    const details = ids.map((id) => ({
      id, orderId, detailNumber: id, detailName: `Тест позиция ${id}`, height: distribution && orderId === 19 && id === 4 ? 550 : 600, width: 400, quantity: 2,
      area: distribution && orderId === 19 && id === 4 ? 0.44 : 0.48, sheetMaterialTypeId: 1, materialName: 'МДФ', millingTypeId: orderId === 16 || (id === 3 && orderId !== 20) ? 1 : orderId === 19 && id === 4 ? 3 : 2,
      ...(grouped ? {
        note: id === 2 ? 'Б' : 'А', edgeTypeId: 1, millingCostPerSqm: 1000, detailCost: id === 4 ? 440 : 480,
      } : {}),
      hdfParameterOverrideMm: id === 3 ? 55 : null, productionStatusId: 1, version: 1,
      cutJob: { cutJobId: 11, cutNumber: '71', resultNo: 1, name: 'Тест основное задание' },
    }));
    const hdfDetails = orderId === 16 ? [] : (orderId === 20 ? ids : [1, 2]).map((id) => ({
      id: 100 + id, sourceOrderDetailId: id, sourceOrderDetailIdSnapshot: id, sourceDetailNumber: id,
      millingTypeId: 2, hdfHeightMm: 479, hdfWidthMm: 279, quantity: 2, areaM2: 0.27,
      hdfSheetMaterialName: 'ХДФ 3 мм', status: 'ok', version: 1,
      cutJob: id === 1 ? { cutJobId: 567, cutNumber: '31', name: 'Тест ЧПУ', resultNo: 4 } : null,
      bazisCutSets: id === 1 && distribution ? [
        { bazisCutSetId: 989, name: 'Тест лист', quantity: 2, cutEnabled: true, createdAtMs: 20 },
        { bazisCutSetId: 990, name: 'Тест добор', quantity: 1, cutEnabled: true, createdAtMs: 40 },
      ] : id === 2 ? (distribution
        ? [{ bazisCutSetId: 989, name: 'Тест лист', quantity: 2, cutEnabled: false, createdAtMs: 20 }]
        : [{ bazisCutSetId: 988, name: 'Тест набор' }]) : [],
    }));
    await route.fulfill({ json: { order: {
      header: {
        orderId, orderName: `Тест ХДФ ${orderId}`, clientId: 1, orderDate: '2026-12-01',
        orderStatusId: 1, paymentStatusId: 1, productionStatusId: 1, version: 1,
      },
      details, hdfDetails, payments: [], workshops: [], requirements: [], dowelingLinks: [], version: 1,
      totals: { partsCount: 8, totalArea: 1.92, totalAmount: 0, finalAmount: 0, paidAmount: 0, debtAmount: 0 },
    } } });
  });
  await page.route('**/api/v1/cut-jobs/order-issues?*', (r) => r.fulfill({ json: { jobs: [] } }));
  await page.route('**/api/v1/cut-jobs/order-distribution?*', (r) => r.fulfill({ json: {
    placements: [{ orderDetailId: 1, cutJobId: 11, cutNumber: '71', resultNo: 1, name: 'Тест основное задание', quantity: 2, inBasket: true }],
    hdfPlacements: distribution ? [
      { orderHdfDetailId: 101, cutJobId: 562, createdAtMs: 10, cutNumber: '25', name: 'Тест карта', resultNo: 3, quantity: 1, inBasket: true },
      { orderHdfDetailId: 101, cutJobId: 567, createdAtMs: 30, cutNumber: '31', name: 'Тест ЧПУ', resultNo: 4, quantity: 1, inBasket: true },
      { orderHdfDetailId: 102, cutJobId: 572, createdAtMs: 10, cutNumber: '36', name: 'Тест остаток', resultNo: 2, quantity: 1, inBasket: false },
    ] : undefined,
  } }));
}

test.describe('ХДФ в деталях заказа', () => {
  const hdfInk = 'rgb(196, 85, 0)';
  const fadedSummary = 'rgba(128, 128, 128, 0.2)';
  const hdfStripe = `${hdfInk} 3px 0px 0px 0px inset`;
  test.setTimeout(300_000);
  test.use({ viewport: { width: 1700, height: 920 } });

  test('shows only linked rows, their own cuts and the saved subset in view and edit', async ({ page }) => {
    await setup(page);
    const table = page.locator('.order-show-details-table');
    const child = table.locator('tr.order-hdf-child');
    const all = table.getByRole('button', { name: /все строки ХДФ/ });
    const row = (n: number) => table.locator(`tr[data-row-key="${n}"]`);
    const first = row(1).getByRole('button', { name: /ХДФ позиции/ });
    await page.goto('/orders/show/15', { waitUntil: 'domcontentloaded' });
    await expect(first).toHaveAttribute('aria-expanded', 'false', { timeout: 150000 });
    await expect(child).toHaveCount(0);
    await expect(row(3).locator('.order-hdf-toggle')).toHaveCount(0);
    await expect(row(4).locator('.order-hdf-toggle')).toContainText('Нет расчёта');
    await expect(row(1)).toContainText('Тест рамка');
    const total = await table.locator('tfoot').first().innerText();
    const size = first.locator('.order-detail-hdf-cell__size');
    const originalColor = await size.evaluate((node) => getComputedStyle(node).color);
    await first.click();
    await expect(child).toHaveCount(1);
    await expect(size).toHaveCSS('color', fadedSummary);
    await expect(first.getByText('2 шт.')).toHaveCSS('color', fadedSummary);
    await expect(row(2).locator('.order-detail-hdf-cell__size')).toHaveCSS('color', originalColor);
    await expect(child.locator('[data-hdf-column="height"]')).toHaveCSS('color', hdfInk);
    await expect(child.locator('[data-hdf-column="detail_number"]')).toHaveCSS('box-shadow', hdfStripe);
    await expect(child.locator('a')).toHaveCSS('color', hdfInk);
    await expect(child).toContainText('ХДФ 3 мм');
    await expect(child.locator('[data-hdf-column="height"]')).toHaveText('479');
    await expect(child.locator('[data-hdf-column="width"]')).toHaveText('279');
    await expect(child.locator('[data-hdf-column="quantity"]')).toHaveText('2');
    await expect(child.locator('[data-hdf-column="milling_type"]')).toHaveText('—');
    await expect(child.locator('a')).toHaveAttribute('href', '/cut?job=567&result=4');
    await expect(child).not.toContainText('основное задание');
    await expect(child.locator('a')).toHaveText('31');
    await expect(child).not.toContainText('Тест ЧПУ');
    await page.mouse.move(50, 90);
    await table.screenshot({ path: test.info().outputPath('hdf-fade-light.png') });
    const theme = page.getByRole('switch', { name: 'Переключить тему' });
    await theme.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(size).toHaveCSS('color', fadedSummary);
    await expect(first.getByText('2 шт.')).toHaveCSS('color', fadedSummary);
    await expect(row(2).locator('.order-detail-hdf-cell__size')).not.toHaveCSS('color', fadedSummary);
    await expect(child.locator('[data-hdf-column="height"]')).toHaveCSS('color', 'rgb(255, 163, 72)');
    await table.screenshot({ path: test.info().outputPath('hdf-fade-dark.png') });
    await theme.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await all.press('Enter');
    await expect(child).toHaveCount(3);
    await expect(all.locator('xpath=ancestor::th')).not.toHaveAttribute('aria-sort', /ascending|descending/);
    await expect(child.nth(1).getByRole('link', { name: 'Тест набор' })).toHaveAttribute('href', '/bazis-cut/988');
    expect(await table.locator('tfoot').first().innerText()).toBe(total);
    await page.screenshot({ path: test.info().outputPath('hdf-view.png') });
    await all.click();
    await expect(child).toHaveCount(0);
    await expect(size).toHaveCSS('color', originalColor);
    await first.click();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(first).toHaveAttribute('aria-expanded', 'true', { timeout: 30000 });
    await expect(child).toHaveCount(1);
    await page.getByRole('button', { name: /Группировать/ }).click();
    await page.getByRole('menuitem', { name: 'по фрезеровке' }).click();
    await expect(table.locator('.wb-group-head')).toHaveCount(2);
    await expect(table.locator('tr[data-row-key="1"] + tr.order-hdf-child')).toHaveCount(1);
    await expect(child.locator('input')).toHaveCount(0);
    expect(await child.locator('td').count()).toBe(await row(1).locator('td').count());
    await page.goto('/orders/show/17', { waitUntil: 'domcontentloaded' });
    await expect(first).toHaveAttribute('aria-expanded', 'false', { timeout: 30000 });
    await page.goto('/orders/edit/15', { waitUntil: 'domcontentloaded' });
    const edit = page.locator('.order-details-table');
    await expect(edit.locator('tr.order-hdf-child')).toHaveCount(1, { timeout: 45000 });
    await expect(edit.locator('tr.order-hdf-child input, tr.order-hdf-child button')).toHaveCount(0);
    await edit.getByRole('button', { name: /все строки ХДФ/ }).click();
    await expect(edit.locator('tr.order-hdf-child')).toHaveCount(3);
    await expect(edit.locator('[data-hdf-column="detail_number"]').first()).toHaveCSS('box-shadow', hdfStripe);
    await expect(edit.locator('.order-detail-hdf-cell__size').first()).toHaveCSS('color', fadedSummary);
    await expect(edit.locator('.order-detail-hdf-cell--status').first()).toHaveCSS('color', fadedSummary);
    await expect.poll(() => edit.locator('.ant-table-body').evaluate((body) => body.scrollHeight - body.clientHeight))
      .toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath('hdf-edit.png') });
    await edit.getByRole('button', { name: /все строки ХДФ/ }).click();
    await expect(edit.locator('tr.order-hdf-child')).toHaveCount(0);
    await expect(edit.locator('.order-detail-hdf-cell__size').first()).toHaveCSS('color', originalColor);
    const ordinary = edit.locator('td[data-order-detail-column-key="milling_type_id"]').filter({ hasText: 'Модерн' }).last();
    const noHdf = ordinary.locator('..').locator('td[data-order-detail-column-key="hdf_parameter_override_mm"]');
    await noHdf.dblclick();
    await noHdf.press('F2');
    await noHdf.press('6');
    await noHdf.evaluate((cell) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', '67');
      cell.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData }));
    });
    await expect(noHdf.locator('input')).toHaveCount(0);
    await expect(noHdf).toHaveText('—');
    await ordinary.dblclick({ timeout: 10000 });
    const search = edit.locator('td[data-order-detail-column-key="milling_type_id"] input');
    let remoteSearch = false;
    page.on('request', (req) => {
      const body = req.postData() ?? '';
      if (body.includes('milling_types') && body.includes('Модерн')) remoteSearch = true;
    });
    await search.fill('Модерн', { timeout: 10000 });
    await expect(page.locator('.ant-select-item-option-content').filter({ hasText: /^Модерн$/ }).first()).toBeVisible();
    await expect(page.locator('.ant-select-item-option-content').filter({ hasText: /^Тест рамка$/ })).toHaveCount(0);
    await expect(edit.getByRole('button', { name: /ХДФ позиции №4$/ })).toBeVisible();
    expect(remoteSearch).toBe(false);
    await search.press('Escape');
    await search.press('Tab');
    const edge = edit.locator('td[data-order-detail-column-key="edge_type_id"] input');
    await expect(edge).toBeVisible();
    await edge.press('Escape');
    const third = edit.locator('tr[data-row-key]').filter({ hasText: 'Тест позиция 3' });
    const normal = third.locator('td[data-order-detail-column-key="milling_type_id"]');
    await normal.dblclick();
    await normal.locator('input').fill('Тест рамка');
    await page.locator('.ant-select-item-option-content').filter({ hasText: /^Тест рамка$/ }).first().click();
    await expect(third.locator('td[data-order-detail-column-key="hdf_parameter_override_mm"]')).toContainText('55 мм');
  });

  test('uses the saved column order and includes inactive millings missing from the picker', async ({ page }) => {
    await setup(page, 'workbench', true);
    await page.setViewportSize({ width: 1860, height: 940 });
    await page.route('**/api/v1/me/preferences', (r) => r.fulfill({ json: { preferences: {
      themeMode: 'light', tabletMode: false, uiVariant: 'workbench', orderDetailColumns: { orderShow: {
        order: ['detail_number', 'height', 'width', 'quantity', 'area', 'milling_type', 'material', 'cut_job', 'bazis_cut_sets', 'detail_cost'],
        hidden: ['hdf_parameter_override_mm', 'edge_type', 'production_status_id', 'basis_project', 'film', 'note', 'doweling'],
      } },
    } } }));
    await page.goto('/orders/show/19', { waitUntil: 'domcontentloaded' });
    const table = page.locator('.order-show-details-table');
    const child = table.locator('tr.order-hdf-child');
    await table.getByRole('button', { name: /ХДФ позиции №4/ }).waitFor({ timeout: 90000 });
    await expect(table.locator('thead th').filter({ hasText: 'Обкат' })).toHaveCount(0);
    const toggle = table.getByRole('button', { name: /ХДФ позиции №1/ });
    await expect(table.locator('a[href="/cut?job=562&result=3"]')).toHaveCount(0);
    await expect(table.getByText('Тест лист')).toHaveCount(0);
    await toggle.click();
    await table.getByRole('button', { name: /ХДФ позиции №2/ }).click();
    await expect(child).toHaveCount(2);
    const jobs = child.first().locator('[data-hdf-column="cut_job"]');
    const sets = child.first().locator('[data-hdf-column="bazis_cut_sets"]');
    await expect(jobs.getByRole('table')).toHaveAttribute('title', 'ЧПУ · 2 шт.');
    await expect(jobs.getByRole('columnheader')).toHaveText(['25', '31']);
    await expect(jobs.getByRole('cell')).toHaveText(['1', '1']);
    await expect(jobs).not.toContainText(/Тест ЧПУ|Тест карта/);
    await expect(child.first().locator('.order-hdf-balance')).toContainText('5 из 2');
    await expect(child.first().locator('.order-hdf-balance')).toContainText('Сверх 3 шт.');
    await expect(toggle.locator('.order-hdf-mark')).toHaveAttribute('title', /переделке, браке или возврате/);
    await expect(jobs.getByText('31', { exact: true })).toHaveCSS('color', 'rgb(188, 36, 43)');
    await expect(sets.getByText('Тест лист')).toHaveCSS('color', 'rgb(188, 36, 43)');
    await expect(sets.getByText('Сверх 1 шт.')).toHaveCount(2);
    await expect(child.nth(1).locator('.order-hdf-balance')).toContainText('Не хватает 1 шт.');
    await expect(table.locator('.order-hdf-counter')).toContainText('0 из 3');
    await expect(table.locator('.order-hdf-counter')).toContainText('+3');
    await expect(jobs.getByRole('link', { name: /25.*1 шт/ })).toHaveAttribute('href', '/cut?job=562&result=3');
    await expect(jobs.getByRole('link', { name: /31.*1 шт/ })).toHaveAttribute('href', '/cut?job=567&result=4');
    await expect(jobs.getByText('25', { exact: true })).toHaveCSS('color', hdfInk);
    await expect(sets.getByRole('link', { name: /Тест лист.*2 шт/ })).toHaveAttribute('href', '/bazis-cut/989');
    await expect(sets.getByRole('link', { name: /Тест добор.*1 шт/ })).toHaveAttribute('href', '/bazis-cut/990');
    await expect(child.nth(1).locator('.order-cut-matrix')).toHaveAttribute('title', /Без ЧПУ 1 шт/);
    await expect(child.nth(1).locator('.order-cut-matrix a')).toHaveAttribute('title', /Убрано из корзины/);
    await expect(child.first()).not.toContainText('Тест основное задание');
    await expect(table.locator('tr[data-row-key="1"]')).not.toContainText('Тест карта');
    await expect(child.nth(1).locator('[data-hdf-column="bazis_cut_sets"]')).toContainText('Не кроить');
    await sets.getByText('Тест лист').hover();
    await expect(table.locator('tr[data-hdf-related]')).toHaveCount(2);
    await expect(table.locator('tr.order-hdf-child[data-related]')).toHaveCount(2);
    const bg = (index: number) => child.nth(index).locator('[data-hdf-column="height"]').evaluate((td) => getComputedStyle(td).backgroundColor);
    await expect.poll(async () => (await bg(0)) === (await bg(1))).toBe(true);
    await jobs.getByRole('link', { name: /25.*1 шт/ }).focus();
    await expect(table.locator('tr[data-hdf-related]')).toHaveCount(1);
    await expect(child.first().locator('[data-hdf-column="detail_cost"]')).toHaveText('—');
    await page.mouse.move(50, 90);
    await table.screenshot({ path: test.info().outputPath('hdf-cut.png') });
    const menu = table.getByRole('button', { name: 'Раскрыть ХДФ по состоянию' });
    await menu.click();
    await page.getByRole('menuitem', { name: /С превышением/ }).click();
    await expect(child).toHaveCount(1);
    await expect(child.first()).toContainText('5 из 2');
    const only = page.getByRole('button', { name: /Только ХДФ/ }).first();
    await only.click();
    await expect(table.locator('tbody tr[data-row-key]')).toHaveCount(3);
    await expect(child).toHaveCount(3);
    await menu.click();
    await page.getByRole('menuitem', { name: /С недостачей/ }).click();
    await expect(child).toHaveCount(1);
    await expect(child.first()).toContainText('Не хватает 1 шт.');
    await only.click();
    await expect(table.locator('tbody tr[data-row-key]')).toHaveCount(4);
    await expect(child).toHaveCount(1);
    await expect(child.first()).toContainText('5 из 2');
    await table.getByRole('button', { name: /распределение по раскроям/i }).click();
    await expect(jobs.getByRole('link')).toHaveCount(2);
    await toggle.click();
    await expect(table.locator('a[href="/cut?job=562&result=3"]')).toHaveCount(0);
    await expect(table.getByText('Тест добор')).toHaveCount(0);
    await toggle.click();
    await page.goto('/orders/edit/19', { waitUntil: 'domcontentloaded' });
    const editor = page.locator('.order-details-table');
    await expect(editor.getByRole('button', { name: /ХДФ позиции №4/ })).toBeVisible({ timeout: 45000 });
    const expanded = editor.locator('tr.order-hdf-child').first();
    await expect(expanded.locator('[data-hdf-column="cut_job"] a')).toHaveCount(2);
    await expect(expanded.locator('[data-hdf-column="bazis_cut_sets"] a')).toHaveCount(2);
    await only.click();
    await expect(editor.locator('tbody tr[data-row-key]')).toHaveCount(3);
    await expect(editor.locator('tr.order-hdf-child')).toHaveCount(3);
    const selectRange = async (lastIndex = 2) => {
      const cells = editor.locator('tbody tr[data-row-key] td.ant-table-selection-column');
      await cells.first().scrollIntoViewIfNeeded();
      const start = (await cells.first().boundingBox())!;
      const end = (await cells.nth(lastIndex).boundingBox())!;
      await page.mouse.move(start.x + 2, start.y + start.height / 2);
      await page.mouse.down();
      await page.mouse.move(end.x + 2, end.y + end.height / 2, { steps: 8 });
      const confirmation = page.locator('.drag-selection-confirm-bar');
      await expect(editor.locator('tbody tr.drag-selection-pending, tbody tr.dg-pending')).toHaveCount(lastIndex + 1);
      await expect(confirmation).toHaveCount(0);
      await page.mouse.up();
      await expect(confirmation).toContainText(`Выделено строк: ${lastIndex + 1}`);
      await expect(only).toBeDisabled();
    };
    const heightSorter = editor.locator('thead th').filter({ hasText: 'Высота' }).first();
    await heightSorter.click();
    const heights = editor.locator('td[data-order-detail-column-key="height"]');
    await expect(heights.first()).toHaveText('550');
    await selectRange(1);
    await page.getByRole('button', { name: 'Отменить выделение', exact: true }).click();
    await heightSorter.click();
    await heightSorter.click();
    await expect(heights.nth(2)).toHaveText('550');
    await only.click();
    await expect(editor.locator('tr.order-hdf-child')).toHaveCount(1);
    await selectRange();
    await page.getByRole('button', { name: 'Отменить выделение', exact: true }).click();
    await expect(only).toBeEnabled();
    await selectRange();
    await page.getByRole('button', { name: 'Подтвердить выделение', exact: true }).click();
    await expect(only).toBeDisabled();
    await expect(editor.locator('tbody tr.ant-table-row-selected')).toHaveCount(3);
    const archived = editor.locator('td[data-order-detail-column-key="milling_type_id"]').nth(3);
    await expect(archived).toHaveText('Тест архив');
    await archived.dblclick();
    await expect(archived.locator('.ant-select-selection-item')).toHaveText('Тест архив');
    await archived.locator('input').press('Escape', { timeout: 10000 });
    const pending = editor.locator('td[data-order-detail-column-key="hdf_parameter_override_mm"]').nth(3);
    await pending.locator('.order-detail-hdf-cell').dblclick({ timeout: 10000 });
    await pending.locator('input').fill('67');
    await pending.locator('input').press('Tab');
    await expect(pending).toContainText('67 мм');
    await editor.locator('td[data-order-detail-column-key="height"]').nth(3).dblclick();
    await editor.locator('td[data-order-detail-column-key="height"] input').press('Escape', { timeout: 10000 });
    await expect(pending).toContainText('Нет расчёта');
    const body = editor.locator('.ant-table-body');
    await body.evaluate((node) => { node.scrollLeft = node.scrollWidth; });
    const left = (selector: string) => editor.locator(selector).first().evaluate((el) => el.getBoundingClientRect().left);
    expect(Math.abs(await left('[data-hdf-column="detail_number"]') - await left('[data-order-detail-column-key="detail_number"]'))).toBeLessThan(2);
  });

  test('copies only HDF dimensions and moves down across filtered groups', async ({ page }) => {
    await setup(page, 'workbench', true, true);
    await page.goto('/orders/edit/19', { waitUntil: 'domcontentloaded' });
    const grid = page.locator('.order-details-table');
    const hdf = grid.locator('td[data-order-detail-column-key="hdf_parameter_override_mm"]').first();
    await expect(hdf.locator('.order-hdf-mark')).toContainText('+3', { timeout: 90000 });
    expect(await hdf.evaluate((cell) => {
      const clipboardData = new DataTransfer();
      cell.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }));
      return clipboardData.getData('text/plain');
    })).toBe('479×279');
    await page.getByRole('button', { name: /Только ХДФ/ }).first().click();
    await page.getByRole('button', { name: /Группировать/ }).first().click();
    await page.getByRole('menuitem', { name: 'по примечанию' }).click();
    const heights = grid.locator('td[role="gridcell"][data-order-detail-column-key="height"]');
    await expect(heights).toHaveCount(3);
    await expect(heights.nth(1)).toHaveText('550');
    await heights.nth(1).press('ArrowDown');
    await expect(heights.nth(2)).toBeFocused();
    await heights.nth(1).dblclick();
    await heights.nth(1).locator('input').press('ArrowDown');
    await expect(heights.nth(2)).toBeFocused();
  });

  test('keeps sorted keyboard navigation across pages and double-click editing', async ({ page }) => {
    await setup(page);
    await page.route('**/api/v1/me/preferences', (r) => r.fulfill({ json: { preferences: {
      themeMode: 'light', tabletMode: false, uiVariant: 'workbench', pageSizePreferences: { 'orders:details-edit': 10 },
      orderDetailColumns: { orderEdit: { order: [], hidden: ['hdf_parameter_override_mm'] } },
    } } }));
    await page.goto('/orders/edit/18', { waitUntil: 'domcontentloaded' });
    const grid = page.locator('.order-details-table');
    const header = grid.locator('thead th').filter({ hasText: 'ХДФ' });
    const cells = grid.locator('td[data-order-detail-column-key="height"]');
    await expect(cells).toHaveCount(10, { timeout: 90000 });
    await header.locator('.order-hdf-heading').click({ position: { x: 4, y: 6 } });
    await expect(header).toHaveAttribute('aria-sort', 'ascending');
    await expect(grid.getByRole('button', { name: /ХДФ позиции №12$/ })).toBeVisible();
    await cells.last().press('ArrowDown');
    const first = grid.locator('tr[data-row-key]').filter({ has: page.getByRole('button', { name: /ХДФ позиции №1$/ }) });
    await expect(first.locator('td[data-order-detail-column-key="height"]')).toBeFocused();
    // The value and its toggle are replaced by the input during editing.
    const hdf = grid.locator('td[data-order-detail-column-key="hdf_parameter_override_mm"]').first();
    await hdf.locator('.order-detail-hdf-cell__size').dblclick();
    await expect(hdf.locator('input')).toBeVisible();
    await expect(grid.locator('tr.order-hdf-child')).toHaveCount(0);
    await hdf.locator('input').press('Escape');
    const toggle = first.getByRole('button', { name: /ХДФ позиции №1$/ });
    await toggle.click();
    // Enter belongs to the toggle even when its row has an open editor.
    const height = cells.first();
    await height.dblclick();
    await height.locator('input').fill('610');
    await toggle.click();
    await expect(grid.locator('tr.order-hdf-child')).toHaveCount(0);
    await toggle.press('Enter');
    await expect(grid.locator('tr.order-hdf-child')).toHaveCount(1);
    await expect(height.locator('input')).toHaveAttribute('aria-valuenow', '610');
    await height.locator('input').press('Escape');
    await expect(height).toHaveText('600');
    const milling = grid.locator('td[data-order-detail-column-key="milling_type_id"]').first();
    await milling.dblclick();
    await milling.locator('input').fill('Модерн', { timeout: 10000 });
    await page.locator('.ant-select-item-option-content').filter({ hasText: /^Модерн$/ }).first().click({ timeout: 10000 });
    await expect(grid.locator('tr.order-hdf-child')).toHaveCount(0);
    await grid.getByRole('button', { name: /ХДФ позиции №2$/ }).click({ timeout: 10000 });
    await expect(grid.locator('tr.order-hdf-child')).toHaveCount(1);
    await cells.first().dblclick();
    await cells.first().locator('input').press('Escape', { timeout: 10000 });
    await expect(grid.locator('tr.order-hdf-child')).toHaveCount(2);
  });

  test('shows the same ХДФ and its own cut in the phone layout', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setup(page, 'workbench', true);
    const button = page.getByRole('button', { name: 'Развернуть ХДФ позиции №1' });
    await page.goto('/orders/show/15', { waitUntil: 'domcontentloaded' });
    await button.click({ timeout: 90000 });
    const child = page.locator('.order-hdf-mobile');
    await expect(child).toContainText('479 × 279 мм');
    await expect(child.locator('.order-hdf-balance')).toContainText('Сверх 3 шт.');
    await expect(child).toHaveCSS('color', hdfInk);
    await expect(child.locator('a')).toHaveCount(4);
    await expect(child.locator('a').first()).toHaveCSS('color', hdfInk);
    await expect(child.getByRole('link', { name: /31.*1 шт/ })).toHaveAttribute('href', '/cut?job=567&result=4');
    await expect(child.getByRole('link', { name: /Тест лист/ })).toHaveAttribute('href', '/bazis-cut/989');
    await expect(page.getByRole('button', { name: /ХДФ позиции №3/ })).toHaveCount(0);
  });

  test('focuses quick add on the next page after sorting a full page by ХДФ', async ({ page }) => {
    await setup(page);
    await page.route('**/api/v1/me/preferences', (r) => r.fulfill({ json: { preferences: {
      themeMode: 'light', tabletMode: false, uiVariant: 'workbench', pageSizePreferences: { 'orders:details-edit': 10 },
    } } }));
    await page.goto('/orders/edit/20', { waitUntil: 'domcontentloaded' });
    const grid = page.locator('.order-details-table');
    const header = grid.locator('thead th').filter({ hasText: 'ХДФ' });
    await expect(grid.locator('tbody tr[data-row-key]')).toHaveCount(10, { timeout: 60000 });
    await header.locator('.order-hdf-heading').click({ position: { x: 4, y: 6 } });
    await expect(header).toHaveAttribute('aria-sort', 'ascending');
    await page.getByRole('button', { name: 'Быстрое добавление', exact: true }).click();
    await expect(grid.locator('td[data-order-detail-column-key="height"] input')).toBeFocused();
    await expect(grid.locator('.ant-pagination-item-active')).toHaveText('2');
  });

  test('previews the first ХДФ in quick add and removes it on cancel', async ({ page }) => {
    await setup(page, 'legacy');
    await page.goto('/orders/edit/16', { waitUntil: 'domcontentloaded' });
    const grid = page.locator('.order-details-table');
    await expect(grid.locator('tbody tr[data-row-key]').first()).toBeVisible({ timeout: 60000 });
    await page.getByRole('button', { name: 'Быстрое добавление' }).click();
    const input = (key: string) => grid.locator(`td[data-order-detail-column-key="${key}"] input`);
    await expect(input('height')).toBeVisible();
    await expect(grid.locator('.order-hdf-toggle')).toHaveCount(0);
    for (const [key, value] of [['height', '600'], ['width', '400'], ['quantity', '2']]) {
      await input(key).fill(value);
      await input(key).press('Tab');
    }
    await input('milling_type_id').fill('Тест рамка');
    await expect(page.locator('.ant-select-item-option-content').filter({ hasText: /^Тест рамка$/ }).first()).toBeVisible();
    await input('milling_type_id').press('Enter');
    await expect(grid.getByRole('button', { name: /ХДФ позиции/ })).toHaveCount(1);
    await input('milling_type_id').press('Tab');
    await input('hdf_parameter_override_mm').fill('61');
    await input('hdf_parameter_override_mm').press('Escape');
    await expect(grid.locator('thead th').filter({ hasText: 'ХДФ' })).toHaveCount(0);
    await expect(grid.locator('.order-hdf-toggle')).toHaveCount(0);
  });

  test('hides the entire column when only an old parameter remains', async ({ page }) => {
    await setup(page, 'legacy');
    for (const mode of ['show', 'edit']) {
      await page.goto(`/orders/${mode}/16`, { waitUntil: 'domcontentloaded' });
      const table = page.locator(mode === 'show' ? '.order-show-details-table' : '.order-details-table');
      await expect(table.locator('tbody tr[data-row-key]').first()).toBeVisible({ timeout: 60000 });
      await expect(table.locator('thead th').filter({ hasText: 'ХДФ' })).toHaveCount(0);
      await expect(table.locator('.order-hdf-toggle')).toHaveCount(0);
      if (mode === 'edit') {
        const milling = table.locator('td[data-order-detail-column-key="milling_type_id"]').first();
        await milling.dblclick();
        await milling.locator('input').fill('Тест рамка');
        await page.locator('.ant-select-item-option-content').filter({ hasText: /^Тест рамка$/ }).first().click({ timeout: 10000 });
        await expect(table.getByRole('button', { name: /ХДФ позиции №1$/ })).toBeVisible();
        const height = table.locator('td[data-order-detail-column-key="height"]').first();
        await height.dblclick();
        await height.locator('input').press('Escape', { timeout: 10000 });
        await expect(table.locator('.order-hdf-toggle')).toHaveCount(0);
      }
    }
  });
});
