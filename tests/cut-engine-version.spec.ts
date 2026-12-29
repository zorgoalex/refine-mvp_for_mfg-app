import { expect, test, type Page } from '@playwright/test';
import { setupWorkflowMockApi } from './helpers/mockWorkflowApi';

const enginePath = /\/api\/v1\/cut-config\/engine-version$/;

async function setup(page: Page, uiVariant: 'legacy' | 'workbench' | 'evolution', grants: string[]) {
  const user = {
    id: '1', userId: 1, username: 'admin', role: 'admin', roleId: 1,
    permissions: ['settings.view', 'orders.view', ...grants],
  };
  await setupWorkflowMockApi(page, undefined, {
    uiVariant,
    runtimeConfig: { backendCut: true, backendAuth: true, backendPermissions: true },
  });
  await page.route(/\/api\/v1\/me$/, (route) => route.fulfill({ json: { user } }));
  await page.route(/\/api\/v1\/auth\/refresh$/, (route) => route.fulfill({
    json: { accessToken: 'mock', accessTokenExpiresAt: '2030-01-01T00:00:00.000Z', user },
  }));
  await page.route(/\/api\/v1\/cut-config$/, (route) => route.fulfill({
    json: { settings: [], paramProfiles: [], renderPresets: [], pdfTemplates: [] },
  }));
  const nav = page.locator('.wb-cfg-nav__item, .configuration-tabs-wrap [role=tab]').filter({ visible: true });
  return {
    cut: nav.filter({ hasText: /^\s*Раскрой\s*$/ }).first(),
    orders: nav.filter({ hasText: /^\s*Заказы\s*$/ }).first(),
    panel: page.getByTestId('cut-engine-version'),
    kerf: page.locator('.ant-form-item').filter({ hasText: 'Пропил (kerf)' }).getByRole('spinbutton').first(),
  };
}

