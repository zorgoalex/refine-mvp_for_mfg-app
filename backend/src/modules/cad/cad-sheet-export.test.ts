import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { it, expect, vi } from 'vitest';
import type { DatabaseService } from '../../database/database.service';
import type { CurrentUser } from '../../permissions/current-user';
import { exportDrawing } from '../../shared/cad-sheets';
import { cadPathSchema } from '../../shared/cad-api';
import { cadDigest } from './cad-editor-rules';
import type { CadClient } from './cad-client';
import { sheetSource } from './cad-sheet-source';
import { sheetExport } from './cad-sheet-export';

vi.mock('./cad-sheet-source', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./cad-sheet-source')>()),
  sheetSource: vi.fn(),
}));
const user: CurrentUser = {
  id: '1',
  username: 'Тест',
  role: 'superadmin',
  roleId: 1,
  permissionsVersion: 7,
  permissions: ['cad.edit', 'cad.view', 'orders.view', 'cut.view', 'cad.export'],
};
const recipe = { code: 'pocket_steps_3', version: '2.1.0', parameters: {} };
const row = {
  id: 8123,
  pos: 1,
  milling: 'Выборка',
  w: 500,
  h: 800,
  n: 1,
  recipe: null,
  bindings: [{ level: 'instance', ordinal: 1, recipe }],
};
const source = {
  orders: [
    { id: 11, name: '3150', details: [row] },
    { id: 12, name: '5566', details: [{ ...row, id: 8499, bindings: [], milling: 'Модерн' }] },
  ],
};
const item = { key: -1, x: 10, y: 15, r: false };
const request = {
  sourceHash: cadDigest(source),
  orderIds: [11, 12],
  format: 'tools',
  target: { w: 2070, h: 2800, items: [item, { ...item, x: 660 }, { ...item, key: 8499, x: 1210 }] },
};
const path = cadPathSchema.parse({
  path_id: 'p',
  layer: '~~pk',
  operation: 'pocket',
  tool_id: 't',
  depth_mm: 3,
  closed: false,
  points: [
    { x: 1, y: 2 },
    { x: 2, y: 3 },
  ],
});
function setup() {
  vi.mocked(sheetSource)
    .mockReset()
    .mockResolvedValue(source as unknown as NonNullable<Awaited<ReturnType<typeof sheetSource>>>);
  const snapshot = { ...user, userId: user.id, version: 7, isActive: true, roleIsActive: true, scopes: {} };
  const query = vi.fn(async (sql: string, _params: unknown[]) =>
    sql.includes('user_authorization_snapshot') ? { rows: [{ snapshot }] } : { rows: [{ audit_id: '5' }] }
  );
  const transaction = vi.fn(async (fn) => fn({ query }));
  const db = { transaction } as unknown as DatabaseService;
  const preview = vi.fn().mockResolvedValue({
    items: [
      {
        part_id: '-1',
        status: 'succeeded',
        result: {
          geometry: { boundaries: [path], milling: [path] },
        },
      },
    ],
  });
  const run = (actor = user) =>
    sheetExport(db, { preview } as unknown as CadClient, actor, exportDrawing.parse(request), 'test');
  return { run, snapshot, query, preview, transaction };
}
it('authorizes actual keys, renders an override once for two variants and audits only original links', async () => {
  const { run, query, preview, transaction } = setup();
  const file = await run();
  expect(file.text.match(/POLYLINE/g)).toHaveLength(5);
  expect(preview.mock.calls[0][0].parts).toEqual([expect.objectContaining({ part_id: '-1', recipe })]);
  expect(transaction).toHaveBeenCalledOnce();
  const calls = query.mock.calls;
  expect(calls[1][1][0]).toBe('cad.sheet_drawing.downloaded');
  expect(calls.slice(2).map(([, args]) => args.slice(1))).toEqual([
    ['order', 11],
    ['order', 12],
    ['order_detail', 8123],
    ['order_detail', 8499],
  ]);
  expect(JSON.stringify(calls)).not.toContain('POLYLINE');
});
it('does not release a file if a normalized audit insert fails', async () => {
  const { query, run } = setup();
  const normal = query.getMockImplementation()!;
  query.mockImplementation(async (sql, args) => {
    if (sql.includes('audit_log_related_entity')) throw Error('relation failed');
    return normal(sql, args);
  });
  await expect(run()).rejects.toThrow('relation failed');
});
it('rejects invalid input and unassigned illustrations', async () => {
  for (const target of [{ key: 0 }, { key: -1, recipe }, { ...request.target, items: [] }])
    expect(exportDrawing.safeParse({ ...request, target }).success).toBe(false);
  const { run, preview } = setup();
  await expect(run({ ...user, permissions: [] })).rejects.toMatchObject({ statusCode: 403 });
  expect(preview).not.toHaveBeenCalled();
  const data = { orders: [{ ...source.orders[0], details: [{ ...row, bindings: [] }] }] };
  vi.mocked(sheetSource).mockResolvedValueOnce(data as unknown as NonNullable<Awaited<ReturnType<typeof sheetSource>>>);
  await expect(
    sheetExport(
      {} as DatabaseService,
      {} as CadClient,
      user,
      exportDrawing.parse({
        ...request,
        sourceHash: cadDigest(data),
        orderIds: [11],
        target: { key: row.id },
      }),
      'test'
    )
  ).rejects.toMatchObject({ code: 'CAD_DRAWING_ASSIGNMENT' });
});
it.each(['revoked', 'version', 'source', 'missing'])('fails closed after a preview when %s', async (failure) => {
  const { run, preview, query, snapshot } = setup();
  if (failure === 'revoked') snapshot.permissions = [];
  if (failure === 'version') snapshot.version++;
  if (failure === 'source')
    vi.mocked(sheetSource)
      .mockResolvedValueOnce(source as never)
      .mockResolvedValueOnce(null);
  if (failure === 'missing') preview.mockResolvedValue({ items: [] });
  await expect(run()).rejects.toThrow();
  expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO audit_log'))).toBe(false);
});
it('uses all mixed card items, even if filtered, and blocks local comparisons on part or sheet', () => {
  const script = readFileSync(join(__dirname, '../../../../src/pages/cad/sheets/studio.js'), 'utf8');
  const a = [{ k: 7, row: 44 }],
    parts = [
      { k: 7, row: -1 },
      { k: 7, row: 22 },
    ];
  const p = {
    w: 2070,
    h: 2800,
    items: [
      { i: 1, x: 16, y: 20, r: true },
      { i: 0, x: 500, y: 82 },
    ],
  };
  const postMessage = vi.fn(),
    show = vi.fn();
  const run = runInNewContext(
    script.slice(script.indexOf('function getDrawing('), script.indexOf('function pageMenu(')) + '\ngetDrawing',
    {
      input: { canExport: true },
      listRefs: [{ p, b: { parts } }],
      a,
      book: { parts, pages: [p] },
      port: { postMessage },
      show,
      id: () => '',
    }
  );
  run('card', 0, 'tools');
  expect(postMessage.mock.calls[0][0].options.target.items).toEqual([
    { key: 22, x: 16, y: 20, r: true },
    { key: -1, x: 500, y: 82, r: false },
  ]);
  parts[1].k = 1;
  run('card', 0, 'svg');
  run('page', 0, 'tools'); // active original has no local overrides
  a[0].k = 0;
  run('part', 0, 'flat');
  expect(show).toHaveBeenCalledTimes(3);
  expect(postMessage).toHaveBeenCalledOnce();
});
