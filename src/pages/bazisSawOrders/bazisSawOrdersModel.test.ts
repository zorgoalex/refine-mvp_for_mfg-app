import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/apiError';
import type { SawOrder, SawSource } from '../../api/bazisSawOrdersApi';
import { sawOrdersSearch } from '../../api/bazisSawOrdersApi';
import { agentState, buildHistory, classifyFailure, orderClients, toRow, workplaceLines } from './bazisSawOrdersModel';

const source = (patch: Partial<SawSource>): SawSource => ({
  sourceId: 1, role: 'intake', primary: true, machineName: 'PC-1', managerName: 'Айгуль', rootId: 1, folderName: 'Ф', rootPath: null,
  copyState: null, attachBasis: null, pairingBasis: null, pairingState: null, latestRevisionNo: 1, firstSeenAt: null, lastSeenAt: null,
  folderState: 'present', folderStateAt: null, agentRevoked: false, ...patch,
});
const order = (patch: Partial<SawOrder> = {}): SawOrder => ({
  orderId: 5, folderName: '3160 Иванов', bazisOrderNumber: null, numberPrefix: '', numberValue: 3160, orderDate: '2026-11-01', orderDateSource: 'files',
  materialCount: 3, totals: null, firstSeenAt: null, lastSeenAt: null, version: 1, sources: [source({})], onec: null, ...patch,
});

describe('toRow', () => {
  it('shows an unmatched order as not yet found in 1C and omits sheets', () => {
    const row = toRow(order());
    expect(row.onecText).toBe('ещё не найден в 1С');
    expect(row.onecState).toBe('unknown');
    expect(row.sheets).toBeNull();
    expect(row.workshopCopy).toBe(false);
    expect(row.machine).toBe('PC-1');
  });

  it('marks workshop copies, ambiguity, difference and removed folder without adding rows', () => {
    const row = toRow(order({
      totals: { sheetCount: 12 },
      sources: [source({ folderState: 'removed' }), source({ sourceId: 2, role: 'workshop_copy', primary: false, pairingState: 'ambiguous', copyState: 'differs' })],
    }));
    expect(row).toMatchObject({ workshopCopy: true, copyAmbiguous: true, copyDiffers: true, folderRemoved: true, sheets: 12 });
  });

  it('lists every workplace of the order once, the main one first', () => {
    const row = toRow(order({
      sources: [
        source({ sourceId: 1, role: 'workshop_copy', primary: false, machineName: 'новый цех' }),
        source({ sourceId: 2, role: 'workshop_copy', primary: false, machineName: 'новый цех' }),
        source({ sourceId: 3, role: 'intake', primary: true, machineName: 'BAZIS7' }),
      ],
    }));
    expect(row.machine).toBe('BAZIS7, новый цех');
  });

  it('the card names every workplace with its role, when its files were made and when they reached ERP', () => {
    const lines = workplaceLines(order({
      sources: [
        source({ sourceId: 1, role: 'workshop_copy', primary: false, machineName: 'новый цех', agentRevoked: true, firstSeenAt: '2026-12-10T06:23:00Z' }),
        source({ sourceId: 3, role: 'intake', primary: true, machineName: 'BAZIS7', filesModifiedAt: '2026-12-10T06:16:00Z', firstSeenAt: '2026-12-13T14:56:00Z' }),
      ],
    }));
    expect(lines.map((line) => line.sourceId)).toEqual([3, 1]);
    expect(lines[0]!.text).toMatch(/^BAZIS7 \(приёмное рабочее место\) · дата файлов .+ · в ERP .+$/);
    expect(lines[1]).toMatchObject({ revoked: true });
    expect(lines[1]!.text).toMatch(/^новый цех · в ERP .+$/);
  });

  it('formats linked and not_in_onec 1C links and the amount only when present', () => {
    const base = { linkId: 1, origin: 'auto' as const, linkedAt: null, posted: true, deletedInOnec: false };
    const linked = toRow(order({ onec: { ...base, kind: 'linked', number: '77', date: '2026-11-02', counterpartyName: 'ООО', amount: 100, currency: 'KZT' } }));
    expect(linked.onecText).toBe('77 · 2026-11-02 · ООО');
    expect(linked.amount).toBe('100 KZT');
    const none = toRow(order({ onec: { ...base, kind: 'not_in_onec', number: null, date: null, counterpartyName: null } }));
    expect(none.onecText).toBe('не заказ 1С');
    expect(none.amount).toBeNull();
  });
});

