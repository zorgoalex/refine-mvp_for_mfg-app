import { readFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  BazisChecksumMismatch, BazisOrderInvalid, normalizeSeries, parseBazisOrder, parseOrderNumber, sha256Hex,
  unpackRevisionBody,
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
