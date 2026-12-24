/**
 * One small MDF board with every card kind. All names and numbers are invented.
 *
 * 7101 packet with a machine preview          7107 rework packet, planned date passed
 * 7102 three baths: waiting, ready, laminated 7108 manual SVG packet
 * 7103 Bazis set: one MDF, one other detail   7109 packet of a 3 mm, non-MDF material
 * 7104 everything laminated                   7110 packet moved by hand to "completed"
 * 7105 issued order                           7111 no machine file, only a bath
 * 7106 hidden order status: its Bazis set and bath go to the final columns
 */
export const BOARD_DATE = '2026-08-05';
export const BOARD_NOW = `${BOARD_DATE}T09:00:00+05:00`;
const CREATED_AT = `${BOARD_DATE}T03:00:00.000Z`;
const HIDDEN_ORDER_STATUS_ID = 4;

export const SHEET_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
export const SHEET_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2800 2070">
  <rect x="0" y="0" width="2800" height="2070" fill="#ffffff" stroke="#111827"/>
  <rect data-detail-id="71011" x="40" y="40" width="700" height="500" fill="#e5e7eb" stroke="#111827"/>
</svg>`;

const STATUSES = [
  { id: 1, code: 'new', name: 'Новый', color: '#1677ff' },
  { id: 2, code: 'in_progress', name: 'В работе', color: '#fa8c16' },
  { id: 3, code: 'issued', name: 'Выдан', color: '#52c41a' },
  { id: HIDDEN_ORDER_STATUS_ID, code: 'postponed', name: 'Отложен', color: '#8c8c8c' },
];

interface OrderSeed { id: number; statusId: number; quantities: number[]; planned?: string }
const ORDERS: OrderSeed[] = [
  { id: 7101, statusId: 1, quantities: [2, 1] },
  { id: 7102, statusId: 2, quantities: [4, 2, 1] },
  { id: 7103, statusId: 1, quantities: [3, 2] },
  { id: 7104, statusId: 2, quantities: [2] },
  { id: 7105, statusId: 3, quantities: [1] },
  { id: 7106, statusId: HIDDEN_ORDER_STATUS_ID, quantities: [2] },
  { id: 7107, statusId: 2, quantities: [2], planned: '2026-08-01' },
  { id: 7108, statusId: 1, quantities: [1, 1] },
  { id: 7109, statusId: 1, quantities: [5] },
  { id: 7110, statusId: 2, quantities: [3] },
  { id: 7111, statusId: 1, quantities: [6] },
];

/** Detail 2 of order 7102 has id 71022. */
const detailId = (orderId: number, detailNumber: number) => orderId * 10 + detailNumber;
const total = (rows: Array<{ quantity: number }>) => rows.reduce((sum, row) => sum + row.quantity, 0);

type ItemSeed = [orderId: number, detailNumber: number, quantity: number];

function packet(id: number, seeds: ItemSeed[], overrides: Record<string, unknown> = {}) {
  const items = seeds.map(([orderId, detailNumber, quantity]) => {
    const known = ORDERS.some((order) => order.id === orderId);
    return {
      packetItemId: `item-${id}-${detailNumber}`,
      sourceItemKey: `${orderId}:${detailNumber}`,
      orderName: String(orderId),
      orderId: known ? orderId : null,
      detailNumber,
      widthMm: 396,
      heightMm: 716,
      quantity,
      source: 'vector',
      confidence: 1,
      matchOrderId: known ? orderId : null,
      matchDetailId: known ? detailId(orderId, detailNumber) : null,
      matchDetailQuantity: known ? quantity : null,
      matchStatus: known ? 'matched' : 'unmatched',
      reviewNote: null,
      laminatedOrLater: false,
    };
  });
  return {
    packetId: `packet-${id}`,
    externalPacketKey: `chat:1:message:${id}`,
    cuttingSequenceNo: id,
    sourceChatId: '1',
    sourceMessageId: id,
    sourceThreadId: null,
    sourceVersion: 1,
    sourceCreatedAt: CREATED_AT,
    sourceUpdatedAt: null,
    workday: BOARD_DATE,
    machine: 'CNC#1',
    programName: `CNC#1_${id}.TXT`,
    materialName: 'МДФ 16 мм',
    sheetImageUrl: '/api/v1/cnc-telegram/media/sheet.png',
    sheetImageContentType: 'image/png',
    sheetImageSizeBytes: SHEET_PNG.length,
    parseStatus: 'parsed',
    completionStatus: 'pending',
    thumbsUp: false,
    completedAt: null,
    rework: false,
    comments: [],
    tools: [{ toolNumber: 3, spindleRpm: 18000 }],
    dowelingLinks: [],
    analysisWarnings: [],
    ocrEngine: null,
    parserVersion: 'fixture',
    cutLayout: null,
    svgCutJobId: null,
    svgCutJobDisplayNumber: null,
    svgCutResultId: null,
    svgCutResultNo: null,
    svgCutImportStatus: 'none',
    svgCutImportNote: null,
    allLinkedOrderDetailsPackedOrLater: false,
    allLinkedOrderDetailsIssuedOrLater: false,
    svgCutSheets: [],
    itemCount: items.length,
    itemQuantityTotal: total(items),
    updatedAt: CREATED_AT,
    items,
    ...overrides,
  };
}

