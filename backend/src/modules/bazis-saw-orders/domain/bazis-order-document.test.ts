import { readFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  BazisChecksumMismatch, BazisOrderInvalid, normalizeSeries, parseBazisOrder, parseOrderNumber, sha256Hex,
  unpackRevisionBody,
xbirFilesOf, xbirFilesOfStoredBody,
} from './bazis-order-document';

const doc = (overrides: Record<string, unknown> = {}, header: Record<string, unknown> = {}) => Buffer.from(JSON.stringify({
  schema: 'bazis-order/v1', orderKey: '9799-Кашемир',
  header: { bazisOrderNumber: '9799 Кашемир', orderNumberBase: '9799', orderNumberSuffix: 'Кашемир',
    partFingerprint: 'a'.repeat(64), ...header },
  materials: [{ materialKey: 'Кашемир-ЛДСП-2750-1830-16мм-2', name: 'Кашемир ЛДСП', thickness: 16, sheetsUsed: 3 }],
  totals: { materialCount: 1, sheetCount: 3 }, parts: [{ id: 'x' }], ...overrides,
}));

describe('order number of a Bazis folder', () => {
  it('cuts the series and the number the way the 1C match needs them', () => {
    expect(parseOrderNumber({ orderKey: '9799-Кашемир' })).toEqual({ prefix: '', value: 9799 });
    expect(parseOrderNumber({ orderKey: 'БР-121-18мм-' })).toEqual({ prefix: 'бр', value: 121 });
    expect(parseOrderNumber({ orderKey: '1740-1' })).toEqual({ prefix: '', value: 1740 });
    expect(parseOrderNumber({ orderKey: 'x', base: 'БР-121' })).toEqual({ prefix: 'бр', value: 121 });
    expect(parseOrderNumber({ orderKey: 'без-номера' })).toEqual({ prefix: '', value: null });
  });

  it('prefers the header fields of the newer agent', () => {
    expect(parseOrderNumber({ orderKey: '9799-Кашемир', prefix: 'БР', digits: '125' })).toEqual({ prefix: 'бр', value: 125 });
    expect(parseOrderNumber({ orderKey: '9799-Кашемир', prefix: null, digits: null })).toEqual({ prefix: '', value: 9799 });
  });

  it('normalizes a series like the series of a 1C number', () => {
    expect(normalizeSeries('М Рас-')).toBe('мрас');
    expect(normalizeSeries('Распил ')).toBe('распил');
  });
});

