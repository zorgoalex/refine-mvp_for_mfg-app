import { it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { DatabaseService } from '../../database/database.service';
import type { CurrentUser } from '../../permissions/current-user';
import type { CadClient } from './cad-client';
import { sheetStateSchema, type SheetSource } from '../../shared/cad-sheets';
import { CadSheetService } from './cad-sheet.service';
import { validateSheets } from './cad-sheet-source';

const user = { permissions: ['cad.view', 'cad.edit', 'orders.view', 'cut.view'] } as CurrentUser;
it('requires each permission before reading sheets', async () => {
  const query = vi.fn();
  const service = new CadSheetService({ query } as unknown as DatabaseService, {} as CadClient, true);
  for (const omit of user.permissions)
    await expect(
      service.list({ ...user, permissions: user.permissions.filter((p) => p !== omit) }, 1)
    ).rejects.toMatchObject({
      statusCode: 403,
    });
  expect(query).not.toHaveBeenCalled();
});
it('packs across sheets, honours stock and grain, and only persists positions', () => {
  const script = readFileSync(join(__dirname, '../../../../src/pages/cad/sheets/studio.js'), 'utf8');
  const options = {
    kerf_mm: 6.5,
    spacing_mm: 0,
    trim_mm: { left: 10.0004, right: 10, top: 10, bottom: 10 },
    layout_mode: 'guillotine',
    objective: 'min_waste',
  };
  const details = Array.from({ length: 24 }, (_, i) => ({
    id: i + 1,
    pos: i + 1,
    n: 1,
    w: 600,
    h: 800,
    t: 16,
    stock: i === 0 ? 2 : 1,
    material: 'МДФ 16',
    film: '',
    edge: '',
    locked: true,
  }));
  const source = {
    orders: [{ name: 'Тест', details }],
    profiles: [{ name: 'Тест', params: options }],
  } as unknown as SheetSource;
  const window = { studioInput: { ...source, geometry: {} }, studioPort: { postMessage: vi.fn() } };
  const fragment = (from: string, to: string) =>
    script.slice(script.indexOf(from), script.indexOf(to, script.indexOf(from) + 1));
  const setup = [
    'const copy=structuredClone,esc=String,groupsOf=b=>b.groups||[],orderCount=1;',
    fragment('const films', 'function finish('),
    fragment('function finish(', 'function equalFinish('),
    fragment('function box(i,', 'function optionsBar('),
    fragment('function valid(', 'function cfg('),
    fragment('function arrange(', 'function pack('),
    'const book=db.docs[0].vs[1],a=book.parts,cfg=baseConfig;book.pages=[];book.serial=0;book.cfg=cfg;',
    fragment('function fresh(', 'function init('),
    'const landscape={...cfg,w:2800,h:2070,b:1050,right:1050};book.cfg=landscape;book.pages.push(fresh("work",book.cfg));',
    'const packed=arrange({...cfg,ids:a.map((_,i)=>i)});for(let s=0;s<packed.sheetTotal;s++)book.pages.push(fresh("sheet",cfg,packed.items.filter(o=>o.s===s)));draft()',
  ].join('\n');
  const document = { body: { classList: { toggle: vi.fn() } }, addEventListener: vi.fn() };
  const state = sheetStateSchema.parse(runInNewContext(setup, { window, document, structuredClone }));
  expect(validateSheets(state, source).placements).toBe(24);
  const [work, ...pages] = state.docs[0].vs[0].pages;
  expect(work).toMatchObject({ kind: 'work', w: 2800, h: 2070, b: 1050, right: 1050 });
  expect(pages.length).toBeGreaterThan(2);
  expect(pages.flatMap((p) => p.items).every((o) => !o.r)).toBe(true);
  expect(pages[0].items).toHaveLength(1);
  expect(pages[0].items[0].x).toBeCloseTo(10.0004, 6);
  const first = pages[0].items[0];
  expect(sheetStateSchema.safeParse({ ...state, source }).success).toBe(false);
  pages[0].items.push(pages[1].items[0]);
  expect(() => validateSheets(state, source)).toThrow();
  pages[0].items[1] = first;
  expect(() => validateSheets(state, source)).toThrow();
});

it('rejects a second 501-piece selection atomically and respects a divergent working copy on row drop', () => {
  const script = readFileSync(join(__dirname, '../../../../src/pages/cad/sheets/studio.js'), 'utf8');
  const section = (start: string, end: string) =>
    script.slice(script.indexOf(start), script.indexOf(end, script.indexOf(start)));
  const test = [
    section('function changeSelection(', 'function checkJob('),
    section('function sameWorkingPart(', 'function previewJob44('),
    `let version=1,listSelection=new Set();
     const localKey=i=>[0,version,i].join(':'), ids=Array.from({length:501},(_,i)=>i);
     changeSelection(ids,true);
     version=2;
     changeSelection(ids,true);
     const selected=listSelection.size;
     changeSelection(ids.slice(0,499),true);
     const to={j:1,b:{parts:[{t:18}]}};
     const result=jobInput44(to,['0:1:0']);
     [selected,listSelection.size,result.os[0].t,result.os[0].i,to.b.parts[0].t]`,
  ].join('\n');
  const toast = vi.fn();
  expect(
    runInNewContext(test, {
      toast,
      remapGroups: vi.fn(),
      memberGroup: vi.fn(),
      instance: () => '0:1:0',
      sourcePart: () => ({ t: 16, w: 100, h: 200 }),
      same: (x: { t: number }, y: { t: number }) => x.t === y.t,
      material: ({ t }: { t: number }) => ({ t }),
    })
  ).toEqual([501, 1000, 16, 1, 18]);
  expect(toast).toHaveBeenCalledOnce();
});

it.each([false, true])('rotates margins together with page and defaults, populated=%s', (filled) => {
  const script = readFileSync(join(__dirname, '../../../../src/pages/cad/sheets/studio.js'), 'utf8');
  const config = { w: 600, h: 1200, b: 10, right: 20, top: 300, bottom: 300, g: 6, swapped: false };
  const pg = { ...config, items: filled ? [{ x: 10, y: 300, w: 100, h: 200, r: false }] : [] };
  const original = structuredClone(pg);
  const book = { cfg: { ...config } };
  const orient = runInNewContext(
    script.slice(script.indexOf('function orientSheet('), script.indexOf('// Stock identity')) + '\norientSheet',
    {
      pg,
      book,
      cfg: () => pg,
      params: () => ({ ...book.cfg }),
      listMode: false,
      sheetPage: () => true,
      pending: null,
      record: vi.fn(),
      persist: vi.fn(),
      fit: vi.fn(),
      render: vi.fn(),
    }
  );
  orient('h');
  expect(book.cfg).toMatchObject({ w: 1200, h: 600, b: 300, right: 300, top: 10, bottom: 20 });
  expect(pg).toMatchObject(book.cfg);
  if (filled) expect(pg.items[0]).toMatchObject({ x: 700, y: 10, w: 200, h: 100, r: true });
  orient('v');
  expect(pg).toEqual(original);
  expect(book.cfg).toEqual(config);
});