describe('history and agents', () => {
  it('merges revisions and events newest first', () => {
    const items = buildHistory({
      revisions: [{ sourceId: 1, revisionNo: 2, receivedAt: '2026-11-02T10:00:00Z', sizeBytes: 1, machineName: 'PC-1', role: 'intake' }],
      events: [{ eventType: 'source_removed', occurredAt: '2026-11-03T10:00:00Z', receivedAt: null, errorCode: null, applied: true, machineName: 'PC-1', sourceId: 1 }],
    });
    expect(items.map((item) => item.key)).toEqual(['e0', 'r1-2']);
  });

  it('derives the agent state', () => {
    expect(agentState({ revokedAt: null, revokedReason: null })).toBe('active');
    expect(agentState({ revokedAt: 'x', revokedReason: 'manual' })).toBe('revoked');
    expect(agentState({ revokedAt: 'x', revokedReason: 'superseded' })).toBe('superseded');
  });
});

describe('classifyFailure and query', () => {
  it('recognises disabled and merged answers', () => {
    expect(classifyFailure(new ApiError({ code: 'BAZIS_SAW_ORDERS_DISABLED', message: 'x', status: 503 }))).toEqual({ kind: 'disabled' });
    expect(classifyFailure(new ApiError({ code: 'BAZIS_SAW_ORDER_MERGED', message: 'x', status: 409, details: { mergedIntoOrderId: 9 } })))
      .toEqual({ kind: 'merged', orderId: 9 });
  });

  it('builds the list query', () => {
    expect(sawOrdersSearch({ q: ' 31 ', page: 2, pageSize: 50, onec: 'linked', workshopCopy: true, dateFrom: '2026-11-01' }))
      .toBe('q=31&page=2&pageSize=50&onec=linked&workshopCopy=true&dateFrom=2026-11-01');
    expect(sawOrdersSearch({ page: 1, pageSize: 50, onec: 'linked', client: 'without' })).toBe('page=1&pageSize=50&onec=linked&client=without');
    expect(sawOrdersSearch({ page: 1, pageSize: 50 })).toBe('page=1&pageSize=50');
  });
});

describe('orderDateParts', () => {
  it('gives the date alone for an order without a creation time and splits the time off otherwise', async () => {
    const { orderDateParts } = await import('./bazisSawOrdersModel');
    expect(orderDateParts('2026-11-01', null)).toEqual({ date: '01.11.2026', time: null });
    const parts = orderDateParts('2026-11-01', '2026-11-01T09:12:40Z');
    expect(parts.date).toMatch(/^\d{2}\.\d{2}\.2026$/);
    expect(parts.time).toMatch(/^\d{2}:12$/);
  });
});

describe('orderClients and the «Базис-раскрой» set of a row', () => {
  const onec = { linkId: 1, kind: 'linked' as const, origin: 'auto' as const, linkedAt: null, number: '77', date: null, counterpartyName: 'ТОО',
    posted: true, deletedInOnec: false };
  const cutSet = { cutSetId: 128, name: 'БР-128', orders: [
    { orderId: 1, name: '2744', clientId: 7, clientName: 'Иванов' }, { orderId: 2, name: '2747', clientId: 9, clientName: 'Петров' }] };

  it('takes the client from the 1C counterparty only: the clients of a mixed set are not the clients of the folder', () => {
    expect(orderClients(order({ onec: { ...onec, clients: [{ clientId: 9, name: 'Петров П.' }] }, cutSet }))).toEqual([{ clientId: 9, name: 'Петров П.' }]);
    expect(toRow(order({ cutSet })).clients).toEqual([]);
  });

  it('is empty without a link, without the right to see clients and for a «не заказ 1С» mark', () => {
    expect(orderClients(order())).toEqual([]);
    expect(orderClients(order({ onec }))).toEqual([]);
    expect(orderClients(order({ onec: { ...onec, kind: 'not_in_onec', clients: [{ clientId: 1, name: 'x' }] } }))).toEqual([]);
  });

  it('carries a single set into the row, reports twins instead of picking one, and sends the filter', () => {
    expect(toRow(order({ cutSet }))).toMatchObject({ cutSet: { cutSetId: 128, name: 'БР-128' }, cutSetTwins: null });
    expect(toRow(order({ cutSet: { ambiguous: true, count: 2 } }))).toMatchObject({ cutSet: null, cutSetTwins: 2 });
    expect(toRow(order())).toMatchObject({ cutSet: null, cutSetTwins: null });
    expect(sawOrdersSearch({ page: 1, pageSize: 50, cutSet: 'unlinked' })).toContain('cutSet=unlinked');
  });
});