test.describe('Cut engine version', () => {
  test.setTimeout(90_000);

  test('refreshes on re-entry and on retry without discarding edited settings', async ({ page }) => {
    const { cut, orders, panel, kerf } = await setup(page, 'workbench', ['cut.view', 'cut.manage']);
    let version = '0.1.0';
    await page.route(enginePath, (route) => version
      ? route.fulfill({ json: { version } })
      : route.fulfill({ status: 503, json: { error: { code: 'FREECUT_VERSION_UNAVAILABLE', message: 'private error' } } }));
    await page.goto('/configuration');
    await cut.click();
    await expect(panel).toContainText('FreeCut 0.1.0');
    await expect(panel).toContainText('Сборка не указана');
    await kerf.fill('7.5');
    await kerf.blur();
    await orders.click();
    await expect(panel).toHaveCount(0);
    version = '0.2.0+20261228.1';
    await cut.click();
    await expect(panel).toContainText('FreeCut 0.2.0');
    await expect(panel).toContainText('Сборка 20261228.1');
    await expect(kerf).toHaveValue('7.5');
    version = '';
    await panel.getByRole('button', { name: 'Проверить версию' }).click();
    await expect(panel).toContainText('Версию узнать не удалось');
    await expect(panel).not.toContainText('0.2.0');
    await expect(panel).not.toContainText('private error');
    version = '0.2.1+20261228.2';
    await panel.getByRole('button', { name: 'Повторить' }).click();
    await expect(panel).toContainText('FreeCut 0.2.1');
    await expect(panel).toContainText('Сборка 20261228.2');
    await expect(kerf).toHaveValue('7.5');
  });

  test('both profile editors keep min_film after a version check and edits', async ({ page }) => {
    const { cut, panel, kerf } = await setup(page, 'workbench', ['cut.view', 'cut.manage']);
    let profile = {
      cutParamProfileId: 7, name: 'Пробный профиль', isDefault: true, isActive: true, version: 3,
      params: { layout_mode: 'vacuum_table', kerf_mm: 2, vacuum: { direction: 'optimal', algorithm: 'min_film' } },
    };
    const writes: unknown[] = [];
    await page.route(enginePath, (route) => route.fulfill({ json: { version: '0.2.0+20261228.1' } }));
    await page.route(/\/api\/v1\/cut-config$/, (route) => route.fulfill({
      json: { settings: [], paramProfiles: [profile], renderPresets: [], pdfTemplates: [] },
    }));
    await page.route(/\/api\/v1\/cut-config\/param-profiles\/7$/, (route) => {
      const body = route.request().postDataJSON();
      writes.push(body);
      profile = { ...profile, ...body, version: profile.version + 1 };
      return route.fulfill({ json: profile });
    });

    await page.goto('/configuration');
    await cut.click();
    await expect(panel).toContainText('FreeCut 0.2.0');
    await expect(kerf).toHaveValue(/^2(?:\.0+)?$/);
    const card = page.locator('.ant-card').filter({ has: kerf }).last();
    await kerf.fill('7.5');
    await kerf.blur();
    await card.getByText('Вдоль', { exact: true }).click();
    await card.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]).toMatchObject({
      version: 3, params: { kerf_mm: 7.5, vacuum: { direction: 'width', algorithm: 'min_film' } },
    });
    const row = page.getByRole('row').filter({ hasText: 'Пробный профиль' });
    await expect(row).toContainText('вдоль');
    await row.getByRole('button', { name: 'Изменить' }).click();
    const dialog = page.getByRole('dialog', { name: 'Изменить профиль параметров' });
    await dialog.getByPlaceholder('МДФ быстрый').fill('Новый профиль');
    await dialog.getByText('Поперёк', { exact: true }).click();
    await dialog.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({
      name: 'Новый профиль', version: 4, params: { kerf_mm: 7.5, vacuum: { direction: 'height', algorithm: 'min_film' } },
    });
  });

  test('lets a viewer check the engine independently of loading and changing settings', async ({ page }) => {
    const { cut, panel, kerf } = await setup(page, 'legacy', ['cut.view']);
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    await page.route(enginePath, async (route) => {
      await waiting;
      await route.fulfill({ json: { version: '0.2.0+20261228.1' } });
    });
    await page.goto('/configuration');
    await cut.click();
    try {
      await expect(panel).toContainText('Проверяем версию');
      await expect(kerf).toBeDisabled();
    } finally {
      release();
    }
    await expect(panel).toContainText('FreeCut 0.2.0');
    await expect(panel.getByRole('button')).toBeEnabled();
  });

  test('checks the engine again when the browser tab becomes visible', async ({ page }) => {
    const { cut, panel } = await setup(page, 'evolution', ['cut.view']);
    let version = '0.2.0+20261228.1';
    await page.route(enginePath, (route) => route.fulfill({ json: { version } }));
    await page.goto('/configuration');
    await cut.click();
    await expect(panel).toContainText('Сборка 20261228.1');
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(panel).toHaveCount(0);
    version = '0.2.0+20261228.2';
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'visibilityState');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(panel).toContainText('Сборка 20261228.2');
  });

  test('cancels a timed-out check and keeps the newer answer and edited kerf', async ({ page }) => {
    const { cut, panel, kerf } = await setup(page, 'workbench', ['cut.view', 'cut.manage']);
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const failedRequests: string[] = [];
    page.on('requestfailed', (request) => {
      if (enginePath.test(request.url())) failedRequests.push(request.failure()?.errorText ?? '');
    });
    let calls = 0;
    await page.route(enginePath, async (route) => {
      if (++calls === 1) {
        await waiting;
        await route.fulfill({ json: { version: '0.1.0' } });
      } else {
        await route.fulfill({ json: { version: '0.2.0+20261228.1' } });
      }
    });
    try {
      await page.goto('/configuration');
      await cut.click();
      await kerf.fill('7.5');
      await kerf.blur();
      await expect(panel).toContainText('Версию узнать не удалось', { timeout: 12_000 });
      await panel.getByRole('button', { name: 'Повторить' }).click();
      await expect(panel).toContainText('Сборка 20261228.1');
    } finally {
      release();
    }
    await expect.poll(() => failedRequests).toEqual(['net::ERR_ABORTED']);
    await expect(panel).toContainText('FreeCut 0.2.0');
    await expect(kerf).toHaveValue('7.5');
    expect(calls).toBe(2);
  });

  test('never requests a version without cut.view', async ({ page }) => {
    const { cut, panel } = await setup(page, 'workbench', ['cut.manage']);
    let requests = 0;
    await page.route(enginePath, (route) => {
      requests++;
      return route.fulfill({ json: { version: '0.1.0' } });
    });
    await page.goto('/configuration');
    await cut.click();
    await expect(page.getByText('Недостаточно прав для конфигурации раскроя')).toBeVisible();
    await expect(panel).toHaveCount(0);
    expect(requests).toBe(0);
  });
});