const COMPLETED = {
  completionStatus: 'completed',
  thumbsUp: true,
  completedAt: `${BOARD_DATE}T03:30:00.000Z`,
};

function bath(id: number, seeds: ItemSeed[], state: 'waiting' | 'ready' | 'laminated' | 'packed') {
  const ready = state !== 'waiting';
  const items = seeds.map(([orderId, detailNumber, quantity]) => ({
    bathItemId: `bath-item-${id}-${orderId}-${detailNumber}`,
    orderId,
    orderName: String(orderId),
    detailId: detailId(orderId, detailNumber),
    detailNumber,
    widthMm: 396,
    heightMm: 716,
    quantity,
    completedQuantity: ready ? quantity : 0,
    ready,
    laminatedOrLater: state === 'laminated' || state === 'packed',
    packedOrLater: state === 'packed',
  }));
  return {
    bathCardId: `bath-${id}`,
    cutJobId: id,
    cutResultId: id * 10,
    resultNo: 1,
    revisionNo: 1,
    cutNumber: `${id}-1`,
    displayCutNumber: String(id),
    cutJobName: `Ванна ${id}`,
    createdAt: CREATED_AT,
    forced: false,
    mdfBoardHidden: false,
    ready,
    compositionComplete: true,
    orderCount: new Set(items.map((item) => item.orderId)).size,
    positionCount: items.length,
    itemQuantityTotal: total(items),
    items,
    sheets: [{
      cutGroupId: id * 100, sheetIndex: 0, sheetNumber: 1, variant: 'auto', sheetWidthMm: 2800, sheetHeightMm: 2070,
    }],
  };
}

function bazisSet(id: number, seeds: Array<[...ItemSeed, string]>) {
  const items = seeds.map(([orderId, detailNumber, quantity, materialName]) => ({
    orderId,
    orderName: String(orderId),
    orderDeleted: false,
    detailId: detailId(orderId, detailNumber),
    detailNumber,
    widthMm: 396,
    heightMm: 716,
    materialName,
    quantity,
    packedOrLater: false,
  }));
  return {
    bazisCutSetId: id,
    name: `Набор ${id}`,
    createdAt: CREATED_AT,
    orderCount: new Set(items.map((item) => item.orderId)).size,
    positionCount: items.length,
    itemQuantityTotal: total(items),
    items,
  };
}

