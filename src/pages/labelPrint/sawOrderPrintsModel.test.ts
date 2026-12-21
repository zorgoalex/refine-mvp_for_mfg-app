import { describe, expect, it } from 'vitest';
import type { SawOrderPrint } from '../../api/labelPrintApi';
import {
  cardSawn, cardSawnText, cutSetDetailsSawn, cutSetSawnSummary, isSawn, partSawn, dayPiecesText, isOffcut, partLabelsOf, partPieceLabels, pieceKey, printSheet, printSize, printsByDay, sawnOfLabels, sawnPieces,
  sawnReadiness, sawnState, sawnText,
} from './sawOrderPrintsModel';

const print = (eventId: string, occurredAt: string, extra: Partial<SawOrderPrint> = {}): SawOrderPrint => ({
  eventId, stationCode: 'KS828D-01', occurredAt, labelNo: 1, reprintNo: 0, partGuid: null, orderFolder: '1791-3', mapFolder: 'ЛДСП-3',
  materialKey: 'ЛДСП-3', materialName: 'ЛДСП Дуб', kind: 'counted', partName: 'Фронтальная', position: 'м4э1т.01.00.10', product: null,
  material: null, length: 60, width: 1014, thickness: 16, sheetNo: 1, mapNo: 1, ...extra,
});

