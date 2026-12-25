import path from 'node:path';
import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { createWorkflowMockDb, setupWorkflowMockApi } from './helpers/mockWorkflowApi';
import {
  BOARD_DATE,
  BOARD_NOW,
  buildManualMovesResponse,
  buildOrderBoardResponse,
  buildTodayResponse,
  HIDDEN_STATUSES_SETTING,
  SHEET_PNG,
  SHEET_SVG,
} from './fixtures/mdfBoardBaseline';

/**
 * Records the whole board (DOM, sizes, screenshots, requests) and compares it later, for
 * refactorings that must not change behaviour. Run it with playwright.mdf-board-baseline.config.ts.
 */
const DIRECTORY = process.env.MDF_BOARD_BASELINE_DIR;
const VARIANTS = ['legacy', 'workbench'] as const;
const CARD_MODES = ['standard', 'compact', 'minimal'] as const;
const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 1024, height: 768 },
  phone: { width: 390, height: 844 },
};
// Same browser, host and fonts on both sides, so the picture must match; a few pixels are left for
// anti-aliasing. One changed digit of the smallest card text is already more than this.
const SCREENSHOT_TOLERANCE = { threshold: 0.1, maxDiffPixels: 10 };

type Variant = (typeof VARIANTS)[number];

test.skip(!DIRECTORY, 'MDF_BOARD_BASELINE_DIR is not set');

test.beforeEach(({}, testInfo) => {
  // Under another config the recordings would land inside the repository.
  expect(path.dirname(testInfo.snapshotPath('probe.txt')), 'use playwright.mdf-board-baseline.config.ts')
    .toBe(path.resolve(DIRECTORY!));
});

// A page left running while its mocks are removed would send its last requests to the dev proxy.
test.afterEach(({ page }) => page.goto('about:blank').then(() => undefined));

