import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { resolveDrawings, withoutBindings, hasBindings } from './cad-bindings';
import { bindSheet, type SheetSource, type SheetLayer } from './cad-sheets';

const layer = (level: SheetLayer['level'], ordinal = 0): SheetLayer => ({
  level,
  ordinal,
  revision: 1,
  title: level,
  recipe: { code: level, version: '1', parameters: {} },
});
it('keeps archive local to the row, handles reset, duplicate order names and individual copies', () => {
  const bindings = [
    layer('base'),
    layer('material'),
    layer('size'),
    layer('archive'),
    layer('position'),
    layer('instance', 2),
  ];
  const source = {
    orders: [
      { name: 'A', details: [{ id: 10, n: 2, bindings }] },
      {
        name: 'A',
        details: [
          { id: 11, n: 2, bindings: [layer('instance', 1)] },
          { id: 12, n: 4 },
        ],
      },
    ],
  } as unknown as SheetSource;
  const read = () => resolveDrawings(source).drawings.map((x) => x.row.recipe?.code);
  expect(resolveDrawings(source).keys).toEqual({ 10: [-1, -2], 11: [-3, -4], 12: [12] });
  expect(read()).toEqual(['position', 'instance', 'instance', undefined, undefined]);
  bindings[4].recipe = null;
  expect(read()[0]).toBe('archive');
  expect(hasBindings(withoutBindings(source))).toBe(false);
  expect(hasBindings(source)).toBe(true);
  expect(resolveDrawings(withoutBindings(source)).keys).toEqual({ 10: [10], 11: [11], 12: [12] });
});
it('rejects arbitrary recipes and client archive overrides', () => {
  const valid = {
    level: 'base',
    ordinal: 0,
    orderId: 1,
    detailId: 2,
    sourceHash: 'a'.repeat(64),
    choice: { kind: 'catalog', code: 'test', version: '1', snapshot: 'x' },
  };
  expect(bindSheet.safeParse(valid).success).toBe(true);
  expect(bindSheet.safeParse({ ...valid, level: 'archive' }).success).toBe(false);
  expect(bindSheet.safeParse({ ...valid, choice: { ...valid.choice, parameters: { x: 1 } } }).success).toBe(false);
});
it('isolates filters per panel, drops missing names and avoids injecting names as HTML attributes', () => {
  const script = readFileSync(join(__dirname, '../../../src/pages/cad/sheets/studio.js'), 'utf8');
  const fragment = script.slice(script.indexOf('const millValues'), script.indexOf('function tree()'));
  const out = runInNewContext(`const a=['Модерн','Рамка &amp; паз','Без фрезеровки'],name=x=>x,opt=(i,n)=>i+':'+n;
 ${fragment}
 millOptions('jobs');millFilters.jobs='=Рамка &amp; паз';
 const exact=a.filter(x=>millMatch(millFilters.jobs,x));
 const milled=a.filter(x=>millMatch('mill',x));
 const modern=a.filter(x=>millMatch('modern',x));
 a.splice(1,1);millOptions('cad');const before=millFilters.jobs;millOptions('jobs');
 [exact,milled,modern,before,millFilters.jobs]`);
  expect(out).toEqual([['Рамка &amp; паз'], ['Рамка &amp; паз'], ['Модерн'], '=Рамка &amp; паз', '']);
});