describe('«Распилено» of a saw order', () => {
  it('writes «X из Y», a dash for an order without pieces, nothing without an answer', () => {
    expect(sawnText({ printedCount: 12, pieceCount: 40 })).toBe('12 из 40');
    expect(sawnText({ printedCount: 0, pieceCount: 0 })).toBe('—');
    expect(sawnText(undefined)).toBe('');
    expect(sawnState({ printedCount: 0, pieceCount: 40 })).toBe('none');
    expect(sawnState({ printedCount: 39, pieceCount: 40 })).toBe('part');
    expect(sawnState({ printedCount: 40, pieceCount: 40 })).toBe('all');
    expect(sawnState({ printedCount: 3, pieceCount: 0 })).toBe('part');
  });

  it('a piece is sawn at the first print of its label; prints that are not counted make no piece', () => {
    const pieces = sawnPieces([
      print('b', '2026-12-06T05:10:00.000Z', { labelNo: 2 }),
      print('a', '2026-12-06T05:00:00.000Z', { labelNo: 2 }),
      print('c', '2026-12-06T05:20:00.000Z', { labelNo: 3, kind: 'other_cutting' }),
      print('d', '2026-12-06T05:30:00.000Z', { labelNo: 4, kind: 'unconfirmed', materialKey: null }),
    ]);
    expect([...pieces]).toEqual([[pieceKey('ЛДСП-3', 2), '2026-12-06T05:00:00.000Z']]);
    expect(sawnOfLabels(pieces, 'ЛДСП-3', [1, 2, 2, null])).toEqual({ sawn: 1, lastAt: '2026-12-06T05:00:00.000Z' });
    expect(sawnOfLabels(pieces, 'Другой', [2])).toEqual({ sawn: 0, lastAt: null });
    expect(sawnOfLabels(pieces, null, [2])).toEqual({ sawn: 0, lastAt: null });
  });

  it('groups prints by day in the order of time and tells pieces from repeats and uncounted prints', () => {
    const days = printsByDay([
      print('e', '2026-12-07T06:00:00.000Z', { labelNo: 1 }),
      print('b', '2026-12-06T06:05:00.000Z', { labelNo: 2 }),
      print('a', '2026-12-06T06:00:00.000Z', { labelNo: 1 }),
      print('c', '2026-12-06T06:10:00.000Z', { labelNo: 9, kind: 'other_version', materialKey: null }),
      print('d', '2026-12-06T06:15:00.000Z', { labelNo: 5, reprintNo: 1 }),
    ]);
    expect(days.map((day) => [day.day, day.pieces, day.repeats, day.offcuts, day.uncounted])).toEqual([['2026-12-06', 3, 0, 0, 1], ['2026-12-07', 0, 1, 0, 0]]);
    expect(days[0]!.rows.map((row) => row.eventId)).toEqual(['a', 'b', 'c', 'd']);
    // The first print of label 5 never came: its reprint still makes the piece sawn once.
    expect(days[0]!.rows[3]!.repeat).toBe(false);
    expect(days[1]!.rows[0]!.repeat).toBe(true);
    expect([days[0]!.firstAt, days[0]!.lastAt]).toEqual(['2026-12-06T06:00:00.000Z', '2026-12-06T06:15:00.000Z']);
  });

  it('with the document of the order a label that is not a label of a part is an offcut, not a piece', () => {
    // Two cuttings of one folder carry the same label numbers: a label of one is never a label of the other.
    const labels = partLabelsOf([
      { materialKey: 'ЛДСП-3', quantity: 2, placements: [{ label: 1 }, { label: 2 }, { label: null }] },
      { materialKey: 'ЛДСП-3', quantity: 1, placements: [{ label: 4 }] },
      { materialKey: 'ЛДСП-3/старый', quantity: null, placements: [{ label: 3 }] },
      { materialKey: null, quantity: 1, placements: [{ label: 9 }] },
    ]);
    expect([...labels].map(([key, set]) => [key, [...set!]])).toEqual([['ЛДСП-3', [1, 2, 4]], ['ЛДСП-3/старый', [3]]]);
    const prints = [
      print('a', '2026-12-06T06:00:00.000Z', { labelNo: 1 }),
      print('b', '2026-12-06T06:01:00.000Z', { labelNo: 3 }), // label 3 of «ЛДСП-3» is an offcut: only the old cutting has a part 3
      print('c', '2026-12-06T06:02:00.000Z', { labelNo: 3 }),
      print('d', '2026-12-06T06:03:00.000Z', { labelNo: 3, kind: 'other_cutting', materialKey: 'ЛДСП-3/старый' }),
    ];
    expect(isOffcut(prints[1]!, labels)).toBe(true);
    expect(isOffcut(prints[1]!, null)).toBe(false);
    expect(isOffcut(prints[3]!, labels)).toBe(false);
    expect([...sawnPieces(prints, labels).keys()]).toEqual([pieceKey('ЛДСП-3', 1)]);
    expect(sawnPieces(prints).size).toBe(2);
    const pieces = sawnPieces(prints, labels);
    expect(sawnOfLabels(pieces, 'ЛДСП-3/старый', [3]).sawn).toBe(0);
    const [day] = printsByDay(prints, labels);
    expect([day!.pieces, day!.offcuts, day!.repeats, day!.uncounted]).toEqual([1, 1, 1, 1]);
    expect(day!.rows.map((row) => [row.offcut, row.repeat])).toEqual([[false, false], [true, false], [true, true], [false, false]]);
  });

  it('lays the prints over the parts only at one version of the order, with every print there; otherwise unknown, never zero', () => {
    const base = { orderId: 10, cardVersion: 7, documentVersion: 7, prints: { orderId: 10, orderVersion: 7, truncated: false }, loading: false, error: null };
    expect(sawnReadiness(base)).toBe('ready');
    // The request is still on its way or failed: the parts must not read «0 из N».
    expect(sawnReadiness({ ...base, prints: null, loading: true })).toBe('loading');
    expect(sawnReadiness({ ...base, prints: null })).toBe('loading');
    expect(sawnReadiness({ ...base, prints: null, error: 'HTTP 500' })).toBe('error');
    // A new cutting sheet arrived between the requests: labels of version 8 over parts of version 7.
    expect(sawnReadiness({ ...base, prints: { orderId: 10, orderVersion: 8, truncated: false } })).toBe('stale');
    expect(sawnReadiness({ ...base, documentVersion: 6 })).toBe('stale');
    expect(sawnReadiness({ ...base, documentVersion: null })).toBe('stale');
    expect(sawnReadiness({ ...base, cardVersion: 8, loading: true })).toBe('loading');
    // The prints of the order opened before.
    expect(sawnReadiness({ ...base, prints: { orderId: 9, orderVersion: 7, truncated: false } })).toBe('loading');
    // More prints than an answer carries: the print of a part may be among those cut off.
    expect(sawnReadiness({ ...base, prints: { orderId: 10, orderVersion: 7, truncated: true } })).toBe('partial');
  });

  it('does not call a label an offcut when the document lacks label numbers of the parts of its material', () => {
    expect(partPieceLabels({ quantity: 2, placements: [{ label: 1 }, { label: 2 }] }).complete).toBe(true);
    expect(partPieceLabels({ quantity: 2, placements: [{ label: 1 }, { label: null }] }).complete).toBe(false);
    expect(partPieceLabels({ quantity: 3, placements: [{ label: 1 }, { label: 1 }, { label: 2 }] }).complete).toBe(false);
    expect(partPieceLabels({ quantity: null, placements: [] }).complete).toBe(false);
    // «ХДФ»: one part has no placements at all; «МДФ»: fewer labels than pieces; «ЛДСП» is complete.
    const labels = partLabelsOf([
      { materialKey: 'ХДФ', quantity: 1, placements: [{ label: 1 }] },
      { materialKey: 'ХДФ', quantity: 2, placements: [] },
      { materialKey: 'МДФ', quantity: 2, placements: [{ label: 5 }] },
      { materialKey: 'ЛДСП', quantity: 1, placements: [{ label: 1 }] },
      { materialKey: 'ХДФ', quantity: 1, placements: [{ label: 7 }] },
    ]);
    expect([labels.get('ХДФ'), labels.get('МДФ'), [...labels.get('ЛДСП')!]]).toEqual([null, null, [1]]);
    const hdf = print('a', '2026-12-06T06:00:00.000Z', { labelNo: 3, materialKey: 'ХДФ' });
    const unknownMaterial = print('b', '2026-12-06T06:01:00.000Z', { labelNo: 3, materialKey: 'Нет в документе' });
    const offcut = print('c', '2026-12-06T06:02:00.000Z', { labelNo: 2, materialKey: 'ЛДСП' });
    const part = print('d', '2026-12-06T06:03:00.000Z', { labelNo: 1, materialKey: 'ЛДСП' });
    expect([hdf, unknownMaterial, offcut, part].map((one) => isOffcut(one, labels))).toEqual([false, false, true, false]);

    // Exact only when every material with a counted print has all its numbers, with every print in the answer.
    const answer = { pieceCount: 2, printedCount: 2, truncated: false };
    expect(cardSawn({ ...answer, prints: [offcut, part] }, labels)).toEqual({ pieceCount: 2, printedCount: 1, exact: true });
    expect(cardSawnText(cardSawn({ ...answer, prints: [offcut, part] }, labels))).toBe('1 из 2');
    // A part and an offcut printed, then reprints cut the answer off: the server number counts both labels.
    const cut = cardSawn({ ...answer, truncated: true, prints: [offcut, part] }, labels);
    expect(cut).toEqual({ pieceCount: 2, printedCount: 2, exact: false });
    expect(cardSawnText(cut)).toBe('≈ 2 из 2');
    // No document of the same version; numbers of the material unknown; the material is not in the document.
    expect(cardSawn({ ...answer, prints: [offcut, part] }, null).exact).toBe(false);
    expect(cardSawn({ ...answer, prints: [hdf, part] }, labels)).toEqual({ pieceCount: 2, printedCount: 2, exact: false });
    expect(cardSawn({ ...answer, prints: [unknownMaterial] }, labels).exact).toBe(false);
    // The header of a day says «распилено кусков» only of a confirmed count. With numbers unknown or no document
    // of the same version a part and an offcut of one day are two labels, not two sawn pieces.
    const [exactDay] = printsByDay([offcut, part], labels);
    expect(dayPiecesText(exactDay!, cardSawn({ ...answer, prints: [offcut, part] }, labels), false)).toBe('распилено кусков: 1');
    const [unknownDay] = printsByDay([hdf, part], labels);
    expect(unknownDay!.pieces).toBe(2);
    expect(dayPiecesText(unknownDay!, cardSawn({ ...answer, prints: [hdf, part] }, labels), false)).toBe('бирок (с остатками): 2');
    const [noDocumentDay] = printsByDay([offcut, part], null);
    expect(dayPiecesText(noDocumentDay!, cardSawn({ ...answer, prints: [offcut, part] }, null), false)).toBe('бирок (с остатками): 2');
    // Prints cut off inside a day: the day counts only what is shown.
    expect(dayPiecesText(exactDay!, cut, true)).toBe('бирок (в показанной части журнала): 1');
    // Prints that are not counted do not need numbers.
    expect(cardSawn({ ...answer, printedCount: 1, prints: [part, print('e', '2026-12-06T06:04:00.000Z', { kind: 'unconfirmed', materialKey: null })] }, labels).exact).toBe(true);
  });

  it('writes the size and the sheet with only what the utility sent', () => {
    expect(printSize({ length: 60, width: 1014, thickness: 16 })).toBe('60 × 1014 × 16');
    expect(printSize({ length: null, width: '5', thickness: undefined })).toBe('');
    expect(printSheet({ sheetNo: 2, mapNo: 1 })).toBe('лист 2, карта 1');
    expect(printSheet({ sheetNo: null, mapNo: null })).toBe('');
  });
});