for (const variant of VARIANTS) {
  for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
    for (const cardMode of CARD_MODES) {
      test(`MDF board: ${variant}, ${viewportName}, ${cardMode}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        const problems = await openBoard(page, variant, { cardMode });
        // Desktop records everything: the final columns and every card. Tablet and phone record the
        // board as it opens: no final columns, cards outside the view still deferred.
        if (viewportName === 'desktop') {
          await toggleSetting(page, page.getByRole('checkbox', { name: 'Завершенные файлы и ванны' }));
          await revealAllCards(page);
        }
        await expectBaseline(page, `mdf-${variant}-${viewportName}-${cardMode}`);
        expect(problems).toEqual([]);
      });
    }
  }

  test(`MDF board: ${variant}, expanded cards and detailed bath`, async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    const problems = await openBoard(page, variant);
    await page.locator('[data-cnc-card-id="packet-1"]').getByRole('button', { name: '3 дет.' }).click();
    await page.locator('[data-cnc-card-id="packet-3"]').getByRole('button', { name: 'SVG' }).click();
    await expectBaseline(page, `mdf-${variant}-expanded`);

    await toggleSetting(page, page.getByText('Подробный', { exact: true }));
    await page.locator('[data-cnc-card-id="bath-501"]').getByText('Раскладка ванны').click();
    await page.locator('.cnc-detailed-workspace [data-detail-id="71011"]').click();
    await expect(page.locator('.cnc-detailed-machine-map')).toBeVisible();
    await expectBaseline(page, `mdf-${variant}-detailed`);
    expect(problems).toEqual([]);
  });

  test(`order board: ${variant}`, async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    const problems = await openBoard(page, variant, { route: '/order-status-board' });
    await expectBaseline(page, `orders-${variant}`);
    expect(problems).toEqual([]);
  });

  test(`MDF board requests: ${variant}`, async ({ page }) => {
    // Opened once before: on a cold Vite start the page is slower than the 20 seconds for which the
    // app keeps its prefetched `today`, and that request would appear twice.
    const warmUp = await page.context().newPage();
    await openBoard(warmUp, variant);
    await warmUp.close();

    await page.setViewportSize(VIEWPORTS.desktop);
    const lines: string[] = [];
    let phaseRequests: string[] = [];
    let settingsReads = 0;
    page.on('request', (request) => {
      const line = describeBoardRequest(request);
      if (line) phaseRequests.push(line);
      if (isAppSettingsRead(request)) settingsReads += 1;
    });
    const phase = async (name: string, action: () => Promise<unknown>) => {
      phaseRequests = [];
      settingsReads = 0;
      await action();
      await settleWithPausedClock(page);
      // Parallel requests leave in no fixed order: what is asked and how often is recorded, sorted.
      lines.push(`# ${name}`, ...phaseRequests.sort(), `graphql app_settings: ${settingsReads}`);
    };

    let problems: string[] = [];
    await phase('opening', async () => {
      problems = await openBoard(page, variant, { liveClock: true });
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
    });
    await phase('tick 1', () => page.clock.runFor(15_000));
    await phase('tick 2', () => page.clock.runFor(15_000));
    await phase('hide', async () => {
      await page.getByRole('menuitem', { name: /Заказы/ }).first().click();
      await expect(page).toHaveURL(/\/orders/);
      // The list loads as a separate chunk; it needs the clock to move.
      await expect.poll(async () => {
        await page.clock.runFor(25);
        return page.locator('.ant-table:visible').count();
      }, { timeout: 60_000 }).toBeGreaterThan(0);
    });
    await phase('15 seconds hidden', () => page.clock.runFor(15_000));
    await phase('show', async () => {
      await page.getByRole('tab', { name: 'МДФ-работы', exact: true }).click();
      await expect(page).toHaveURL(/\/mdf-work-board/);
    });
    await phase('period: 2 weeks', () =>
      page.locator('.status-board-toolbar__cnc-period').getByText('2нед', { exact: true }).click());
    expect(`${lines.join('\n')}\n`).toMatchSnapshot([`requests-${variant}.txt`]);
    expect(problems).toEqual([]);
  });
}

interface OpenOptions { cardMode?: string; route?: string; liveClock?: boolean }

