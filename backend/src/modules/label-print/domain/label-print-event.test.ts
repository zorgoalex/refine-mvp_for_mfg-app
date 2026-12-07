import { describe, expect, it } from 'vitest';
import { canonicalJson, isStationOffline, parseLabelPrintEvent, payloadHash, stationConfigSchema } from './label-print-event';

const printed = (extra: Record<string, unknown> = {}) => ({
  type: 'label_printed', eventId: '0A89666D-6BED-500F-8539-928E6524AE5F', stationId: 'KS828D-01',
  occurredAt: '2026-12-05T13:31:26.994+00:00', printedAt: '2026-12-05T13:31:26.994+00:00', printJobId: 7,
  printer: 'Xprinter XP-350B', reprintNo: 0, filePath: 'U:\\УП\\PC.KDT\\1791-3\\ЛДСП-3\\labels\\label24.emf',
  orderFolder: '1791-3', mapFolder: 'ЛДСП-3', labelNo: 24,
  part: { labelNo: 24, partGuid: '184862CD-D296-48A9-BB91-69B18439D02A', partName: 'планка', length: 716 },
  ...extra,
});

describe('label print events', () => {
  it('reads a printed label and keeps the event as sent', () => {
    const raw = printed({ xbirSha256: 'A'.repeat(64), xbirFileName: '1791-ЛДСП.xbir', somethingNew: { nested: true } });
    const result = parseLabelPrintEvent(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.event).toMatchObject({
      eventId: '0a89666d-6bed-500f-8539-928e6524ae5f', type: 'label_printed', printJobId: 7, orderFolder: '1791-3',
      mapFolder: 'ЛДСП-3', labelNo: 24, partGuid: '184862cd-d296-48a9-bb91-69b18439d02a', reprintNo: 0,
      xbirSha256: 'a'.repeat(64), xbirFileName: '1791-ЛДСП.xbir',
    });
    expect(result.event.occurredAt.toISOString()).toBe('2026-12-05T13:31:26.994Z');
    expect(result.event.payload).toBe(raw);
  });

  it('keeps a label whose part or GUID the agent could not read', () => {
    const withoutPart = parseLabelPrintEvent(printed({ part: undefined }));
    expect(withoutPart.ok && withoutPart.event.partGuid).toBe(null);
    const badGuid = parseLabelPrintEvent(printed({ part: { partGuid: 'not-a-guid' } }));
    expect(badGuid.ok && badGuid.event.partGuid).toBe(null);
  });

  it('refuses one bad event and names its id and field', () => {
    expect(parseLabelPrintEvent(printed({ labelNo: 0 }))).toMatchObject({ ok: false, eventId: '0a89666d-6bed-500f-8539-928e6524ae5f', field: 'labelNo' });
    expect(parseLabelPrintEvent(printed({ occurredAt: '2026-12-05 13:31:26' }))).toMatchObject({ ok: false, field: 'occurredAt' });
    expect(parseLabelPrintEvent(printed({ occurredAt: '2026-12-05T13:31:26' }))).toMatchObject({ ok: false, field: 'occurredAt' });
    expect(parseLabelPrintEvent(printed({ xbirSha256: 'abc' }))).toMatchObject({ ok: false, field: 'xbirSha256' });
    expect(parseLabelPrintEvent(printed({ type: 'unknown' }))).toMatchObject({ ok: false });
    expect(parseLabelPrintEvent(printed({ eventId: 'x' }))).toMatchObject({ ok: false, eventId: null });
    expect(parseLabelPrintEvent(null)).toMatchObject({ ok: false, eventId: null });
    expect(parseLabelPrintEvent(printed({ orderFolder: 'a\u0000b' }))).toMatchObject({ ok: false, field: 'event' });
  });

  it('refuses what a jsonb column cannot hold, and only that', () => {
    const base = { eventId: '33333333-3333-4333-8333-333333333333', occurredAt: '2026-12-05T10:00:00Z', type: 'shift_closed' };
    const lone = JSON.parse('"\\ud800"') as string; // a valid JSON escape, an unpaired surrogate
    expect(parseLabelPrintEvent({ ...base, extra: lone })).toMatchObject({ ok: false, field: 'event', eventId: base.eventId });
    expect(parseLabelPrintEvent({ ...base, nested: { list: [1, { deep: `a${lone}` }] } })).toMatchObject({ ok: false, field: 'event' });
    expect(parseLabelPrintEvent({ ...base, [`key${lone}`]: 1 })).toMatchObject({ ok: false, field: 'event' });
    expect(parseLabelPrintEvent({ ...base, ['k\u0000']: 1 })).toMatchObject({ ok: false, field: 'event' });
    let deep: unknown = 1;
    for (let level = 0; level < 40; level += 1) deep = { deep };
    expect(parseLabelPrintEvent({ ...base, deep })).toMatchObject({ ok: false, field: 'event' });
    // Well-formed pairs, Cyrillic and ordinary nesting are stored as they are.
    expect(parseLabelPrintEvent({ ...base, note: 'Дуб Вотан 😀', labelsByOrder: { '1791-3': 42 }, list: [[1, 2], { a: { b: { c: 1 } } }] }).ok).toBe(true);
  });

  it('reads the other event types with only their common fields required', () => {
    const base = { eventId: '11111111-1111-4111-8111-111111111111', occurredAt: '2026-12-05T10:00:00Z' };
    const job = parseLabelPrintEvent({ ...base, type: 'job_without_label', printJobId: 9, printer: 'Xprinter XP-350B', sizeBytes: 100 });
    expect(job.ok && job.event).toMatchObject({ type: 'job_without_label', printJobId: 9, labelNo: null, orderFolder: null });
    const opened = parseLabelPrintEvent({ ...base, type: 'label_opened_not_printed', orderFolder: '1791-3', mapFolder: 'ЛДСП-3', labelNo: 3 });
    expect(opened.ok && opened.event).toMatchObject({ orderFolder: '1791-3', labelNo: 3 });
    const error = parseLabelPrintEvent({ ...base, type: 'print_error', level: 'Error', relatedPrintJobId: 12 });
    expect(error.ok && error.event.printJobId).toBe(12);
    expect(parseLabelPrintEvent({ ...base, type: 'shift_closed', labelsPrinted: 226, labelsByOrder: { '1791-3': 42 } }).ok).toBe(true);
  });

  it('hashes the content, not the key order: a repeat serialized differently is the same event', () => {
    const a = { type: 'shift_closed', eventId: 'x', nested: { b: 1, a: [1, { d: 2, c: 3 }] } };
    const b = { nested: { a: [1, { c: 3, d: 2 }], b: 1 }, eventId: 'x', type: 'shift_closed' };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(payloadHash(a)).toBe(payloadHash(b));
    expect(payloadHash(a)).not.toBe(payloadHash({ ...a, nested: { b: 2, a: [] } }));
    expect(payloadHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('puts into the typed columns only what the schema of that event type has checked', () => {
    const base = { eventId: '22222222-2222-4222-8222-222222222222', occurredAt: '2026-12-05T10:00:00Z' };
    // Fields of a printed label inside other types are not checked by their schema: they stay in the payload only.
    const shift = parseLabelPrintEvent({ ...base, type: 'shift_closed', labelNo: 2147483648, xbirSha256: 'bad', printJobId: -1,
      orderFolder: 'x'.repeat(5000), reprintNo: 1e12, part: { partGuid: 'zzz' } });
    expect(shift.ok && shift.event).toMatchObject({ labelNo: null, xbirSha256: null, printJobId: null, orderFolder: null,
      mapFolder: null, reprintNo: null, partGuid: null, xbirFileName: null, printer: null });
    const job = parseLabelPrintEvent({ ...base, type: 'job_without_label', printJobId: 5, labelNo: 2147483648, xbirSha256: 'bad' });
    expect(job.ok && job.event).toMatchObject({ printJobId: 5, labelNo: null, xbirSha256: null });
    // What a type does carry is checked, and a value out of range refuses the event.
    expect(parseLabelPrintEvent(printed({ labelNo: 2147483648 }))).toMatchObject({ ok: false, field: 'labelNo' });
    expect(parseLabelPrintEvent(printed({ reprintNo: 1e12 }))).toMatchObject({ ok: false, field: 'reprintNo' });
    expect(parseLabelPrintEvent(printed({ printJobId: 1e15 }))).toMatchObject({ ok: false, field: 'printJobId' });
    expect(parseLabelPrintEvent({ ...base, type: 'label_opened_not_printed', labelNo: 2147483648 })).toMatchObject({ ok: false, field: 'labelNo' });
    expect(parseLabelPrintEvent({ ...base, type: 'print_error', relatedPrintJobId: 1.5 })).toMatchObject({ ok: false, field: 'relatedPrintJobId' });
  });

  it('accepts only the settings the agent reads, in the shape it reads them', () => {
    expect(stationConfigSchema.safeParse({
      watch: { orderFolders: ['U:\\УП\\PC.KDT'] },
      dailyExport: { enabled: true, folder: 'D:\\Итоги бирок', interval: '01:00:00', includeDetails: true },
      shift: { idleCloseMinutes: 90 },
    }).success).toBe(true);
    expect(stationConfigSchema.safeParse({}).success).toBe(true);
    expect(stationConfigSchema.safeParse({ dailyExport: { enabled: false } }).success).toBe(true);
    expect(stationConfigSchema.safeParse({ command: 'run' }).success).toBe(false);
    expect(stationConfigSchema.safeParse({ watch: { orderFolders: [] } }).success).toBe(false);
    expect(stationConfigSchema.safeParse({ watch: { orderFolders: ['a'], script: 'x' } }).success).toBe(false);
    expect(stationConfigSchema.safeParse({ dailyExport: { interval: '1h' } }).success).toBe(false);
    expect(stationConfigSchema.safeParse({ dailyExport: { interval: '24:00:00' } }).success).toBe(false);
    expect(stationConfigSchema.safeParse({ shift: { idleCloseMinutes: 1 } }).success).toBe(false);
  });

  it('reads the events of the agent version 0.2.0 as it sends them', () => {
    const sample = parseLabelPrintEvent({
      type: 'label_printed', printJobId: 28, printedAt: '2026-12-05T15:00:14.168+00:00', openedAt: '2026-12-05T15:00:12+00:00',
      labelsInJob: 2, indexInJob: 1, jobSizeBytes: 145924, printer: 'Xprinter XP-350B', reprintNo: 0,
      filePath: 'U:\\УП\\PC.KDT\\1791-3\\ЛДСП-Дуб-3\\labels\\label11.emf', orderFolder: '1791-3', mapFolder: 'ЛДСП-Дуб-3', labelNo: 11,
      xbirFileName: 'map_1791-3.xbir', xbirRelativePath: 'ЛДСП-Дуб-3/map_1791-3.xbir',
      xbirSha256: '53d49c7fdfc215ac28dd816431dc8e999ebff3dc652c5c37f4f2cd782d2d1cd5', bazisOrderNumber: '1791-3',
      part: { labelNo: 11, partGuid: '7D8ABA0A-C078-438F-AE14-CB35EAFA6842', orderNo: '1791-3', product: 'м4э3т', partName: 'Фасад',
        position: 'м4э3т.01.01.05', expectedSmallQr: '1791-3м4э3т.01.01.05' },
      eventId: '8c32cf34-172f-529b-bc19-9e2eca34ef1d', stationId: 'KS828D-01', occurredAt: '2026-12-05T15:00:14.168+00:00',
    });
    expect(sample.ok && sample.event).toMatchObject({ orderFolder: '1791-3', labelNo: 11, printJobId: 28,
      partGuid: '7d8aba0a-c078-438f-ae14-cb35eafa6842', xbirFileName: 'map_1791-3.xbir',
      xbirSha256: '53d49c7fdfc215ac28dd816431dc8e999ebff3dc652c5c37f4f2cd782d2d1cd5' });
    const job = parseLabelPrintEvent({ type: 'job_without_label', printJobId: 10, printedAt: '2026-12-05T14:41:26.079+00:00', sizeBytes: 48304,
      printer: 'Xprinter XP-350B', eventId: '8c32cf34-172f-529b-bc19-9e2eca34ef1d', stationId: 'KS828D-01', occurredAt: '2026-12-05T14:41:26.079+00:00' });
    expect(job.ok).toBe(true);
  });

  it('shows a station off line after three minutes without a heartbeat', () => {
    const now = new Date('2026-12-05T12:00:00Z');
    expect(isStationOffline(null, now)).toBe(true);
    expect(isStationOffline('2026-12-05T11:57:01Z', now)).toBe(false);
    expect(isStationOffline(new Date('2026-12-05T11:56:59Z'), now)).toBe(true);
  });
});
