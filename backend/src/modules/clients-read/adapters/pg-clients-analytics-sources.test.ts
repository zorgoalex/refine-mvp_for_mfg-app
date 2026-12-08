import { describe, expect, it, vi } from 'vitest';
import { activeElsewhere, cardSources, dashboardSources } from './pg-clients-analytics-sources';

const period = { dateFrom: '2026-11-01', dateTo: '2026-11-30', personType: 'legal' as const };
const ALL = { onec: true, saw: true, ldsp: true };
const NONE = { onec: false, saw: false, ldsp: false };
type Call = [string, unknown[]];

/** Every placeholder of a statement has a parameter and every parameter is used (PostgreSQL refuses an untyped unused one). */
function expectParamsMatch(calls: Call[]) {
  for (const [sql, params] of calls) {
    const used = new Set([...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])));
    expect([...used].sort((a, b) => a - b)).toEqual(params.map((_, index) => index + 1));
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i);
  }
}

describe('clients analytics: the other sources', () => {
  it('dashboard: reads posted 1C documents, saw orders of clients, board cards and live rework rounds', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('AS ordered')) return { rows: [{ currency: 'KZT', ordered: '500.00', shipped: '400.00', received: '350.00', refunded: '10.00' }] };
      if (sql.includes('AS linked')) return { rows: [{ linked: '40', buyers: '12' }] };
      if (sql.includes('AS shipments') && sql.includes('generate_series')) return { rows: [{ day: '2026-11-01', shipped: '400.00', received: '350.00', shipments: '2' }] };
      if (sql.includes('last_shipment')) return { rows: [{ client_id: '7', client_name: 'ИП Алер', shipments: '2', shipped: '400.00', received: '350.00', last_shipment: '2026-11-20' }] };
      if (sql.includes('all_orders')) return { rows: [{ all_orders: '30', without_client: '15', orders: '9', clients: '4', sheets: '55', area: '120.50' }] };
      if (sql.includes('bazis_saw_order_id) AS orders')) return { rows: [{ day: '2026-11-01', orders: '3' }] };
      if (sql.includes('GROUP BY own.client_id')) return { rows: [{ client_id: '7', client_name: 'ИП Алер', orders: '5', sheets: '30', last_order_date: '2026-11-25' }] };
      if (sql.includes('AS cards')) return { rows: [{ stage: 'sawn', cards: '2' }, { stage: 'to_saw', cards: '1' }] };
      if (sql.includes('average_days')) return { rows: [{ done: '3', average_days: '4.26' }] };
      if (sql.includes('is_total')) {
        return { rows: [{ reason: 'Брак', rounds: '2', orders: '2', is_total: false }, { reason: null, rounds: '1', orders: '1', is_total: false }, { reason: null, rounds: '3', orders: '3', is_total: true }] };
      }
      return { rows: [] };
    });
    const result = await dashboardSources({ query } as never, period, ALL);

    expect(result.sources).toEqual(ALL);
    expect(result.onec).toEqual({
      linkedClients: 40, buyers: 12,
      totals: [{ currency: 'KZT', ordered: '500.00', shipped: '400.00', received: '350.00', refunded: '10.00' }],
      byDay: [{ date: '2026-11-01', shipped: '400.00', received: '350.00', shipments: 2 }],
      topClients: [{ clientId: 7, clientName: 'ИП Алер', shipments: 2, shipped: '400.00', received: '350.00', lastShipmentDate: '2026-11-20' }],
    });
    expect(result.saw).toEqual({
      allOrders: 30, withoutClient: 15, orders: 9, clients: 4, sheets: 55, areaM2: '120.50',
      byDay: [{ date: '2026-11-01', orders: 3 }],
      topClients: [{ clientId: 7, clientName: 'ИП Алер', orders: 5, sheets: 30, lastOrderDate: '2026-11-25' }],
    });
    expect(result.ldsp).toEqual({
      byStage: [{ stage: 'to_saw', cards: 1 }, { stage: 'sawn', cards: 2 }, { stage: 'edged', cards: 0 }, { stage: 'drilled', cards: 0 }, { stage: 'done', cards: 0 }],
      done: 3, averageDaysToDone: 4.3,
    });
    // a round without a reason is its own line; the grand total is not a reason
    expect(result.rework).toEqual({ rounds: 3, orders: 3, byReason: [{ reason: 'Брак', rounds: 2 }, { reason: null, rounds: 1 }] });

    const calls = query.mock.calls as unknown as Call[];
    expectParamsMatch(calls);
    const all = calls.map(([sql]) => sql).join('\n');
    expect(all).toContain('d.posted AND NOT d.deleted_in_onec AND d.missing_in_source_at IS NULL');
    expect(all).not.toMatch(/purchase_receipt|bank_outflow|cash_outflow|supplier_return/);
    expect(all).toContain("l.removed_at IS NULL AND l.kind = 'linked'");
    expect(all).toContain('so.merged_into_order_id IS NULL');
    expect(all).toContain("r.close_reason IS DISTINCT FROM 'false_positive'");
    expect(all).toContain("WHEN rr.code = 'unclarified' THEN NULL");
    // the board: the stage as the board shows it (merged copies, «К распилу» without a row), completion from the moves
    expect(all).toContain("COALESCE(c.stage, 'to_saw')");
    expect(all).toContain('merged.merged_into_order_id = o.bazis_saw_order_id');
    expect(all).toContain("m.kind = 'move' AND m.to_stage = 'done'");
    expect(all).not.toContain('k.stage_changed_at');
    // charts and the top are in one currency, the totals per currency
    for (const [sql, params] of calls) if (sql.includes('d.currency = $4')) expect(params[3]).toBe('KZT');
  });

  it('dashboard: a source the reader may not see is not read at all', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const result = await dashboardSources({ query } as never, { dateFrom: '2026-11-01', dateTo: '2026-11-30' }, NONE);
    expect(result).toEqual({ sources: NONE, rework: { rounds: 0, orders: 0, byReason: [] } });
    const calls = query.mock.calls as unknown as Call[];
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).not.toMatch(/onec_documents|bazis_saw_orders|ldsp_board_cards/);
    expect(calls[0][1]).toEqual(['2026-11-01', '2026-11-30', null]);
  });

  it('dashboard: the board without the 1C documents still finds the client of a saw order through its 1C order', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    await dashboardSources({ query } as never, period, { onec: false, saw: true, ldsp: true });
    const calls = query.mock.calls as unknown as Call[];
    expectParamsMatch(calls);
    expect(calls.map(([sql]) => sql).join('\n')).not.toContain('AS ordered');
  });

  it('active elsewhere: only the sources the reader may see, only the last ninety days', async () => {
    const query = vi.fn(async () => ({ rows: [{ client_id: '9', day: '2026-11-20' }] }));
    expect(await activeElsewhere({ query } as never, [9, 10], NONE)).toEqual(new Map());
    expect(await activeElsewhere({ query } as never, [], ALL)).toEqual(new Map());
    expect(query).not.toHaveBeenCalled();

    expect(await activeElsewhere({ query } as never, [9, 10], { onec: false, saw: true, ldsp: false })).toEqual(new Map([[9, '2026-11-20']]));
    const [[sql, params]] = query.mock.calls as unknown as Call[];
    expect(sql).not.toContain('d.posted');
    expect(sql).toContain('so.order_date > CURRENT_DATE - 90');
    expect(params).toEqual([[9, 10]]);
  });

  it('card: the latest activity of any source the reader may see, the 1C balance, the latest saw orders with the board stage', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('AS linked FROM clients')) return { rows: [{ linked: true }] };
      if (sql.includes('AS ordered')) return { rows: [{ currency: 'KZT', ordered: '900.00', shipped: '800.00', received: '700.00', refunded: '50.00' }] };
      if (sql.includes('AS refunds')) return { rows: [{ orders: '3', shipments: '4', receipts: '5', refunds: '1', first_date: '2026-01-05', last_date: '2026-11-20' }] };
      if (sql.includes("'YYYY-MM') AS month,\n              coalesce")) return { rows: [{ month: '2026-11', shipped: '800.00', received: '700.00' }] };
      if (sql.includes('first_date') && sql.includes('area')) return { rows: [{ orders: '2', sheets: '7', area: '20.10', first_date: '2026-10-01', last_date: '2026-11-25' }] };
      if (sql.includes('count(x.bazis_saw_order_id)')) return { rows: [{ month: '2026-11', orders: '2' }] };
      if (sql.includes('folder_name')) return { rows: [{ id: '31', folder_name: '9812-Антрацит', order_date: '2026-11-25', sheets: '5', stage: 'sawn' }] };
      if (sql.includes('AS cards')) return { rows: [{ stage: 'sawn', cards: '1' }] };
      if (sql.includes('average_days')) return { rows: [{ average_days: null }] };
      if (sql.includes('last_started')) return { rows: [{ rounds: '1', orders: '1', last_started: '2026-11-02' }] };
      if (sql.includes('AS reason')) return { rows: [{ reason: 'Брак', rounds: '1' }] };
      return { rows: [] };
    });
    const card = await cardSources({ query } as never, 5, ALL, '2026-09-10');

    expect(card.lastActivity).toEqual({ date: '2026-11-25', source: 'saw' });
    expect(card.onec).toEqual({
      linked: true,
      totals: [{ currency: 'KZT', ordered: '900.00', shipped: '800.00', received: '700.00', refunded: '50.00', balance: '150.00' }],
      documents: { orders: 3, shipments: 4, receipts: 5, refunds: 1 },
      firstDate: '2026-01-05', lastDate: '2026-11-20',
      byMonth: [{ month: '2026-11', shipped: '800.00', received: '700.00' }],
    });
    expect(card.saw).toEqual({
      orders: 2, sheets: 7, areaM2: '20.10', firstOrderDate: '2026-10-01', lastOrderDate: '2026-11-25',
      byMonth: [{ month: '2026-11', orders: 2 }],
      latest: [{ sawOrderId: 31, folderName: '9812-Антрацит', orderDate: '2026-11-25', sheets: 5, ldspStage: 'sawn' }],
    });
    expect(card.ldsp?.averageDaysToDone).toBeNull();
    expect(card.rework).toEqual({ rounds: 1, orders: 1, lastStartedAt: '2026-11-02', byReason: [{ reason: 'Брак', rounds: 1 }] });
    expectParamsMatch(query.mock.calls as unknown as Call[]);
  });

  it('card: without the board the stage of a saw order is not read; without any source only the ERP order counts', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const sawOnly = await cardSources({ query } as never, 5, { onec: false, saw: true, ldsp: false }, null);
    expect(sawOnly.ldsp).toBeUndefined();
    expect((query.mock.calls as unknown as Call[]).map(([sql]) => sql).join('\n')).not.toMatch(/ldsp_board_cards|ldsp_board_moves/);
    expect(sawOnly.lastActivity).toEqual({ date: null, source: null });

    const none = await cardSources({ query } as never, 5, NONE, '2026-09-10');
    expect(none.lastActivity).toEqual({ date: '2026-09-10', source: 'order' });
    expect(none.onec).toBeUndefined();
    expect(none.saw).toBeUndefined();
  });
});
