import { describe, expect, it } from 'vitest';
import { buildClientScreenSnapshot, createClientScreenIdMap } from './buildClientScreenSnapshot';
import { CLIENT_SCREEN_CODES } from './clientScreenRegistry';
import { clientScreenSnapshotSchema } from './clientScreenSnapshotSchema';
import {
  buildOrderShowSource, orderShowMirroredTab, SHOW_DETAIL_COLUMN_FIELDS, type OrderShowSourceInput,
} from './orderShowSnapshotSource';

function input(over: Partial<OrderShowSourceInput> = {}): OrderShowSourceInput {
  return {
    record: {
      order_id: 9001, order_name: 'ИМЯ-ЗАКАЗА-СЕКРЕТ', client_id: 5, client_name: 'Клиент из записи', total_amount: 120000, discount: 5000,
      surcharge: 0, final_amount: 115000, paid_amount: 40000, notes: 'ЗАМЕТКА-СЕКРЕТ', order_status_name: 'В работе',
    },
    clientName: 'Садыков Арман',
    details: [
      { detail_id: 71, detail_number: 1, detail_name: 'Фасад', height: 716, width: 396.5, quantity: 4, area: 1.13, milling_type_id: 1, edge_type_id: 2,
        film_id: 8, milling_cost_per_sqm: 14500, detail_cost: 16385, note: 'ручка сверху', production_status_id: 4, material_id: 3 },
      { detail_id: 72, detail_number: 2, height: 100, width: 2400, quantity: 2, area: 0.48, milling_type_id: 77, milling_type_name: 'Старая фрезеровка',
        edge_type_id: null, film_id: 99, film_name: 'Плёнка снята', milling_cost_per_sqm: null, detail_cost: null, note: null, material_id: 4 },
    ],
    groupedRows: null,
    groupField: null,
    columnKeys: ['detail_number', 'height', 'width', 'quantity', 'area', 'milling_type', 'hdf_parameter_override_mm', 'edge_type', 'material', 'note',
      'milling_cost_per_sqm', 'detail_cost', 'film', 'production_status_id', 'doweling', 'cut_job', 'basis_project'],
    payments: [{ payment_id: 31, type_paid_id: 2, amount: 40000, payment_date: '2026-10-02', notes: 'предоплата' }],
    names: {
      millingType: new Map([[1, 'Модерн']]), edgeType: new Map([[2, 'R2']]), film: new Map([[8, 'Белый софт']]), paymentType: new Map([[2, 'Kaspi']]),
      productionStatus: (id) => ({ 4: 'Фрезеровка' } as Record<number, string>)[id],
      materialOf: (detail) => ({ 3: 'МДФ 16 мм' } as Record<number, string>)[Number(detail.material_id)] ?? null,
    },
    canViewFinancials: true,
    ...over,
  };
}
const ALL = [...CLIENT_SCREEN_CODES];

