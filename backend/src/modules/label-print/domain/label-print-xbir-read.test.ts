import { describe, expect, it } from 'vitest';
import { isXbirRead, parseXbirRead } from './label-print-xbir-read';

const ID = '184862CD-D296-48A9-BB91-69B18439D02A';
const SHA = 'AB'.repeat(32);
const sheet = (labelNos: number[], extra: Record<string, unknown> = {}) => ({ fileName: 'a.xbir', sha256: SHA, modifiedAt: '2026-12-28T10:00:00+05:00', labelNos, ...extra });
const read = (extra: Record<string, unknown> = {}) => ({
  type: 'xbir_read', eventId: ID, occurredAt: '2026-12-29T01:00:00.123Z', orderFolder: '1811',
  maps: [{ mapFolder: 'ЛДСП-16-белый-1', xbir: sheet([3, 1, 2]) }, { mapFolder: 'ХДФ-3', xbir: null }, { mapFolder: 'МДФ' }], ...extra,
});
const range = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

describe('xbir_read: a snapshot of an order folder', () => {
  it('is normalised: lower-case hash, sorted labels, UTC time, no file is null', () => {
    const parsed = parseXbirRead(read());
    expect(parsed).toMatchObject({ ok: true, read: {
      eventId: ID.toLowerCase(), occurredAt: new Date('2026-12-29T01:00:00.123Z'), orderFolder: '1811',
      maps: [
        { mapFolder: 'ЛДСП-16-белый-1', xbir: { fileName: 'a.xbir', sha256: SHA.toLowerCase(), modifiedAt: '2026-12-28T05:00:00.000Z', labelNos: [1, 2, 3] } },
        { mapFolder: 'ХДФ-3', xbir: null }, { mapFolder: 'МДФ', xbir: null },
      ],
    } });
    expect(isXbirRead(read())).toBe(true);
    expect(isXbirRead({ type: 'label_printed' })).toBe(false);
    expect(isXbirRead(null)).toBe(false);
  });

  it('accepts an empty folder, missing names and times, and the limits themselves', () => {
    expect(parseXbirRead(read({ maps: [] })).ok).toBe(true);
    expect(parseXbirRead(read({ maps: [{ mapFolder: 'A', xbir: sheet([1], { fileName: null, modifiedAt: null }) }] })).ok).toBe(true);
    expect(parseXbirRead(read({ maps: range(500).map((index) => ({ mapFolder: `M${index}` })) })).ok).toBe(true);
    expect(parseXbirRead(read({ maps: range(4).map((index) => ({ mapFolder: `M${index}`, xbir: sheet(range(5000)) })) })).ok).toBe(true);
  });

  it.each([
    ['a repeated map', { maps: [{ mapFolder: 'A' }, { mapFolder: 'A' }] }],
    ['a repeated label', { maps: [{ mapFolder: 'A', xbir: sheet([1, 1]) }] }],
    ['no labels', { maps: [{ mapFolder: 'A', xbir: sheet([]) }] }],
    ['a label that is not a number of a label', { maps: [{ mapFolder: 'A', xbir: sheet([0]) }] }],
    ['a bad hash', { maps: [{ mapFolder: 'A', xbir: sheet([1], { sha256: 'x' }) }] }],
    ['a time without a zone', { occurredAt: '2026-12-29T01:00:00' }],
    ['no maps', { maps: undefined }],
    ['an empty folder name', { orderFolder: '' }],
    ['a folder name too long', { orderFolder: 'a'.repeat(401) }],
    ['a map name too long', { maps: [{ mapFolder: 'a'.repeat(401) }] }],
    ['a zero character inside the maps', { maps: [{ mapFolder: 'A\u0000' }] }],
    ['501 maps', { maps: range(501).map((index) => ({ mapFolder: `M${index}` })) }],
    ['5001 labels of a map', { maps: [{ mapFolder: 'A', xbir: sheet(range(5001)) }] }],
    ['20 001 labels', { maps: [...range(4).map((index) => ({ mapFolder: `M${index}`, xbir: sheet(range(5000)) })), { mapFolder: 'X', xbir: sheet([1]) }] }],
  ])('refuses %s and names the event', (_, extra) => {
    expect(parseXbirRead(read(extra))).toMatchObject({ ok: false, eventId: ID.toLowerCase() });
  });
});