describe('status «Распилено» of a position', () => {
  const at = '2026-12-10T05:00:00.000Z';
  const pieces = new Map([[pieceKey('МДФ', 1), at], [pieceKey('МДФ', 2), at], [pieceKey('ХДФ', 1), at]]);
  const part = (position: string, labels: (number | null)[], extra: Partial<{ materialKey: string; thickness: number | null; quantity: number }> = {}) => ({
    position, materialKey: extra.materialKey ?? 'МДФ', thickness: extra.thickness ?? 16, quantity: extra.quantity ?? labels.length,
    placements: labels.map((label) => ({ label })),
  });

  it('is set when the label of every piece is printed; unknown without label numbers', () => {
    expect(partSawn(part('1', [1, 2]), pieces)).toEqual({ pieces: 2, sawn: 2, lastAt: at });
    expect(isSawn(partSawn(part('1', [1, 2]), pieces))).toBe(true);
    expect(isSawn(partSawn(part('1', [1, 3]), pieces))).toBe(false);
    expect(partSawn(part('1', [1, null]), pieces)).toBeNull();
    expect(partSawn(part('1', [1], { quantity: 2 }), pieces)).toBeNull();
    expect(isSawn(null)).toBe(false);
  });

  it('finds the part of a set position by its QR code and thickness; the folder where more is sawn wins', () => {
    const mdf = { parts: [part('3132.8', [1, 2]), part('3132.9', [3])], pieces };
    const again = { parts: [part('3132.9', [1]), part('3132.8', [7, 8])], pieces };
    const hdf = { parts: [part('3132.8', [1], { materialKey: 'ХДФ', thickness: 3 })], pieces };
    const result = cutSetDetailsSawn([
      { id: 1, key: '3132.8', thickness: 16 },
      { id: 2, key: ' 3132.9 ', thickness: 16 },
      { id: 3, key: '3132.8', thickness: 3 },
      { id: 4, key: '3132.10', thickness: 16 },
      { id: 5, key: '', thickness: 16 },
    ], [mdf, again, hdf]);
    expect(result.get(1)).toEqual({ pieces: 2, sawn: 2, lastAt: at });
    expect(result.get(2)).toEqual({ pieces: 1, sawn: 1, lastAt: at });
    expect(result.get(3)).toEqual({ pieces: 1, sawn: 1, lastAt: at });
    expect(result.has(4)).toBe(false);
    expect(result.has(5)).toBe(false);
  });

  it('without a saw order counts the different labels of the folders of the set for the only position of their QR code and thickness', () => {
    const label = (position: string | null, labelNo: number | null, extra: Partial<{ thickness: number | null; mapFolder: string; occurredAt: string }> = {}) => ({
      orderFolder: 'БР-146-ХДФ', mapFolder: extra.mapFolder ?? 'ХДФ-2800-2070-3мм-черновой-3', labelNo, position,
      thickness: extra.thickness === undefined ? 3 : extra.thickness, occurredAt: extra.occurredAt ?? at,
    });
    const later = '2026-12-10T06:00:00.000Z';
    const labels = [
      label('3291.3', 44), label('3291.3', 44, { occurredAt: later }), // a reprint is the same label
      label('3291.4', 45), label('3291.4', 46, { mapFolder: 'ХДФ-2800-2070-3мм-черновой-4' }), label('3291.4', 47),
      label('3291.5', 53, { thickness: 16 }), label('3291.6', null), label(null, 48), label('3291.8', 49, { thickness: null }),
      label('3291.9', 50), label('3132.8', 51, { thickness: null }), label('3291.7', 52),
    ];
    const sawOrder = { parts: [part('3291.9', [1])], pieces };
    const result = cutSetDetailsSawn([
      { id: 1, key: '3291.3 ', thickness: 3, quantity: 2 },
      { id: 3, key: '3291.4', thickness: 3, quantity: 2 },
      { id: 4, key: '3291.5', thickness: 3, quantity: 1 },
      { id: 5, key: '3291.6', thickness: 3, quantity: 1 },
      { id: 6, key: '3291.8', thickness: 3, quantity: 1 },
      { id: 7, key: '3291.9', thickness: 16, quantity: 5 },
      { id: 8, key: '3291.7', thickness: 3, quantity: 0 },
      // One QR code, two thicknesses: a label without thickness is of neither.
      { id: 9, key: '3132.8', thickness: 3, quantity: 1 },
      { id: 10, key: '3132.8', thickness: 16, quantity: 1 },
    ], [sawOrder], labels);
    expect(result.get(1)).toEqual({ pieces: 2, sawn: 1, lastAt: later });
    expect(isSawn(result.get(1))).toBe(false);
    // Three different labels for two pieces: never more than the pieces.
    expect(result.get(3)).toEqual({ pieces: 2, sawn: 2, lastAt: at });
    expect(isSawn(result.get(3))).toBe(true);
    expect(result.has(4)).toBe(false);
    expect(result.has(5)).toBe(false);
    expect(result.get(6)).toEqual({ pieces: 1, sawn: 1, lastAt: at });
    // The saw order tells about the position: its pieces, not the quantity of the set nor the labels.
    expect(result.get(7)).toEqual({ pieces: 1, sawn: 1, lastAt: at });
    expect(result.has(8)).toBe(false);
    expect(result.has(9)).toBe(false);
    expect(result.has(10)).toBe(false);
  });

  it('a label of a QR code two positions of the same thickness share goes to neither', () => {
    const one = { orderFolder: 'БР-146-ХДФ', mapFolder: 'карта', labelNo: 1, position: '3291.3', thickness: 3, occurredAt: at };
    const result = cutSetDetailsSawn([{ id: 1, key: '3291.3', thickness: 3, quantity: 1 }, { id: 2, key: '3291.3', thickness: null, quantity: 1 }], [], [one]);
    expect(result.size).toBe(0);
    // A label without thickness of a QR code of two thicknesses goes to neither, even when a saw order tells about one.
    const sawOrder = { parts: [part('3132.8', [9])], pieces };
    const noThickness = { ...one, position: '3132.8', thickness: null };
    const told = cutSetDetailsSawn([{ id: 3, key: '3132.8', thickness: 3, quantity: 1 }, { id: 4, key: '3132.8', thickness: 16, quantity: 1 }], [sawOrder], [noThickness]);
    expect(told.get(4)).toEqual({ pieces: 1, sawn: 0, lastAt: null });
    expect(told.has(3)).toBe(false);
    // A part of a saw order without label numbers (progress unknown), or of a cutting not in force: still not by labels.
    const unknown = { parts: [part('3291.3', [null], { thickness: 3 })], pieces };
    const inactive = { parts: [], pieces, known: [{ position: '3291.3', thickness: 3 }] };
    for (const order of [unknown, inactive]) {
      expect(cutSetDetailsSawn([{ id: 1, key: '3291.3', thickness: 3, quantity: 1 }], [order], [one]).size).toBe(0);
    }
    // One label (folder, map, number) whose prints name two positions counts for neither.
    const twice = [one, { ...one, position: '3291.4' }];
    expect(cutSetDetailsSawn([{ id: 1, key: '3291.3', thickness: 3, quantity: 1 }, { id: 2, key: '3291.4', thickness: 3, quantity: 1 }], [], twice).size).toBe(0);
  });
});