describe('buildOrderShowSource', () => {
  it('mirrors only filtered rows while keeping the full order summary and money', () => {
    const base = input();
    const filtered = buildOrderShowSource({
      ...base, details: [base.details[0]], summaryDetails: base.details,
      groupedRows: [{ kind: 'detail', detail: base.details[0], groupIndex: 0 }],
      groupField: 'film', groupLabelOf: () => 'Белый софт',
    });
    expect(filtered.summary).toEqual(buildOrderShowSource(base).summary);
    expect(filtered.summary).toMatchObject({ positions: '2', parts: '6', final: expect.stringContaining('115') });
    expect(filtered.details.rows.map((row) => row.key)).toEqual(['71']);
    expect(filtered.details.grouping?.groups[0].rowKeys).toEqual(['71']);
  });

  it('gives the two tabs of the view page, names instead of ids, the page formats', () => {
    const source = buildOrderShowSource(input());
    expect(source.tabs.map((tab) => tab.key)).toEqual(['details', 'finance']);
    expect(source.summary).toMatchObject({ number: null, client: 'Садыков Арман', parts: '6' });
    expect(source.summary.final).toMatch(/^115\s000,00 /);
    expect(source.details.columnOrder).toEqual(['n', 'height', 'width', 'quantity', 'area', 'milling_type', 'hdf_parameter', 'edge_type', 'material', 'note',
      'price_per_sqm', 'cost', 'film', 'production_status', 'doweling', 'cut_job', 'basis_project']);
    expect(source.details.rows[0]).toMatchObject({
      key: '71',
      values: { n: '1', name: 'Фасад', height: '716', width: '396,50', quantity: '4', material: 'МДФ 16 мм', milling_type: 'Модерн', edge_type: 'R2',
        film: 'Белый софт', note: 'ручка сверху', production_status: 'Фрезеровка' },
    });
    // Names the reference lists no longer have come from the detail itself, as on the page; never an id.
    expect(source.details.rows[1].values).toMatchObject({ milling_type: 'Старая фрезеровка', film: 'Плёнка снята', edge_type: null, material: null });
    expect(source.payments[0]).toMatchObject({ key: '31', values: { date: '02.10.2026', type: 'Kaspi', note: 'предоплата' } });
    expect(source.finance.debt).toMatch(/^75\s000,00 /);
  });

  it('gives the «Услуги/товары» card of the page to the detail tab; prices only with the right to see money', () => {
    const catalogLines = [
      { id: 12, catalogItemId: 3, catalogVersion: 1, name: 'Доставка', sku: 'SKU-СЕКРЕТ', kind: 'service', unitId: 1, unitName: 'шт', refKey1c: 'КЛЮЧ-1С-СЕКРЕТ',
        quantity: '2', unitPrice: '1500.5', notes: 'ПРИМЕЧАНИЕ-СЕКРЕТ', catalogActive: true },
    ] as never;
    const source = buildOrderShowSource(input({ catalogLines }));
    expect(source.servicesWithDetails).toBe(true);
    expect(source.tabs.map((tab) => tab.key)).toEqual(['details', 'finance']);
    expect(source.services).toHaveLength(1);
    expect(source.services[0]).toMatchObject({ key: 'id:12', values: { name: 'Доставка', quantity: '2 шт' } });
    expect(source.services[0].values.price).toMatch(/^1\s500,50$/);
    expect(source.services[0].values.sum).toMatch(/^3\s001,00$/);
    const snapshot = buildClientScreenSnapshot(source, ALL, createClientScreenIdMap(() => 'idaaaaaa'));
    expect(snapshot.services?.rows[0].cells.slice(0, 2)).toEqual(['Доставка', '2 шт']);
    expect(snapshot.services?.rows[0].cells[3]).toMatch(/^3\s001,00$/);
    expect(JSON.stringify(snapshot)).not.toMatch(/SKU-СЕКРЕТ|КЛЮЧ-1С-СЕКРЕТ|ПРИМЕЧАНИЕ-СЕКРЕТ/);
    expect(clientScreenSnapshotSchema.safeParse(snapshot).success).toBe(true);

    const noMoney = buildOrderShowSource(input({ catalogLines, canViewFinancials: false }));
    expect(noMoney.services[0].values).toEqual({ name: 'Доставка', quantity: '2 шт', price: undefined, sum: undefined });
    const hidden = buildClientScreenSnapshot(noMoney, ALL, createClientScreenIdMap(() => 'idaaaaaa'));
    expect(hidden.services?.columns.map((column) => column.code)).toEqual(['services.name', 'services.quantity']);
    expect(JSON.stringify(hidden)).not.toMatch(/1\s500,50|3\s001,00/);

    // An order without such positions (and a page that has not loaded them) has no card.
    expect(buildClientScreenSnapshot(buildOrderShowSource(input()), ALL, createClientScreenIdMap(() => 'idaaaaaa')).services).toBeUndefined();
    expect(buildClientScreenSnapshot(buildOrderShowSource(input({ catalogLines: null })), ALL, createClientScreenIdMap(() => 'idaaaaaa')).services).toBeUndefined();
  });

  it('the client name falls back to the record; the title is the order name only when that is ticked', () => {
    const source = buildOrderShowSource(input({ clientName: null }));
    expect(source.summary.client).toBe('Клиент из записи');
    const ids = () => createClientScreenIdMap(() => 'idaaaaaa');
    expect(buildClientScreenSnapshot(source, ALL, ids()).title).toBe('Заказ ИМЯ-ЗАКАЗА-СЕКРЕТ');
    const withoutName = buildClientScreenSnapshot(source, ALL.filter((code) => code !== 'summary.order_name'), ids());
    expect(withoutName.title).toBe('Ваш заказ');
    expect(JSON.stringify(withoutName)).not.toContain('ИМЯ-ЗАКАЗА-СЕКРЕТ');
  });

  it('the header of the view page: deadline, positions, material, common parameters, money lines', () => {
    const base = input();
    const record = { ...base.record, planned_completion_date: '2026-10-16', discount: 5000, surcharge: 0 };
    const details = [
      { ...base.details[0], film_id: 8 },
      { ...base.details[1], film_id: 8, film_name: undefined, milling_type_id: 1, milling_type_name: undefined, edge_type_id: 2, material_id: 3 },
    ];
    const summary = buildOrderShowSource(input({ record, details })).summary;
    expect(summary).toMatchObject({
      order_name: 'ИМЯ-ЗАКАЗА-СЕКРЕТ', deadline: '16.10.2026', positions: '2', parts: '6', material: 'МДФ 16 мм',
      milling_type: 'Модерн', edge_type: 'R2', film: 'Белый софт', surcharge: undefined,
    });
    expect(summary.discount).toMatch(/^5\s000,00 /);
    expect(summary.paid).toMatch(/^40\s000,00 /);
    // Different values across the details: «—», as in the header of the manager.
    expect(buildOrderShowSource(input({ record })).summary).toMatchObject({ milling_type: null, film: null });
    // Without the right to see money none of the money lines exists.
    const noMoney = buildOrderShowSource(input({ record, canViewFinancials: false })).summary;
    expect([noMoney.final, noMoney.discount, noMoney.surcharge, noMoney.paid, noMoney.debt]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('without the right to see money nothing of it is passed on: no finance tab, no money columns, no payments', () => {
    const source = buildOrderShowSource(input({ canViewFinancials: false }));
    expect(source.tabs.map((tab) => tab.key)).toEqual(['details']);
    expect(source.summary.final).toBeUndefined();
    expect(source.summary.debt).toBeUndefined();
    expect(Object.values(source.finance).every((value) => value === undefined)).toBe(true);
    expect(source.payments).toEqual([]);
    expect(source.details.rows.every((row) => row.values.cost === undefined && row.values.price_per_sqm === undefined)).toBe(true);
    let counter = 0;
    const snapshot = buildClientScreenSnapshot(source, ALL, createClientScreenIdMap(() => `id${String(counter += 1).padStart(6, '0')}`));
    const wire = JSON.stringify(snapshot);
    for (const money of ['16 385', '16385', '14 500', '14500', '115 000', '115000', '40 000', '40000', 'Kaspi', 'предоплата']) expect(wire).not.toContain(money);
    expect(snapshot.details!.columns.map((column) => column.code)).not.toContain('details.cost');
    expect(snapshot.finance).toBeUndefined();
  });

  it('groups of the page: titles of the separators, the first group from the page label', () => {
    const base = input();
    const groupedRows = [
      { kind: 'detail', detail: base.details[0], groupIndex: 0 },
      { kind: 'separator', groupIndex: 1, key: '__sep__:film:99:1', selectionKeys: [72], label: 'Плёнка снята' },
      { kind: 'detail', detail: base.details[1], groupIndex: 1 },
    ];
    const source = buildOrderShowSource(input({ groupedRows, groupField: 'film', groupLabelOf: () => 'Белый софт' }));
    expect(source.details.grouping).toEqual({
      field: 'film', groups: [{ key: '0', title: 'Белый софт', rowKeys: ['71'] }, { key: '1', title: 'Плёнка снята', rowKeys: ['72'] }],
    });
    // A grouping the customer screen has no field for sends no titles.
    const byCut = buildOrderShowSource(input({ groupedRows, groupField: 'unknown_grouping', groupLabelOf: () => 'Раскрой 12' }));
    expect(byCut.details.grouping?.field).toBeNull();
    const snapshot = buildClientScreenSnapshot(byCut, ALL, createClientScreenIdMap(() => `id${Math.random().toString(36).slice(2, 10)}`));
    expect(snapshot.details!.groups).toBeUndefined();
    expect(JSON.stringify(snapshot)).not.toContain('Раскрой 12');
  });

  it('only ticked codes reach the wire; values of the record that have no code never do', () => {
    let counter = 0;
    const idFor = createClientScreenIdMap(() => `id${String(counter += 1).padStart(6, '0')}`);
    const snapshot = buildClientScreenSnapshot(buildOrderShowSource(input()), ['tab.details', 'details.n', 'details.height', 'summary.client'], idFor);
    expect(clientScreenSnapshotSchema.safeParse(snapshot).success).toBe(true);
    const wire = JSON.stringify(snapshot);
    for (const hidden of ['ИМЯ-ЗАКАЗА-СЕКРЕТ', 'ЗАМЕТКА-СЕКРЕТ', 'ручка сверху', 'Белый софт', 'Модерн', 'Kaspi', '9001', '"71"', 'В работе']) {
      expect(wire).not.toContain(hidden);
    }
    expect(snapshot.details!.columns.map((column) => column.code)).toEqual(['details.n', 'details.height']);
    expect(snapshot.tabs.map((tab) => tab.key)).toEqual(['details']);
  });

  it('client phones from the view page: sent only when loaded and ticked', () => {
    const contacts = { phone: '8 705 222 3344', otherPhones: null };
    const summaryOf = (over: Partial<OrderShowSourceInput>, codes: readonly string[]) =>
      buildClientScreenSnapshot(buildOrderShowSource(input(over)), codes, createClientScreenIdMap(() => 'idaaaaaa')).summary;
    expect(summaryOf({ clientContacts: contacts }, ALL).filter((field) => field.code.startsWith('summary.client_phone'))).toEqual([
      { code: 'summary.client_phone', label: 'Телефон клиента', value: '8 705 222 3344' },
      { code: 'summary.client_phones', label: 'Доп. телефоны клиента', value: '—' },
    ]);
    expect(JSON.stringify(summaryOf({ clientContacts: contacts }, ['summary.client']))).not.toContain('705 222');
    expect(summaryOf({}, ALL).some((field) => field.code.startsWith('summary.client_phone'))).toBe(false);
  });

  it('a view page order without details names its own material', () => {
    const record = { ...input().record, material_name: 'МДФ 19 мм (шапка)' };
    expect(buildOrderShowSource(input({ record, details: [] })).summary.material).toBe('МДФ 19 мм (шапка)');
    expect(buildOrderShowSource(input({ record })).summary.material).toBe('МДФ 16 мм');
    expect(buildOrderShowSource(input({ details: [] })).summary.material).toBeNull();
  });

  it('the view page: extra columns, statuses, priority, project, who created, basis project and designer', () => {
    const base = input();
    const record = { ...base.record, payment_status_name: 'Частично оплачен', production_status_name: 'Фрезеровка', priority: 80, created_by_label: 'Алия К.' };
    const details = [{ ...base.details[0], hdf_parameter_override_mm: 3, doweling: true, bazis_cut_sets: [{ bazisCutSetId: 5, name: 'x' }] }];
    const source = buildOrderShowSource(input({
      record, details, projectLabel: 'ПР-12',
      columnKeys: ['detail_number', 'hdf_parameter_override_mm', 'doweling', 'cut_job', 'bath_cut_job', 'basis_project', 'bazis_cut_sets'],
      cutJobByDetailId: new Map([[71, { cutJobId: 12, name: 'Раскрой кухни', cutNumber: 'Р-12' }]]),
      dowelingLinks: [{ doweling_order: { doweling_order_name: 'П-17', design_engineer_id: 9 } }],
      employeeName: (id) => ({ 9: 'Тимур С.' } as Record<number, string>)[id],
    }));
    expect(source.details.columnOrder).toEqual(['n', 'hdf_parameter', 'doweling', 'cut_job', 'bath_cut_job', 'basis_project', 'bazis_cut_sets']);
    expect(source.details.rows[0].values).toMatchObject({ hdf_parameter: '3 мм', doweling: 'Да', cut_job: 'Р-12: Раскрой кухни', bath_cut_job: null, bazis_cut_sets: 'БР-5' });
    // The page's own maps and HDF cell are the authority: a job that left the map is gone, although the detail still carries it.
    const stale = [{ ...details[0], cut_job: { cutJobId: 9, name: 'Старый раскрой', cutNumber: 'Р-9' }, bath_cut_job: { cutJobId: 8, name: 'Старая ванна' } }];
    const authoritative = buildOrderShowSource(input({
      record, details: stale, cutJobByDetailId: new Map(), bathCutJobByDetailId: new Map(), hdfTextOf: () => 'устар.',
      columnKeys: ['detail_number', 'hdf_parameter_override_mm', 'cut_job', 'bath_cut_job'],
    }));
    expect(authoritative.details.rows[0].values).toMatchObject({ cut_job: null, bath_cut_job: null, hdf_parameter: 'устар.' });
    // Without the maps (the page has not loaded them) the detail's own reference is what the page shows.
    expect(buildOrderShowSource(input({ record, details: stale })).details.rows[0].values.cut_job).toBe('Р-9: Старый раскрой');
    // The record's ready-made designer name is used when there is no doweling order and no employee list.
    expect(buildOrderShowSource(input({ record: { ...record, design_engineer: 'Алия К. (из записи)' }, dowelingLinks: [] })).summary.designer).toBe('Алия К. (из записи)');
    expect(source.summary).toMatchObject({
      order_status: 'В работе', payment_status: 'Частично оплачен', production_status: 'Фрезеровка', priority: '80', created_by: 'Алия К.',
      project: 'ПР-12', basis_project: 'П-17', designer: 'Тимур С.',
    });
    // The page shows no project line: none is sent; nothing of the new lines without its tick.
    expect(buildOrderShowSource(input({ record })).summary.project).toBeUndefined();
    const wire = JSON.stringify(buildClientScreenSnapshot(source, ['tab.details', 'summary.client'], createClientScreenIdMap(() => `id${Math.random().toString(36).slice(2, 10)}`)));
    for (const hidden of ['ПР-12', 'П-17', 'Тимур С.', 'Алия К.', 'Р-12', 'БР-5', 'Фрезеровка', 'Частично']) expect(wire, hidden).not.toContain(hidden);
  });

  it('view page, cut grouping: without the cut column nothing of the jobs goes; a job gone from the page map has no group name', () => {
    const base = input();
    const details = [
      { ...base.details[0], cut_job: { cutJobId: 12, name: 'Раскрой кухни', cutNumber: 'Р-12' } },
      { ...base.details[1], cut_job: { cutJobId: 13, name: 'Раскрой шкафа', cutNumber: 'Р-13' } },
    ];
    const groupedRows = [
      { kind: 'separator', groupIndex: 0, key: 's0', selectionKeys: [71], label: 'Р-12: Раскрой кухни' },
      { kind: 'detail', detail: details[0], groupIndex: 0 },
      { kind: 'separator', groupIndex: 1, key: 's1', selectionKeys: [72], label: 'Р-13: Раскрой шкафа' },
      { kind: 'detail', detail: details[1], groupIndex: 1 },
    ];
    const ids = () => createClientScreenIdMap(() => `id${Math.random().toString(36).slice(2, 10)}`);
    // The page shows no cut column (no right to see cut jobs): all codes ticked, nothing of the jobs on the wire.
    const noColumn = buildClientScreenSnapshot(
      buildOrderShowSource(input({ details, groupedRows, groupField: 'cut_job', columnKeys: ['detail_number', 'height'], cutJobByDetailId: new Map() })), ALL, ids(),
    );
    expect(noColumn.details!.groups).toBeUndefined();
    for (const hidden of ['Р-12', 'Р-13', 'Раскрой кухни', 'Раскрой шкафа']) expect(JSON.stringify(noColumn), hidden).not.toContain(hidden);
    // The column is shown; the first job left the page's map (archived).
    const archived = buildClientScreenSnapshot(
      buildOrderShowSource(input({
        details, groupedRows, groupField: 'cut_job', columnKeys: ['detail_number', 'cut_job'],
        cutJobByDetailId: new Map([[72, { cutJobId: 13, name: 'Раскрой шкафа', cutNumber: 'Р-13' }]]),
      })), ALL, ids(),
    );
    expect(archived.details!.groups!.map((group) => group.title)).toEqual(['—', 'Р-13: Раскрой шкафа']);
    expect(JSON.stringify(archived)).not.toContain('Раскрой кухни');
  });

  it('every view column key maps to a field of the registry', () => {
    const fields = new Set(CLIENT_SCREEN_CODES.filter((code) => code.startsWith('details.')).map((code) => code.slice('details.'.length)));
    for (const field of Object.values(SHOW_DETAIL_COLUMN_FIELDS)) expect(fields.has(field)).toBe(true);
  });
});

describe('view page: what the reviewer asked to pin down', () => {
  const wireOf = (source: ReturnType<typeof buildOrderShowSource>, codes: readonly string[] = ALL) =>
    JSON.stringify(buildClientScreenSnapshot(source, codes, createClientScreenIdMap(() => `id${Math.random().toString(36).slice(2, 10)}`)));

  it.each([['price', '14 500 ₸/м²'], ['detail_cost', '16 385 ₸']])('grouping by %s without the right to see money sends no group titles', (groupField, title) => {
    const base = input();
    const groupedRows = [
      { kind: 'detail', detail: base.details[0], groupIndex: 0 },
      { kind: 'separator', groupIndex: 1, key: 's1', selectionKeys: [72], label: `РАЗДЕЛИТЕЛЬ ${title}` },
      { kind: 'detail', detail: base.details[1], groupIndex: 1 },
    ];
    const source = buildOrderShowSource(input({ canViewFinancials: false, groupedRows, groupField, groupLabelOf: () => `ПЕРВАЯ ${title}` }));
    expect(source.details.grouping).toBeNull();
    const wire = wireOf(source);
    for (const hidden of ['РАЗДЕЛИТЕЛЬ', 'ПЕРВАЯ', '14 500', '16 385']) expect(wire).not.toContain(hidden);
    // With the right the same grouping is mirrored.
    expect(buildOrderShowSource(input({ groupedRows, groupField, groupLabelOf: () => 'x' })).details.grouping?.groups).toHaveLength(2);
  });

  it('the snapshot builder itself drops group titles of a field the manager has no values for', () => {
    const base = input();
    const source = buildOrderShowSource(input({ canViewFinancials: false }));
    const forged = { ...source, details: { ...source.details, grouping: { field: 'cost' as const, groups: [{ key: '0', title: 'ДЕНЬГИ-В-ЗАГОЛОВКЕ', rowKeys: ['71', '72'] }] } } };
    expect(wireOf(forged)).not.toContain('ДЕНЬГИ-В-ЗАГОЛОВКЕ');
    expect(base.canViewFinancials).toBe(true);
  });

  it('a live production status wins over the saved one; a cleared live status is empty', () => {
    const live = buildOrderShowSource(input({ liveProductionStatusByDetailId: new Map<number, unknown>([[71, 5], [72, 4]]),
      names: { ...input().names, productionStatus: (id) => ({ 4: 'Фрезеровка', 5: 'Шлифовка' } as Record<number, string>)[id] } }));
    expect(live.details.rows.map((row) => row.values.production_status)).toEqual(['Шлифовка', 'Фрезеровка']);
    const cleared = buildOrderShowSource(input({ liveProductionStatusByDetailId: new Map<number, unknown>([[71, null]]) }));
    expect(cleared.details.rows[0].values.production_status).toBeNull();
    expect(buildOrderShowSource(input()).details.rows[0].values.production_status).toBe('Фрезеровка');
  });

  it('rows follow the grouped order of the page even when the group titles may not be sent', () => {
    const third = { detail_id: 73, detail_number: 3, height: 1, width: 1, quantity: 1, area: 0, milling_type_id: 1, film_id: 8 };
    const base = input();
    const details = [base.details[0], base.details[1], third];
    // On screen: 71 and 73 in the first group, 72 in the second.
    const groupedRows = [
      { kind: 'detail', detail: details[0], groupIndex: 0 }, { kind: 'detail', detail: details[2], groupIndex: 0 },
      { kind: 'separator', groupIndex: 1, key: 's1', selectionKeys: [72], label: 'Раскрой 12' },
      { kind: 'detail', detail: details[1], groupIndex: 1 },
    ];
    const unsupported = buildOrderShowSource(input({ details, groupedRows, groupField: 'unknown_grouping', groupLabelOf: () => 'Раскрой 7' }));
    expect(unsupported.details.rows.map((row) => row.key)).toEqual(['71', '73', '72']);
    const snapshot = buildClientScreenSnapshot(unsupported, ALL, createClientScreenIdMap(() => `id${Math.random().toString(36).slice(2, 10)}`));
    expect(snapshot.details!.groups).toBeUndefined();
    expect(snapshot.details!.rows.map((row) => row.cells[0])).toEqual(['1', '3', '2']);
    // Grouping by a field that is not ticked: same order, no titles.
    const unticked = buildOrderShowSource(input({ details, groupedRows, groupField: 'film', groupLabelOf: () => 'Белый софт' }));
    const hidden = buildClientScreenSnapshot(unticked, ['tab.details', 'details.n'], createClientScreenIdMap(() => `id${Math.random().toString(36).slice(2, 10)}`));
    expect(hidden.details!.groups).toBeUndefined();
    expect(hidden.details!.rows.map((row) => row.cells[0])).toEqual(['1', '3', '2']);
  });
});

describe('the panel of the view page as a customer tab', () => {
  it('finance panel → finance tab; everything else → the detail table', () => {
    expect(orderShowMirroredTab('finance', true)).toBe('finance');
    expect(orderShowMirroredTab('finance', false)).toBe('details');
    expect(orderShowMirroredTab('groups', true)).toBe('details');
    expect(orderShowMirroredTab(null, true)).toBe('details');
  });
});