/** Opens a board over the mocked API. The returned list must stay empty. */
async function openBoard(page: Page, variant: Variant, options: OpenOptions = {}): Promise<string[]> {
  const { cardMode = 'standard', route = `/mdf-work-board?date=${BOARD_DATE}`, liveClock = false } = options;
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));

  if (liveClock) await page.clock.install({ time: new Date(BOARD_NOW) });
  else await page.clock.setFixedTime(new Date(BOARD_NOW));

  // Registered first, so it answers only what no mock below answers: nothing leaves the test.
  await page.route((url) => url.pathname.startsWith('/api/') || url.hostname !== 'localhost', async (request) => {
    problems.push(`not mocked: ${request.request().method()} ${request.request().url()}`);
    await request.abort('blockedbyclient');
  });

  const db = createWorkflowMockDb();
  db.app_settings.push(HIDDEN_STATUSES_SETTING);
  await setupWorkflowMockApi(page, db, {
    uiVariant: variant,
    runtimeConfig: {
      backendOrdersRead: true,
      backendProductionActions: true,
      labels: true,
      orderStatusBoard: true,
      cncTelegram: true,
    },
  });
  // After the mock's own init script, which clears the storage.
  await page.addInitScript((mode) => {
    const user = JSON.parse(localStorage.getItem('user')!);
    user.permissions = [...user.permissions, 'cut.view', 'labels.generate', 'production.tasks.update', 'orders.change_production_status'];
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('erp.status-board.cnc-card-display.1', mode);
  }, cardMode);

  const answer = (pattern: RegExp, body: (url: URL) => unknown) =>
    page.route(
      (url) => pattern.test(url.pathname),
      (request) => request.fulfill({ json: body(new URL(request.request().url())) }),
    );
  await answer(/^\/api\/v1\/orders\/status-board$/, (url) =>
    buildOrderBoardResponse(url.searchParams.get('board') === 'production' ? 'production' : 'order'));
  await answer(/^\/api\/v1\/orders\/status-board\/mdf-manual-moves$/, buildManualMovesResponse);
  await answer(/^\/api\/v1\/orders\/status-board\/mdf-engine$/, () => ({ mode: 'legacy', publishedReads: false }));
  // As a server answers that publishes no engine board and has the notification stream off.
  await page.route(/\/api\/v1\/orders\/status-board\/mdf(?:\?.*)?$/, (request) =>
    request.fulfill({ status: 503, json: { error: { code: 'MDF_PUBLICATION_DISABLED', message: '' } } }));
  await page.route(/\/api\/v1\/notifications\/stream$/, (request) => request.fulfill({ status: 204 }));
  await answer(/^\/api\/v1\/cnc-telegram\/today$/, buildTodayResponse);
  await answer(/^\/api\/v1\/orders$/, () => ({ data: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 } }));
  await answer(/^\/api\/v1\/cut-config$/, () => ({ settings: [], paramProfiles: [], renderPresets: [], pdfTemplates: [] }));
  await answer(/^\/api\/v1\/label-templates$/, () => []);
  await answer(/^\/api\/v1\/notifications\/balloons\/claim$/, () => ({ items: [] }));
  await page.route(/\/api\/v1\/cnc-telegram\/media\/sheet\.png$/, (request) =>
    request.fulfill({ contentType: 'image/png', body: SHEET_PNG }));
  await page.route(/\/api\/v1\/cut-jobs\/\d+\/.*\.svg(?:\?.*)?$/, (request) =>
    request.fulfill({ contentType: 'image/svg+xml', body: SHEET_SVG }));

  // The logo of the shell's phone header.
  await page.route(/\/logo\/refine\.svg$/, (request) =>
    request.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));

  await page.goto(route);
  await page.locator('#status-board-viewport[aria-busy="false"]').waitFor({ timeout: 180_000 });
  await expect(page.locator('main.status-board-page')).toContainText('7101');
  return problems;
}

async function toggleSetting(page: Page, control: Locator) {
  await page.getByRole('button', { name: 'Настроить доску «МДФ-работы»' }).click();
  await control.click();
  await page.locator('.ant-modal-close').click();
  await expect(control).toBeHidden();
}

/** The standard view renders a card in full only once it has been near the visible area. */
async function revealAllCards(page: Page) {
  const deferred = page.locator('[data-cnc-card-deferred]');
  await expect.poll(async () => {
    if (await deferred.count() === 0) return 0;
    await deferred.last().evaluate((card) => card.scrollIntoView({ block: 'center', inline: 'center' }));
    return deferred.count();
  }, { message: 'some cards stay deferred', timeout: 30_000 }).toBe(0);
  await page.locator('main.status-board-page').evaluate((main) =>
    main.querySelectorAll('*').forEach((element) => element.scrollTo(0, 0)));
}

async function expectBaseline(page: Page, name: string) {
  await page.mouse.move(0, 0);
  // The focus ring of the last clicked button is not board content.
  await page.evaluate(async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    await document.fonts.ready;
  });
  const text = await settledBoardText(page);
  expect(text).toMatchSnapshot([`${name}.txt`]);
  await expect(page.locator('main.status-board-page')).toHaveScreenshot([`${name}.png`], {
    animations: 'disabled',
    caret: 'hide',
    // Lies over the board on a phone and shows the app version, which changes with every release.
    mask: [page.locator('.ant-layout-footer')],
    ...SCREENSHOT_TOLERANCE,
  });
}

/**
 * Cards beyond the first six appear later, previews load on their own: wait until nothing changes.
 * The line under the active tab has no width until antd has measured the tab, which is late on a busy host.
 */