describe('revision body', () => {
  it('accepts a body whose two checksums match', () => {
    const json = doc();
    const body = gzipSync(json);
    const out = unpackRevisionBody(body, { contentSha256: sha256Hex(body), revisionHash: sha256Hex(json).toUpperCase() });
    expect(out.json.equals(json)).toBe(true);
    expect(out.revisionHash).toBe(sha256Hex(json));
  });

  it('refuses a damaged body as a checksum mismatch, which the agent retries', () => {
    const json = doc();
    const body = gzipSync(json);
    expect(() => unpackRevisionBody(body, { contentSha256: 'f'.repeat(64), revisionHash: sha256Hex(json) }))
      .toThrow(BazisChecksumMismatch);
    expect(() => unpackRevisionBody(body, { contentSha256: sha256Hex(body), revisionHash: 'f'.repeat(64) }))
      .toThrow(BazisChecksumMismatch);
    const notGzip = Buffer.from('plain');
    expect(() => unpackRevisionBody(notGzip, { contentSha256: sha256Hex(notGzip), revisionHash: 'f'.repeat(64) }))
      .toThrow(BazisChecksumMismatch);
  });

  it('stops unpacking at the limit: a small body cannot become gigabytes', () => {
    const bomb = gzipSync(Buffer.alloc(70 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(() => unpackRevisionBody(bomb, { contentSha256: sha256Hex(bomb), revisionHash: 'f'.repeat(64) }))
      .toThrow(BazisOrderInvalid);
  });
});

describe('order document', () => {
  it('reads the number, the materials and the fingerprint and keeps unknown fields out of the way', () => {
    const order = parseBazisOrder(doc(), '9799-Кашемир');
    expect(order).toMatchObject({ orderKey: '9799-Кашемир', numberPrefix: '', numberValue: 9799,
      bazisOrderNumber: '9799 Кашемир', partFingerprint: 'a'.repeat(64), filesModifiedMin: null });
    expect(order.materials).toHaveLength(1);
    expect(order.totals).toEqual({ materialCount: 1, sheetCount: 3 });
  });

  it('takes the order date from the file times when the agent sends them', () => {
    const order = parseBazisOrder(doc({}, { sourceFilesModifiedMinUtc: '2026-11-18T09:12:40+00:00' }), '9799-Кашемир');
    expect(order.filesModifiedMin?.toISOString()).toBe('2026-11-18T09:12:40.000Z');
    expect(parseBazisOrder(doc({}, { sourceFilesModifiedMinUtc: 'вчера' }), '9799-Кашемир').filesModifiedMin).toBeNull();
  });

  it('refuses a document of another order, of another schema or with a repeated material folder', () => {
    expect(() => parseBazisOrder(doc(), '9799-ХДФ')).toThrow(BazisOrderInvalid);
    expect(() => parseBazisOrder(doc({ schema: 'bazis-order/v2' }), '9799-Кашемир')).toThrow(BazisOrderInvalid);
    expect(() => parseBazisOrder(doc({ materials: [{ materialKey: 'm' }, { materialKey: 'm' }] }), '9799-Кашемир'))
      .toThrow(BazisOrderInvalid);
    expect(() => parseBazisOrder(Buffer.from('{'), '9799-Кашемир')).toThrow(BazisOrderInvalid);
    try {
      parseBazisOrder(doc({ materials: 'нет' }), '9799-Кашемир');
    } catch (error) {
      expect((error as BazisOrderInvalid).fields).toContain('materials');
    }
  });

  const example = '/home/ovhtest/projects/erp_dev/spec_erp/plans/bazis-saw-orders/contract-from-bazis-agent-20261130/bazis-order-example-1772.json';
  it.skipIf(!existsSync(example))('reads the real example document of the agent (order 1772)', () => {
    const order = parseBazisOrder(readFileSync(example), '1772');
    expect(order).toMatchObject({ numberPrefix: '', numberValue: 1772, bazisOrderNumber: '1772' });
    expect(order.materials[0]).toMatchObject({ article: 'ТМ-Ш-1158', thickness: 16, sheetsUsed: 1 });
    expect(order.partFingerprint).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('cutting files of a folder', () => {
  const H = (digit: string) => digit.repeat(64);
  const materials = [
    { materialKey: 'ЛДСП-Белый-3' },
    { materialKey: 'Дуб-2/Новый$16', cuttingVariant: { folder: 'Дуб-2', sourceFile: 'Дуб-2/Новый$16.xbir' } },
    { materialKey: 'Дуб-2/Новый16', cuttingVariant: { folder: 'Дуб-2', sourceFile: 'Новый16.xbir' } },
  ];

  it('takes the .xbir files with their hashes and the material each belongs to', () => {
    expect(xbirFilesOf([
      { relativePath: 'ЛДСП-Белый-3/1772-ЛДСП.xbir', size: 1, sha256: H('A') },
      { relativePath: 'ЛДСП-Белый-3/1772-ЛДСП.xml', sha256: H('b') },
      { relativePath: 'Дуб-2\\Новый$16.xbir', sha256: H('c') },
      { relativePath: '/дуб-2/новый16.XBIR', sha256: H('d') },
      { relativePath: 'Чужая/файл.xbir', sha256: H('e') },
    ], materials)).toEqual([
      { relativePath: 'ЛДСП-Белый-3/1772-ЛДСП.xbir', sha256: H('a'), materialKey: 'ЛДСП-Белый-3', partLabels: [] },
      { relativePath: 'Дуб-2/Новый$16.xbir', sha256: H('c'), materialKey: 'Дуб-2/Новый$16', partLabels: [] },
      { relativePath: 'дуб-2/новый16.XBIR', sha256: H('d'), materialKey: 'Дуб-2/Новый16', partLabels: [] },
      { relativePath: 'Чужая/файл.xbir', sha256: H('e'), materialKey: null, partLabels: [] },
    ]);
  });

  it('gives every file the label numbers of the parts of its material, without the offcuts', async () => {
    const parts = [
      { materialKey: 'ЛДСП-Белый-3', placements: [{ label: 3 }, { label: 1 }, { label: 3 }] },
      { materialKey: 'ЛДСП-Белый-3', placements: [{ label: 5 }, { label: '6' }, { label: 0 }, { label: 2.5 }, null, {}] },
      { materialKey: 'Дуб-2/Новый$16', placements: [{ label: 1 }] },
      { materialKey: 'Чужая', placements: [{ label: 9 }] },
      { materialKey: 7, placements: [{ label: 9 }] }, { materialKey: 'Другая', placements: 'нет' }, null,
    ];
    const files = [
      { relativePath: 'ЛДСП-Белый-3/a.xbir', sha256: H('a') }, { relativePath: 'Дуб-2/Новый$16.xbir', sha256: H('c') },
      { relativePath: 'Дуб-2/Новый16.xbir', sha256: H('d') }, { relativePath: 'Чужая/файл.xbir', sha256: H('e') }];
    expect(xbirFilesOf(files, materials, parts).map((file) => file.partLabels)).toEqual([[1, 3, 5], [1], [], []]);
    expect(xbirFilesOf(files, materials, 'нет').map((file) => file.partLabels)).toEqual([[], [], [], []]);
    expect((await xbirFilesOfStoredBody(gzipSync(Buffer.from(JSON.stringify({ sourceFiles: files, materials, parts })))))[0]!.partLabels)
      .toEqual([1, 3, 5]);
    // A part with fewer numbers than pieces (or with none) makes the whole material unknown: label 4, the second
    // piece of part B, would otherwise be taken for an offcut.
    const partA = { materialKey: 'ЛДСП-Белый-3', quantity: 1, placements: [{ label: 1 }, { label: 2 }] };
    const partB = (labels: number[]) => ({ materialKey: 'ЛДСП-Белый-3', quantity: 2, placements: labels.map((label) => ({ label })) });
    expect(xbirFilesOf(files, materials, [partA, partB([3])])[0]!.partLabels).toEqual([]);
    expect(xbirFilesOf(files, materials, [partB([3]), partA])[0]!.partLabels).toEqual([]);
    expect(xbirFilesOf(files, materials, [partA, partB([3, 4])])[0]!.partLabels).toEqual([1, 2, 3, 4]);
    expect(xbirFilesOf(files, materials, [partA, { materialKey: 'ЛДСП-Белый-3', quantity: 1 }])[0]!.partLabels).toEqual([]);
    expect(xbirFilesOf(files, materials, [partA, { materialKey: 'Дуб-2/Новый$16' }]).map((file) => file.partLabels)).toEqual([[1, 2], [], [], []]);
    // The limit: 20 000 numbers are kept whole, one more — none at all (never a cut list).
    const many = (count: number) => [{ materialKey: 'ЛДСП-Белый-3', placements: Array.from({ length: count }, (_, index) => ({ label: index + 1 })) }];
    expect(xbirFilesOf(files, materials, many(20_000))[0]!.partLabels).toHaveLength(20_000);
    expect(xbirFilesOf(files, materials, many(20_001))[0]!.partLabels).toEqual([]);
  });

  it('skips what cannot be read and never fails on a document of another shape', async () => {
    expect(xbirFilesOf(undefined, materials)).toEqual([]);
    expect(xbirFilesOf([null, 5, { relativePath: 'a.xbir' }, { relativePath: 'a.xbir', sha256: 'short' }, { relativePath: 7, sha256: H('a') }], null)).toEqual([]);
    // A folder with several cuttings is not the folder of any one of them: only the named file belongs to a cutting.
    expect(xbirFilesOf([{ relativePath: 'Дуб-2/Старый.xbir', sha256: H('f') }], materials)).toEqual([
      { relativePath: 'Дуб-2/Старый.xbir', sha256: H('f'), materialKey: null, partLabels: [] }]);
    expect(await xbirFilesOfStoredBody(Buffer.from('not gzip'))).toEqual([]);
    expect(await xbirFilesOfStoredBody(gzipSync(Buffer.from(JSON.stringify({
      sourceFiles: [{ relativePath: 'ЛДСП-Белый-3/a.xbir', sha256: H('a') }], materials })))))
      .toEqual([{ relativePath: 'ЛДСП-Белый-3/a.xbir', sha256: H('a'), materialKey: 'ЛДСП-Белый-3', partLabels: [] }]);
  });
});