describe('cutSetSawnSummary', () => {
  it('sums quantities of the set and the sawn pieces, capping a position at its quantity', () => {
    const byDetail = new Map([
      [1, { pieces: 4, sawn: 4, lastAt: '2026-12-20T10:00:00.000Z' }],
      [2, { pieces: 6, sawn: 2, lastAt: '2026-12-21T09:00:00.000Z' }],
      [3, { pieces: 2, sawn: 5, lastAt: null }],
    ]);
    const summary = cutSetSawnSummary([
      { id: 1, quantity: 4 }, { id: 2, quantity: 6 }, { id: 3, quantity: 2 }, { id: 4, quantity: 3 }, { id: 5, quantity: null },
    ], byDetail);
    expect(summary).toEqual({ pieces: 15, sawn: 4 + 2 + 2, lastAt: '2026-12-21T09:00:00.000Z' });
  });

  it('a set with every position sawn is fully sawn; an empty set has nothing', () => {
    expect(cutSetSawnSummary([{ id: 1, quantity: 2 }], new Map([[1, { pieces: 2, sawn: 2, lastAt: null }]])))
      .toEqual({ pieces: 2, sawn: 2, lastAt: null });
    expect(cutSetSawnSummary([], new Map())).toEqual({ pieces: 0, sawn: 0, lastAt: null });
  });
});