async function settledBoardText(page: Page): Promise<string> {
  let previous = '';
  let equalReads = 0;
  await expect.poll(async () => {
    const current = await page.evaluate(readBoard);
    const measured = !/ant-tabs-ink-bar.*width: 0px/.test(current);
    equalReads = measured && current === previous ? equalReads + 1 : 0;
    previous = current;
    return equalReads;
  }, { message: 'the board keeps changing', intervals: [400], timeout: 30_000 }).toBeGreaterThanOrEqual(4);
  return previous;
}

/** Runs in the page: sizes first, then one line per element, without generated ids and hashes. */
function readBoard(): string {
  const main = document.querySelector<HTMLElement>('main.status-board-page')!;
  const size = (element: Element) => {
    const { width, height } = element.getBoundingClientRect();
    return `${Math.round(width)}x${Math.round(height)}`;
  };
  const viewport = document.querySelector<HTMLElement>('#status-board-viewport')!;
  const lines = [
    `board ${size(main)}, viewport ${size(viewport)}, content ${viewport.scrollWidth}x${viewport.scrollHeight}`,
    ...[...main.querySelectorAll<HTMLElement>('[data-status-board-column-key]')]
      .map((column) => `column ${column.dataset.statusBoardColumnKey} ${size(column)}: ${
        [...column.querySelectorAll('.status-board-card')].map(size).join(' ')}`),
    '',
  ];
  const clean = (value: string) => value
    .replace(/blob:[^\s"')]+/g, 'blob:*')
    .replace(/:r[0-9a-z]+:/g, ':r*:')
    .replace(/\brc_(\w+?)_\d+/g, 'rc_$1_*')
    .replace(/\s+/g, ' ')
    .trim();
  const write = (node: Node, depth: number) => {
    const indent = '  '.repeat(depth);
    if (node.nodeType === Node.TEXT_NODE) {
      const value = clean(node.textContent ?? '');
      if (value) lines.push(`${indent}"${value}"`);
      return;
    }
    if (!(node instanceof Element)) return;
    const attributes = [...node.attributes]
      // The second one is set by antd for the time of its click animation.
      .filter(({ name }) => name !== 'class' && name !== 'ant-click-animating-without-extra-node')
      .map(({ name, value }) => `${name}="${clean(value)}"`)
      .sort();
    const classes = [...node.classList].filter((name) => !/^css-/.test(name)).sort();
    // Library icons: the name is already in the class of the parent.
    if (node.matches('.anticon > svg')) return;
    lines.push(`${indent}${[node.tagName.toLowerCase() + classes.map((name) => `.${name}`).join(''), ...attributes].join(' ')}`);
    node.childNodes.forEach((child) => write(child, depth + 1));
  };
  write(main, 0);
  // The classic print copy of the board sits outside <main>.
  document.querySelectorAll('.cnc-print-board').forEach((board) => write(board, 0));
  return `${lines.join('\n')}\n`;
}

/** Only what the board itself asks for; the shell's own requests (menu, notifications) are left out. */
function describeBoardRequest(request: Request): string | null {
  const url = new URL(request.url());
  const query = [...url.searchParams].map(([name, value]) => `${name}=${value}`).sort().join('&');
  if (/^\/api\/v1\/(?:orders\/status-board|cnc-telegram|cut)/.test(url.pathname)) {
    return `${request.method()} ${url.pathname}${query ? `?${query}` : ''}`;
  }
  return null;
}

const isAppSettingsRead = (request: Request) =>
  request.url().endsWith('/v1/graphql') && (request.postData() ?? '').includes('app_settings');

/** Libraries schedule follow-up work with timers, so a paused clock needs small equal steps. */
async function settleWithPausedClock(page: Page) {
  for (let step = 0; step < 20; step += 1) {
    await page.clock.runFor(25);
    await page.waitForTimeout(50);
  }
}
