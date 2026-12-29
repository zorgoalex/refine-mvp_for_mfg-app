import { expect, test } from '@playwright/test';
import { setupWorkflowMockApi } from './helpers/mockWorkflowApi';

for (const uiVariant of ['legacy', 'workbench'] as const) {
  test(`${uiVariant}: long cut names keep the selected details and allow manual corrections`, async ({ page }) => {
    test.setTimeout(90_000);
    await setupWorkflowMockApi(page, undefined, {
      uiVariant,
      runtimeConfig: { backendCut: true, backendAuth: true, backendPermissions: true },
    });
    const user = { id: '1', userId: 1, username: 'admin', role: 'admin', roleId: 1, permissions: ['cut.view', 'cut.manage', 'orders.view', 'settings.view'] };
    await page.route(/\/api\/v1\/me$/, (route) => route.fulfill({ json: { user } }));
    await page.route(/\/api\/v1\/auth\/refresh$/, (route) => route.fulfill({
      json: { accessToken: 'mock', accessTokenExpiresAt: '2030-01-01T00:00:00.000Z', user },
    }));
    await page.route(/\/api\/v1\/cut-config$/, (route) => route.fulfill({
      json: { settings: [], paramProfiles: [], renderPresets: [], pdfTemplates: [] },
    }));
    await page.route(/\/api\/v1\/orders(?:\?.*)?$/, (route) => route.fulfill({
      json: { data: [], pagination: { page: 1, pageSize: 200, total: 0, totalPages: 0 } },
    }));
    await page.route(/\/api\/v1\/cut-jobs\/(?:sheet-types|film-options)(?:\?.*)?$/, (route) => route.fulfill({ json: [] }));
    const details = Array.from({ length: 10 }, (_, i) => ({
      orderDetailId: i + 1, orderId: i + 11, orderName: `E2E-Тест заказ кухни ${i}`, detailNumber: 1,
      quantity: 1, sheetMaterialTypeId: 7, filmId: i + 1, filmName: `Плёнка матовая ${i}`,
      eligible: i !== 0, ineligibleReason: i === 0 ? 'wrong_status' : null, activeJobs: [], archivedJobs: [],
    }));
    await page.route(/\/api\/v1\/cut-jobs\/eligible-details(?:\?.*)?$/, (route) => route.fulfill({
      json: { details, noSheetSpecCount: 0 },
    }));
    const submitted: unknown[] = [];
    await page.route(/\/api\/v1\/cut-jobs(?:\?.*)?$/, (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
      const body = route.request().postDataJSON();
      submitted.push(body);
      return route.fulfill({ status: 201, json: {
        cutJobId: 42, name: body.name, status: 'draft', source: 'manual', version: 0,
        createdAt: '2026-12-28T10:00:00Z', items: [], groups: [], totals: { positions: 8, details: 8, area: 0, sheets: 0 },
      } });
    });

    await page.goto('/cut');
    if (uiVariant === 'workbench') await page.getByTestId('cut-new-job').click();
    await page.getByRole('button', { name: 'Подбор деталей на раскрой' }).click();
    const preview = page.locator('.cut-page-modern__creation');
    const input = preview.getByTestId('cut-preview-name');
    const create = preview.getByRole('button', { name: 'Создать', exact: true });
    await expect(preview).toContainText('Выбрано: 9');
    await expect(input).toHaveValue(/^раскрой E2E-Тест заказ кухни 1.*и ещё \d+ - Плёнка матовая 1.* - \d{2}\.\d{2}\.\d{4}$/);
    await expect(create).toBeEnabled();
    const custom = 'Я'.repeat(200);
    if (uiVariant === 'legacy') {
      await input.fill('  ');
      await expect(create).toBeDisabled();
      await input.fill(custom + 'Б');
      await expect(input).toHaveValue(custom + 'Б');
      await expect(preview.getByRole('alert')).toContainText('200');
      await expect(create).toBeDisabled();
      expect(submitted).toHaveLength(0);
      await input.fill(custom);
      await expect(preview.getByRole('alert')).toHaveCount(0);
    }
    await preview.locator('tr[data-row-key="2"]').getByRole('checkbox').uncheck();
    await expect(preview).toContainText('Выбрано: 8');
    if (uiVariant === 'legacy') await expect(input).toHaveValue(custom);
    else await expect(input).toHaveValue(/^раскрой E2E-Тест заказ кухни 2.*и ещё \d+ - Плёнка матовая 2/);
    const displayed = await input.inputValue();
    expect(displayed.length).toBeLessThanOrEqual(200);
    await create.click();
    await expect(preview).toHaveCount(0);
    expect(submitted).toEqual([{
      name: displayed,
      detailIds: details.slice(2).map((row) => row.orderDetailId),
    }]);
  });
}