export function buildTodayResponse() {
  const column = (
    key: string,
    title: string,
    cards: { packets?: unknown[]; baths?: unknown[]; bazisCutSets?: unknown[] },
  ) => {
    const { packets = [], baths = [], bazisCutSets = [] } = cards;
    return { key, title, total: packets.length + baths.length + bazisCutSets.length, packets, baths, bazisCutSets };
  };
  return {
    workday: BOARD_DATE,
    generatedAt: CREATED_AT,
    operationalWindow: { dateFrom: '2026-06-05', dateTo: BOARD_DATE },
    historicalBathReadiness: [],
    // Detail 2 of order 7108 was cut before the shown window.
    historicalReadinessSources: [{
      kind: 'packet',
      cardId: 'packet-90',
      column: 'completed',
      linkedOrders: [{ orderId: 7108, orderStatusId: 1, orderStatusName: 'Новый', orderStatusIssuedOrLater: false }],
      items: [{ orderId: 7108, detailId: detailId(7108, 2), detailNumber: 2, quantity: 1 }],
    }],
    columns: [
      column('parsed', 'Файлы на станке', {
        packets: [
          packet(1, [[7101, 1, 2], [7101, 2, 1]]),
          packet(2, [[7107, 1, 2]], { rework: true, comments: ['Переделка'] }),
          packet(3, [[7108, 1, 1]], {
            externalPacketKey: 'manual-svg:3',
            programName: 'manual-3.svg',
            comments: ['Файл добавлен вручную'],
            svgCutJobId: 801,
            svgCutJobDisplayNumber: '801',
            svgCutResultId: 8010,
            svgCutResultNo: 1,
            svgCutImportStatus: 'imported',
            svgCutSheets: [{
              cutGroupId: 80100, sheetIndex: 0, sheetNumber: 1, variant: 'manual', detailIds: [detailId(7108, 1)],
            }],
          }),
          packet(4, [[7109, 1, 5]], { materialName: 'ХДФ 3 мм' }),
          packet(5, [[7110, 1, 3]]),
          // Unknown orders; together with the others they exceed the six cards shown at once.
          packet(6, [[7991, 1, 1]], { parseStatus: 'needs_review', analysisWarnings: ['Заказ не найден'] }),
          packet(7, [[7992, 1, 2]]),
        ],
        bazisCutSets: [bazisSet(31, [[7103, 1, 3, 'МДФ 16 мм'], [7103, 2, 2, 'ЛДСП 16 мм']])],
      }),
      column('completed', 'Выполненные файлы', {
        packets: [packet(8, [[7102, 2, 2], [7102, 3, 1]], COMPLETED)],
        bazisCutSets: [bazisSet(32, [[7106, 1, 2, 'МДФ 16 мм']])],
      }),
      column('completed_laminated', 'Завершенные файлы', {
        packets: [
          packet(9, [[7104, 1, 2]], { ...COMPLETED, allLinkedOrderDetailsPackedOrLater: true }),
          packet(10, [[7105, 1, 1]], {
            ...COMPLETED, allLinkedOrderDetailsPackedOrLater: true, allLinkedOrderDetailsIssuedOrLater: true,
          }),
        ],
      }),
      column('baths', 'Ванны', {
        baths: [
          bath(501, [[7102, 1, 4], [7101, 1, 2]], 'waiting'),
          bath(502, [[7106, 1, 2]], 'waiting'),
          bath(503, [[7111, 1, 6]], 'waiting'),
        ],
      }),
      column('baths_ready', 'Ванны готовы', { baths: [bath(504, [[7102, 2, 2]], 'ready')] }),
      column('baths_laminated', 'Ванны закатаны', {
        baths: [bath(505, [[7102, 3, 1], [7104, 1, 2]], 'laminated')],
      }),
      column('completed_baths', 'Завершенные ванны', { baths: [bath(506, [[7105, 1, 1]], 'packed')] }),
    ],
  };
}

export function buildManualMovesResponse() {
  return {
    generatedAt: CREATED_AT,
    moves: [{
      cardKind: 'packet',
      cardId: 'packet-5',
      targetColumn: 'completed',
      version: 1,
      createdAt: CREATED_AT,
      createdByUserId: 1,
      updatedAt: CREATED_AT,
      updatedByUserId: 1,
    }],
  };
}

export function buildOrderBoardResponse(board: 'order' | 'production') {
  const cards = ORDERS.map(({ id, statusId, quantities, planned = '2026-08-10' }) => {
    const status = STATUSES.find((row) => row.id === statusId)!;
    return {
      orderId: id,
      orderName: String(id),
      fullNumber: `Т26-${id}`,
      clientId: 1,
      clientName: 'Базовый клиент',
      priority: id === 7107 ? 50 : 100,
      plannedCompletionDate: planned,
      pastPlannedDate: planned < BOARD_DATE,
      orderStatusId: statusId,
      orderStatusName: status.name,
      orderStatusIssuedOrLater: status.code === 'issued',
      productionStatusId: statusId,
      productionStatusName: status.name,
      productionStatusFromDetailsEnabled: false,
      paymentStatusId: 2,
      paymentStatusName: 'Частично оплачено',
      finalAmount: 12000,
      paidAmount: 4500,
      debtAmount: 7500,
      partsCount: total(quantities.map((quantity) => ({ quantity }))),
      totalArea: 1.5,
      details: quantities.map((quantity, index) => ({
        detailId: detailId(id, index + 1), detailNumber: index + 1, quantity, bazisCutQuantity: 0,
      })),
      managerId: 1,
      managerName: 'Тестовый менеджер',
      updatedAt: CREATED_AT,
      version: 1,
      canChangeOrderStatus: true,
      canChangeProductionStatus: true,
    };
  });
  return {
    board,
    generatedAt: CREATED_AT,
    filterKey: `baseline-${board}`,
    financialsVisible: true,
    columns: STATUSES.map((status) => {
      const own = cards.filter((card) => card.orderStatusId === status.id);
      return {
        key: `${board}-${status.id}`,
        status: { ...status, sortOrder: status.id * 10, isActive: true },
        total: own.length,
        cards: own,
        nextCursor: null,
      };
    }),
  };
}

export const HIDDEN_STATUSES_SETTING = {
  setting_id: 1,
  setting_key: 'status_automation.mdf_board_hidden_production_statuses',
  value_json: {
    productionStatusIds: [],
    orderStatusIds: [HIDDEN_ORDER_STATUS_ID],
    cardRules: ['bazisCutSet', 'bath'].map((cardKind) => ({
      cardKind, orderStatusIds: [HIDDEN_ORDER_STATUS_ID],
    })),
  },
  is_active: true,
};
