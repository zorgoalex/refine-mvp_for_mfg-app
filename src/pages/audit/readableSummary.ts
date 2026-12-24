import type { AuditLogEventDto, AuditRelatedEntity } from '../../api/types/auditApi.types';
import { auditEventTitle } from './eventLabels';

export interface AuditReadableChange {
  label: string;
  before: string;
  after: string;
}

export interface AuditReadableSummary {
  title: string;
  actor: string;
  object: string;
  changes: AuditReadableChange[];
  notes: string[];
  related: string[];
}

type JsonObject = Record<string, unknown>;

interface StatusEventConfig {
  title: string;
  changeLabel: string;
  statusPrefix: 'orderStatus' | 'productionStatus';
  genericBeforeLabel?: string;
}

const STATUS_EVENT_CONFIG: Record<string, StatusEventConfig> = {
  'orders.status_change': {
    title: 'Изменён статус заказа',
    changeLabel: 'Статус заказа',
    statusPrefix: 'orderStatus',
  },
  'orders.production_status_change': {
    title: 'Изменён производственный статус заказа',
    changeLabel: 'Производственный статус заказа',
    statusPrefix: 'productionStatus',
  },
  'orders.detail_production_status_change': {
    title: 'Изменён производственный статус детали',
    changeLabel: 'Производственный статус детали',
    statusPrefix: 'productionStatus',
    genericBeforeLabel: 'прежний статус',
  },
  'orders.detail_production_status_batch_change': {
    title: 'Изменён производственный статус деталей заказа',
    changeLabel: 'Статус выбранных деталей',
    statusPrefix: 'productionStatus',
    genericBeforeLabel: 'разные статусы',
  },
};

const STATUS_AUTOMATION_TRIGGER_LABELS: Record<string, string> = {
  'order.created': 'создания заказа',
  'order.status_changed': 'изменения статуса заказа',
  'order.production_status_changed': 'изменения производственного статуса заказа',
  'order.payment_status_changed': 'изменения статуса оплаты',
  'payment.created': 'добавления первого платежа',
  'payment.updated': 'изменения платежа',
  'mdf.order_machine_files_present': 'появления файлов станка',
  'mdf.board.completed': 'завершения МДФ-работ',
  'mdf.board.baths': 'появления ванн на МДФ-доске',
  'mdf.board.baths_ready': 'готовности ванн',
  'mdf.board.baths_laminated': 'закатки ванн',
  'ldsp.saw_order.label_printed': 'печати бирки детали заказа Базис-распила',
  'ldsp.saw_order.sawn': 'распила всех деталей заказа Базис-распила',
};

const LDSP_BOARD_STAGE_LABELS: Record<string, string> = {
  to_saw: 'К распилу', sawn: 'Распилено', edged: 'Закромлено', drilled: 'Присажено', done: 'Готово',
};

const STATUS_AUTOMATION_ACTION_LABELS: Record<string, string> = {
  change_order_status: 'Статус заказа',
  change_production_status: 'Производственный статус заказа',
  change_details_production_status: 'Производственный статус деталей',
  clear_details_production_status: 'Снятый производственный статус деталей',
  map_order_status_to_details_production_status: 'Производственный статус деталей',
  map_production_status_to_order_status: 'Статус заказа',
  move_ldsp_board_card: 'Колонка доски «ЛДСП-работы»',
};

/** Entity types whose ids are technical (never shown): the journal names them by their label only. */
export const ID_LESS_ENTITY_TYPES = new Set(['auth_handoff', 'corel_connection', 'cad_sheet_plan', 'cad_sheet_drawing', 'cad_sheet_binding', 'cad_sheet_binding_import', 'db_reader_agent', 'cnc_chat_message', 'cnc_chat_sawn_signal']);

export function isBindingAudit(record: AuditLogEventDto) {
  return record.entityType === 'cad_sheet_binding' || record.entityType === 'cad_sheet_binding_import';
}

const ENTITY_LABELS: Record<string, string> = {
  cnc_chat_message: 'Сообщение чата CNC',
  cnc_chat_sawn_signal: 'Сигнал «Распилено»',
  cad_sheet_binding: 'Назначение для раскроя',
  cad_sheet_binding_import: 'Импорт назначений для раскроя',
  db_reader_agent: 'Агент чтения БД',
  cad_sheet_drawing: 'Чертёж CAD',
  cad_sheet_plan: 'Проект раскроя CAD',
  corel_connection: 'Подключение CorelDRAW',
  auth_handoff: 'Вход на доску задач',
  order: 'Заказ',
  order_detail: 'Деталь',
  detail: 'Деталь',
  client: 'Клиент',
  client_phone: 'Телефон клиента',
  payment: 'Платёж',
  deadline: 'Дедлайн',
  production_event: 'Производственное событие',
  user: 'Пользователь',
  employee: 'Сотрудник',
  direction: 'Направление',
  group: 'Группа',
  cut_job: 'Задание на раскрой',
  cut_group: 'Группа раскроя',
  cut_result: 'Результат раскроя',
  sheet_material_type: 'Тип листового материала',
  cnc_manual_svg_upload_file: 'Файл раскроя',
  cnc_manual_svg_telegram_send_request: 'Отправка файлов раскроя',
};

const FIELD_LABELS: Record<string, string> = {
  orderStatusId: 'Статус заказа',
  orderStatusName: 'Статус заказа',
  productionStatusId: 'Производственный статус заказа',
  productionStatusName: 'Производственный статус',
  orderProductionStatusId: 'Производственный статус заказа',
  productionStatusFromDetailsEnabled: 'Режим производственного статуса',
  paymentStatusId: 'Статус оплаты',
  paymentStatusName: 'Статус оплаты',
  managerId: 'Менеджер',
  responsibleEmployeeId: 'Ответственный сотрудник',
  designEngineerId: 'Инженер-конструктор',
  clientId: 'Клиент',
  orderId: 'Заказ',
  detailId: 'Деталь',
  amount: 'Сумма',
  paidAmount: 'Оплачено',
  finalAmount: 'Итоговая сумма',
  plannedCompletionDate: 'Плановая дата завершения',
  completedDate: 'Дата завершения',
  deadlineAt: 'Срок',
  title: 'Название',
  name: 'Название',
  note: 'Комментарий',
  comment: 'Комментарий',
};

const TECHNICAL_FIELD_NAMES = new Set([
  'version',
  'orderVersion',
  'requestId',
  'idempotencyKey',
  'auditId',
  'source',
  'action',
  'statusField',
  'statusDistributionBasis',
  'detailStatusDistribution',
  'beforeStatusDistribution',
  'afterStatusDistribution',
  'ruleConfigSnapshot',
  'snapshotHash',
  'deadlineEventId',
  'actionRuleId',
  'ruleVersionId',
  'accessVia',
  'assignmentSource',
  'userAgent',
  'ip',
  'metadata',
]);

const TECHNICAL_FIELD_PARTS = ['token', 'password', 'secret', 'hash', 'signature'];

export function buildAuditReadableSummary(record: AuditLogEventDto): AuditReadableSummary {
  const before = objectOrEmpty(record.before);
  const after = objectOrEmpty(record.after);
  const diff = objectOrEmpty(record.diff);
  const metadata = objectOrEmpty(record.metadata);

  const changes: AuditReadableChange[] = [];
  const notes: string[] = [];

  if (isBindingAudit(record)) {
    if (Number.isSafeInteger(metadata.count)) notes.push(`Позиций · ${metadata.count}`);
    if (Number.isSafeInteger(metadata.position)) notes.push(`Позиция · ${metadata.position}`);
    if (stringValue(after.title)) notes.push(`Шаблон · ${after.title}`);
    if (stringValue(after.version)) notes.push(`Версия · ${after.version}`);
    return { title: auditEventTitle(record.event, record.entityType), actor: auditActor(record), object: auditObject(record), changes, notes, related: [] };
  }
  if (record.entityType === 'cad_sheet_drawing') {
    const format = record.statusCode === 'tools' ? 'DXF по фрезам и параметрам' : record.statusCode === 'flat' ? 'DXF без слоёв' : 'SVG';
    notes.push(format);
    if (Number.isSafeInteger(metadata.itemCount)) notes.push(`Деталей · ${metadata.itemCount}`);
    return { title: auditEventTitle(record.event, record.entityType), actor: auditActor(record), object: auditObject(record), changes, notes, related: [] };
  }
  if (record.entityType === 'cad_sheet_plan') {
    for (const [field, label] of Object.entries({ revision: 'Версия', orders: 'Заказов', sheets: 'Листов', placements: 'Размещено' })) {
      if (Number.isSafeInteger(metadata[field])) notes.push(`${label} · ${metadata[field]}`);
    }
    return { title: auditEventTitle(record.event, record.entityType), actor: auditActor(record), object: auditObject(record), changes, notes, related: [] };
  }
  if (record.entityType === 'cnc_chat_message') addChatReactionChanges(metadata, changes);
  const paymentHandled = addPaymentSummary(record, before, after, diff, metadata, changes, notes);
  const bitrixHandled = addBitrixPaymentEffectSummary(record, before, after, metadata, changes, notes);
  addDetailTransferSummary(record, metadata, changes, notes);
  addStatusAutomationSummary(record, metadata, changes, notes);
  addStatusChange(record, before, after, diff, metadata, changes);
  addProductionModeChange(record, diff, before, after, changes);
  addManualSvgFileUploadSummary(record, metadata, changes, notes);
  if (!paymentHandled && !bitrixHandled) addGenericChanges(diff, changes);
  addDetailNotes(record, diff, metadata, notes);
  addSourceNote(record, metadata, notes);
  if (record.entityType === 'cut_job' && metadata.cutJobIdentitySource === 'current_record') {
    notes.push('Номер и название получены из сохранённого задания');
  }

  if (changes.length === 0 && record.event === 'orders.update') {
    notes.push('Изменены строки заказа');
  } else if (changes.length === 0 && record.entityType && ID_LESS_ENTITY_TYPES.has(record.entityType)) {
    // the event title says it all; no «изменено → изменено» row
  } else if (changes.length === 0) {
    changes.push({
      label: 'Изменение',
      before: readableFallbackValue(record.before),
      after: readableFallbackValue(record.after),
    });
  }

  return {
    title: auditEventTitle(record.event, record.entityType),
    actor: auditActor(record, metadata),
    object: auditObject(record, metadata),
    changes: dedupeChanges(changes).slice(0, paymentHandled ? 12 : 6),
    notes: dedupeStrings(notes).slice(0, 5),
    related: auditRelated(record),
  };
}

const PAYMENT_EVENTS = new Set(['payments.create', 'payments.update', 'payments.delete', 'payments.restore']);

const PAYMENT_ORIGIN_LABELS: Record<string, string> = {
  order_form: 'форма заказа',
  payment_command: 'раздел «Платежи»',
  snapshot_import: 'импорт',
  bitrix24_reverse_manual: 'Bitrix24 (вручную)',
  bitrix24_reverse_auto: 'Bitrix24 (автоматически)',
  bitrix24_widget: 'виджет Bitrix24',
};

type PaymentFieldKind = 'money' | 'date' | 'text' | 'order';

const PAYMENT_FIELDS: Array<{ field: string; label: string; kind: PaymentFieldKind }> = [
  { field: 'amount', label: 'Сумма', kind: 'money' },
  { field: 'paymentDate', label: 'Дата оплаты', kind: 'date' },
  { field: 'typePaidName', label: 'Тип оплаты', kind: 'text' },
  { field: 'notes', label: 'Примечание', kind: 'text' },
  { field: 'refKey1c', label: 'Ссылка 1С', kind: 'text' },
  { field: 'orderId', label: 'Заказ', kind: 'order' },
  { field: 'orderPaidAmount', label: 'Оплачено по заказу', kind: 'money' },
  { field: 'orderPaymentStatusName', label: 'Статус оплаты', kind: 'text' },
];

function addPaymentSummary(
  record: AuditLogEventDto,
  before: JsonObject,
  after: JsonObject,
  diff: JsonObject,
  metadata: JsonObject,
  changes: AuditReadableChange[],
  notes: string[],
): boolean {
  if (!PAYMENT_EVENTS.has(record.event)) return false;

  const hasDiff = Object.values(diff).some((value) => paymentPair(value) !== null);
  const pairFor = (field: string): { before: unknown; after: unknown } | null => {
    if (hasDiff) return paymentPair(diff[field]);
    const b = before[field];
    const a = after[field];
    if (b === undefined && a === undefined) return null;
    if (paymentValueKey(b) === paymentValueKey(a)) return null;
    return { before: b, after: a };
  };

  const isDelete = record.event === 'payments.delete';
  const isRestore = record.event === 'payments.restore';

  if (isRestore) notes.push('Платёж восстановлен');

  for (const { field, label, kind } of PAYMENT_FIELDS) {
    let pair = pairFor(field);
    if (field === 'orderId' && !pair) {
      const previousOrderId = numberValue(metadata.previousOrderId);
      const currentOrderId = numberValue(after.orderId);
      if (previousOrderId != null && currentOrderId != null && previousOrderId !== currentOrderId) {
        pair = { before: previousOrderId, after: currentOrderId };
      }
    }
    if (field === 'typePaidName' && !pair) {
      // Old records may only carry the type id.
      const idPair = pairFor('typePaidId');
      if (idPair && after.typePaidName === undefined && before.typePaidName === undefined) pair = idPair;
    }

    if (field === 'amount') {
      if (isDelete) {
        const prior = pair ? pair.before : before.amount ?? after.amount;
        changes.push({ label, before: formatPaymentValue('money', prior), after: 'удалена' });
        continue;
      }
      if (isRestore && !pair) {
        const current = after.amount ?? before.amount;
        if (current !== undefined) changes.push({ label, before: 'удалена', after: formatPaymentValue('money', current) });
        continue;
      }
    } else if (isDelete && (field === 'orderId' || !field.startsWith('order'))) {
      continue;
    }

    if (!pair) continue;
    changes.push({
      label,
      before: formatPaymentValue(kind, pair.before),
      after: formatPaymentValue(kind, pair.after),
    });
  }

  const origin = stringValue(metadata.origin);
  if (origin && PAYMENT_ORIGIN_LABELS[origin]) notes.push(`Источник: ${PAYMENT_ORIGIN_LABELS[origin]}`);
  return true;
}

function paymentPair(value: unknown): { before: unknown; after: unknown } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const object = value as JsonObject;
  if ('before' in object || 'after' in object) return { before: object.before, after: object.after };
  if ('from' in object || 'to' in object) return { before: object.from, after: object.to };
  return null;
}

function paymentValueKey(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function formatPaymentValue(kind: PaymentFieldKind, value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (kind === 'money') {
    const amount = numberValue(value);
    return amount == null ? String(value) : formatMoney(amount);
  }
  if (kind === 'order') return `#${String(value)}`;
  if (kind === 'date' && typeof value === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (match) return `${match[3]}.${match[2]}.${match[1]}`;
  }
  return typeof value === 'string' ? value.trim() || '—' : formatAuditValue(value);
}

function formatMoney(amount: number): string {
  const [integer, fraction] = Math.abs(amount).toFixed(2).split('.');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const sign = amount < 0 ? '-' : '';
  return fraction === '00' ? `${sign}${grouped}` : `${sign}${grouped},${fraction}`;
}

const NOTIFICATION_COMMENT_TEXT: Record<string, string> = {
  created: 'добавлен',
  resolved: 'добавлен',
  unknown: 'не удалось подтвердить',
  failed: 'не добавлен',
};

const NOTIFICATION_NOTIFY_TEXT: Record<string, string> = {
  sent: 'отправлено',
  unknown: 'не удалось подтвердить',
  no_scope: 'нет права «Чат и уведомления» у вебхука',
  no_recipient: 'у сделки нет ответственного',
  failed: 'не отправлено',
};

function addBitrixPaymentEffectSummary(
  record: AuditLogEventDto,
  before: JsonObject,
  after: JsonObject,
  metadata: JsonObject,
  changes: AuditReadableChange[],
  notes: string[],
): boolean {
  const error = stringValue(metadata.error);
  switch (record.event) {
    case 'crm_sync.payment_paid_reset_completed': {
      const outcome = stringValue(after.outcome) ?? stringValue(after.action);
      if (outcome === 'applied' || outcome === 'update') {
        const from = formatPaymentValue('money', before.bitrixSum ?? before.bitrixSumBefore);
        const to = formatPaymentValue('money', after.bitrixSum ?? after.targetSum);
        changes.push({ label: 'Сумма оплаты в Bitrix', before: from, after: to });
        notes.push(`Bitrix: сумма оплаты исправлена ${from} → ${to}`);
      } else if (outcome === 'deleted' || outcome === 'delete') {
        changes.push({ label: 'Оплата в Bitrix', before: 'была', after: 'удалена' });
        notes.push('Bitrix: оплата удалена');
      } else if (outcome === 'remote_missing') {
        changes.push({ label: 'Оплата в Bitrix', before: 'отсутствовала', after: 'отсутствует' });
        notes.push('Bitrix: оплата уже отсутствовала');
      } else {
        notes.push('Bitrix: оплата обновлена');
      }
      return true;
    }
    case 'crm_sync.payment_paid_reset_stuck':
      if (error) notes.push(`Ошибка: ${error}`);
      return true;
    case 'crm_sync.payment_card_closed':
      changes.push({ label: 'Карточка «Поступила оплата»', before: 'открыта', after: 'закрыта' });
      notes.push('Bitrix: закрыта карточка «Поступила оплата»');
      return true;
    case 'crm_sync.payment_card_close_failed':
      notes.push('Bitrix: не удалось закрыть карточку оплаты');
      if (error) notes.push(`Ошибка: ${error}`);
      return true;
    case 'crm_sync.payment_card_close_requested':
      notes.push('Bitrix: запрошено закрытие карточки оплаты');
      return true;
    case 'crm_sync.payment_notification_sent':
    case 'crm_sync.payment_notification_failed':
    case 'crm_sync.payment_notification_skipped': {
      const comment = NOTIFICATION_COMMENT_TEXT[String(after.commentState ?? '')];
      const notify = NOTIFICATION_NOTIFY_TEXT[String(metadata.notifyOutcome ?? after.notifyState ?? '')];
      if (record.event === 'crm_sync.payment_notification_skipped') {
        notes.push(metadata.skipReason === 'no_deal'
          ? 'Bitrix: у заказа нет сделки — уведомление не отправлено'
          : 'Bitrix: уведомление устарело и не отправлено');
        return true;
      }
      if (comment) notes.push(`Комментарий в сделке: ${comment}`);
      if (notify) notes.push(`Уведомление ответственному: ${notify}`);
      if (metadata.syncIncomplete === true) notes.push('Оплата в Bitrix к этому моменту ещё не была обновлена');
      return true;
    }
    default:
      return false;
  }
}

function addStatusAutomationSummary(
  record: AuditLogEventDto,
  metadata: JsonObject,
  changes: AuditReadableChange[],
  notes: string[],
): void {
  if (record.event !== 'status_automation.rule_applied') return;

  const ruleName = stringValue(metadata.ruleName) ?? 'без названия';
  const ruleId = numericEntityId(record.entityId);
  notes.push(`Правило: ${ruleName}${ruleId == null ? '' : ` (#${ruleId})`}`);

  const triggerEvent = stringValue(metadata.eventType);
  if (triggerEvent) {
    notes.push(`Сработало после: ${STATUS_AUTOMATION_TRIGGER_LABELS[triggerEvent] ?? humanizeToken(triggerEvent).toLocaleLowerCase('ru-RU')}`);
  }

  const statusCommand = objectOrEmpty(metadata.statusCommand);
  const commandEvent = stringValue(statusCommand.event);
  if (stringValue(metadata.actionType) === 'move_ldsp_board_card') {
    const stage = (value: unknown): string => LDSP_BOARD_STAGE_LABELS[stringValue(value) ?? ''] ?? '—';
    const folderName = stringValue(metadata.folderName);
    if (folderName) notes.push(`Заказ Базис-распила: ${folderName}`);
    changes.push({ label: STATUS_AUTOMATION_ACTION_LABELS.move_ldsp_board_card, before: stage(metadata.fromStage), after: stage(metadata.ldspStage) });
    return;
  }
  if (!commandEvent) {
    const actionType = stringValue(metadata.actionType);
    const targetStatusId = numberValue(metadata.targetStatusId);
    changes.push({
      label: actionType ? STATUS_AUTOMATION_ACTION_LABELS[actionType] ?? humanizeToken(actionType) : 'Целевой статус',
      before: 'связанная запись недоступна',
      after: targetStatusId == null ? 'не указан' : `#${targetStatusId}`,
    });
    return;
  }

  const commandDiff = objectOrEmpty(statusCommand.diff);
  const statusCatalog = objectOrEmpty(statusCommand.statusCatalog);
  if (commandEvent === 'orders.detail_production_status_batch_change') {
    const beforeDistribution = commandDiff.beforeStatusDistribution;
    const afterDistribution = commandDiff.afterStatusDistribution;
    changes.push({
      label: 'Производственный статус деталей',
      before: formatStatusDistribution(beforeDistribution, statusCatalog),
      after: formatStatusDistribution(afterDistribution, statusCatalog),
    });
    const affectedDetailCount = numberValue(commandDiff.affectedDetailCount);
    if (affectedDetailCount != null) notes.push(`Изменено деталей: ${affectedDetailCount}`);
    return;
  }

  if (commandEvent === 'orders.detail_production_status_auto_change') {
    // «Базис» rules (card sync, a rule's «Новый»/«Отрисован» on Bazis-card details): per-detail transitions
    const counts = new Map<string, number>();
    for (const item of Array.isArray(commandDiff.transitions) ? commandDiff.transitions : []) {
      const transition = objectOrEmpty(item);
      const key = `${detailStatusCodeLabel(stringValue(transition.from))}→${detailStatusCodeLabel(stringValue(transition.to))}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [key, count] of counts) {
      const [before, after] = key.split('→');
      changes.push({ label: 'Производственный статус деталей', before: `${before} × ${count}`, after: `${after} × ${count}` });
    }
    const affectedDetailCount = numberValue(commandDiff.affectedDetailCount);
    if (affectedDetailCount != null) notes.push(`Изменено деталей: ${affectedDetailCount}`);
    return;
  }

  const config = STATUS_EVENT_CONFIG[commandEvent];
  if (!config) return;
  const statusPair = objectOrEmpty(commandDiff[`${config.statusPrefix}Id`]);
  const beforeId = numberValue(statusPair.before);
  const afterId = numberValue(statusPair.after) ?? numberValue(statusCommand.statusId);
  changes.push({
    label: config.changeLabel,
    before: statusCatalogLabel(beforeId, statusCatalog),
    after: statusCatalogLabel(
      afterId,
      statusCatalog,
      stringValue(statusCommand.statusName),
      stringValue(statusCommand.statusCode),
    ),
  });
}

const DETAIL_STATUS_CODE_LABELS: Record<string, string> = { new: 'Новый', drawn: 'Отрисован', saw: 'Базис' };
function detailStatusCodeLabel(code: string | null | undefined): string {
  if (!code) return 'не указан';
  return DETAIL_STATUS_CODE_LABELS[code] ? `${DETAIL_STATUS_CODE_LABELS[code]} (${code})` : code;
}

function formatStatusDistribution(value: unknown, catalog: JsonObject): string {
  const distribution = objectOrEmpty(value);
  const entries = Object.entries(distribution)
    .map(([statusId, count]) => {
      const numericCount = numberValue(count);
      if (numericCount == null) return null;
      return `${statusCatalogLabel(numberValue(statusId), catalog)} × ${numericCount}`;
    })
    .filter((entry): entry is string => entry !== null);
  return entries.length > 0 ? entries.join('; ') : 'не указано';
}

function statusCatalogLabel(
  statusId: number | undefined,
  catalog: JsonObject,
  fallbackName?: string,
  fallbackCode?: string,
): string {
  const status = statusId == null ? {} : objectOrEmpty(catalog[String(statusId)]);
  const name = stringValue(status.name) ?? fallbackName;
  const code = stringValue(status.code) ?? fallbackCode;
  if (name && code) return `${name} (${code})`;
  if (name) return name;
  if (code) return code;
  return statusId == null ? 'не указан' : `#${statusId}`;
}

export function auditActor(record: AuditLogEventDto, metadata?: JsonObject): string {
  if (record.username) {
    return record.role ? `${record.username} (${record.role})` : record.username;
  }
  if (record.entityType === 'corel_connection' || record.entityType === 'cad_sheet_plan' || record.entityType === 'cad_sheet_drawing' || record.entityType === 'cnc_chat_message' || isBindingAudit(record)) return '—';
  if (record.userId != null) return `Пользователь #${record.userId}`;

  const meta = metadata ?? objectOrEmpty(record.metadata);
  const systemActor = objectOrEmpty(meta.systemActor);
  const systemLabel = stringValue(systemActor.actorLabel) ?? stringValue(meta.actorLabel);
  if (systemLabel) return systemLabel;

  if (record.event.startsWith('crm_sync.')) return 'Синхронизация с Bitrix (автоматически)';
  if (record.source?.includes('automation')) return 'Автоматизация';
  if (record.source?.includes('deadline')) return 'Система дедлайнов';
  return 'Система';
}

export function auditObject(record: AuditLogEventDto, metadata?: JsonObject): string {
  if (isBindingAudit(record)) return 'Заказ ' + (record.relatedOrderName?.trim() || '—');
  if (record.entityType === 'cad_sheet_drawing') return 'Чертёж CAD';
  if (record.entityType === 'cad_sheet_plan') return 'Проект раскроя CAD';
  if (record.entityType === 'corel_connection') return 'Подключение CorelDRAW';
  if (record.entityType === 'cnc_chat_message') return 'Сообщение чата CNC';
  if (record.entityType === 'db_reader_agent') {
    // the agent by its name from the audit snapshot, never its internal id
    const name = stringValue(objectOrEmpty(record.after).name) ?? stringValue(objectOrEmpty(record.before).name);
    return name ? `Агент чтения БД «${name}»` : 'Агент чтения БД';
  }
  const meta = metadata ?? objectOrEmpty(record.metadata);
  if (record.entityType === 'cut_job') {
    const number = stringValue(meta.cutJobDisplayNumber);
    const name = stringValue(meta.cutJobName);
    const id = record.entityId ?? 'не сохранён';
    const label = number
      ? `Задание на раскрой №${number} (ID: ${id})`
      : `Задание на раскрой (ID: ${id}; номер не сохранён)`;
    return name ? `${label} — ${name}` : label;
  }
  if (record.event === 'orders.detail_transfer') {
    return detailTransferRouteLabel(record, meta);
  }

  if (isDetailEntityType(record.entityType)) {
    return detailEntityLabel(
      numericEntityId(record.entityId),
      record.entityDetailNumber ?? numberValue(meta.detailNumber)
    );
  }

  if (record.entityType === 'client') {
    return clientEntityLabel(numericEntityId(record.entityId), record.entityName);
  }

  const orderId =
    record.relatedOrderId ??
    (record.entityType === 'order' ? numericEntityId(record.entityId) : undefined) ??
    numberValue(meta.orderId);
  if (orderId != null) {
    const orderName =
      (record.relatedOrderId === orderId ? record.relatedOrderName : null) ??
      (record.entityType === 'order' ? record.entityName : null) ??
      stringValue(meta.orderName);
    return orderEntityLabel(orderId, orderName);
  }

  if (record.entityType) {
    return auditEntityLabel(record.entityType, record.entityId, record.entityName, record.entityDetailNumber);
  }

  const clientId = record.relatedClientId ?? numberValue(meta.clientId);
  if (clientId != null) return clientEntityLabel(clientId, record.relatedClientName ?? stringValue(meta.clientName));

  return 'Объект не указан';
}

function addDetailTransferSummary(
  record: AuditLogEventDto,
  metadata: JsonObject,
  changes: AuditReadableChange[],
  notes: string[]
): void {
  if (record.event !== 'orders.detail_transfer') return;

  const source = detailTransferOrderLabel(
    numberValue(metadata.sourceOrderId) ?? numericEntityId(record.entityId),
    stringValue(metadata.sourceOrderName) ??
      (record.entityType === 'order' ? record.entityName ?? undefined : undefined)
  );
  const target = detailTransferOrderLabel(
    numberValue(metadata.targetOrderId) ?? record.relatedOrderId ?? undefined,
    stringValue(metadata.targetOrderName) ?? record.relatedOrderName ?? undefined
  );
  const details = formatTransferDetailList(metadata);

  changes.push({
    label: 'Детали',
    before: source,
    after: target,
  });
  if (details) notes.push(`Какие детали: ${details}`);
  notes.push(`Из заказа: ${source}`);
  notes.push(`В заказ: ${target}`);
}

function addStatusChange(
  record: AuditLogEventDto,
  before: JsonObject,
  after: JsonObject,
  diff: JsonObject,
  metadata: JsonObject,
  changes: AuditReadableChange[]
): void {
  const config = STATUS_EVENT_CONFIG[record.event];
  if (!config) return;

  const beforeStatus = statusLabel(record, 'before', config, before, after, diff, metadata);
  const afterStatus = statusLabel(record, 'after', config, before, after, diff, metadata);

  changes.push({
    label: config.changeLabel,
    before: beforeStatus,
    after: afterStatus,
  });
}

function addProductionModeChange(
  record: AuditLogEventDto,
  diff: JsonObject,
  before: JsonObject,
  after: JsonObject,
  changes: AuditReadableChange[]
): void {
  if (
    record.event !== 'orders.production_status_mode_restore' &&
    record.event !== 'orders.production_status_mode_manual' &&
    !isDiffPair(diff.productionStatusFromDetailsEnabled)
  ) {
    return;
  }

  const pair = isDiffPair(diff.productionStatusFromDetailsEnabled)
    ? diff.productionStatusFromDetailsEnabled
    : {
        before: before.productionStatusFromDetailsEnabled,
        after: after.productionStatusFromDetailsEnabled,
      };

  if (pair.before === undefined && pair.after === undefined) return;

  changes.push({
    label: FIELD_LABELS.productionStatusFromDetailsEnabled,
    before: formatFieldValue('productionStatusFromDetailsEnabled', pair.before),
    after: formatFieldValue('productionStatusFromDetailsEnabled', pair.after),
  });
}

function addManualSvgFileUploadSummary(
  record: AuditLogEventDto,
  metadata: JsonObject,
  changes: AuditReadableChange[],
  notes: string[],
): void {
  if (record.event !== 'cnc.manual_svg_upload.file_uploaded') return;
  const fileName = stringValue(metadata.fileName) ?? stringValue(metadata.originalFileName) ?? 'файл';
  const kind = stringValue(metadata.fileKind);
  const sizeBytes = numberValue(metadata.sizeBytes);
  const generated = metadata.generated === true;
  changes.push({
    label: 'Файл',
    before: '—',
    after: `${manualSvgFileKindLabel(kind)} ${fileName}`,
  });
  if (sizeBytes != null) notes.push(`Размер: ${formatBytes(sizeBytes)}`);
  if (generated) notes.push('Скрин создан из SVG');
  const cutJobNumber = stringValue(metadata.cutJobDisplayNumber);
  if (cutJobNumber) notes.push(`Раскрой: ${formatDisplayNumber(cutJobNumber)}`);
}

function addGenericChanges(diff: JsonObject, changes: AuditReadableChange[]): void {
  const existingLabels = new Set(changes.map((change) => change.label));

  for (const [field, value] of Object.entries(diff)) {
    if (!isDiffPair(value)) continue;
    if (isTechnicalField(field)) continue;

    const label = fieldLabel(field);
    if (existingLabels.has(label)) continue;

    changes.push({
      label,
      before: formatFieldValue(field, value.before),
      after: formatFieldValue(field, value.after),
    });
    existingLabels.add(label);
  }
}

function addDetailNotes(record: AuditLogEventDto, diff: JsonObject, metadata: JsonObject, notes: string[]): void {
  const detailIds = numericArray(diff.detailIds) ?? numericArray(metadata.detailIds);
  const changedDetailIds = numericArray(diff.changedDetailIds) ?? numericArray(metadata.changedDetailIds);
  const selectedDetailCount = numberValue(diff.selectedDetailCount) ?? numberValue(metadata.selectedDetailCount);
  const affectedDetailCount = numberValue(diff.affectedDetailCount) ?? numberValue(metadata.affectedDetailCount);
  const detailLabelsById = detailLabels(record, metadata);

  if (selectedDetailCount != null) notes.push(`Выбрано деталей: ${selectedDetailCount}`);
  if (affectedDetailCount != null) notes.push(`Изменено деталей: ${affectedDetailCount}`);
  if (detailIds && detailIds.length > 0) notes.push(`Детали: ${formatDetailIdList(detailIds, detailLabelsById)}`);
  if (!detailIds && changedDetailIds && changedDetailIds.length > 0) {
    notes.push(`Изменённые детали: ${formatDetailIdList(changedDetailIds, detailLabelsById)}`);
  }
}

function addSourceNote(record: AuditLogEventDto, metadata: JsonObject, notes: string[]): void {
  const origin = stringValue(metadata.origin);
  if (origin === 'automation' || record.source?.includes('automation')) {
    notes.push('Источник: автоматизация');
    return;
  }

  const systemActor = objectOrEmpty(metadata.systemActor);
  if (record.userId == null && (record.source?.includes('deadline') || systemActor.actorLabel)) {
    notes.push('Источник: системное правило');
  }
}

function statusLabel(
  record: AuditLogEventDto,
  side: 'before' | 'after',
  config: StatusEventConfig,
  before: JsonObject,
  after: JsonObject,
  diff: JsonObject,
  metadata: JsonObject
): string {
  const container = side === 'before' ? before : after;
  const pair = diff[`${config.statusPrefix}Id`];
  const pairValue = isDiffPair(pair) ? pair[side] : undefined;
  const capitalizedPrefix = capitalize(config.statusPrefix);
  const previousId = side === 'before' ? metadata[`previous${capitalizedPrefix}Id`] : undefined;
  const previousName = side === 'before' ? stringValue(metadata[`previous${capitalizedPrefix}Name`]) : undefined;
  const previousCode = side === 'before' ? stringValue(metadata[`previous${capitalizedPrefix}Code`]) : undefined;
  const targetName = side === 'after' ? stringValue(metadata[`${config.statusPrefix}Name`]) : undefined;
  const targetCode = side === 'after' ? stringValue(metadata[`${config.statusPrefix}Code`]) : undefined;
  const rawId =
    pairValue ??
    container[`${config.statusPrefix}Id`] ??
    previousId ??
    (side === 'after' ? record.statusId : undefined);
  const name =
    stringValue(container[`${config.statusPrefix}Name`]) ??
    previousName ??
    targetName ??
    (side === 'after' ? record.statusName ?? undefined : undefined);
  const code =
    stringValue(container[`${config.statusPrefix}Code`]) ??
    previousCode ??
    targetCode ??
    (side === 'after' ? record.statusCode ?? undefined : undefined);

  if (name && code) return `${name} (${code})`;
  if (name) return name;
  if (code) return code;
  if (rawId !== undefined && rawId !== null) return `#${String(rawId)}`;
  if (side === 'before' && config.genericBeforeLabel) return config.genericBeforeLabel;
  return 'не указано';
}

function auditRelated(record: AuditLogEventDto): string[] {
  if (record.entityType === 'corel_connection') {
    return record.relatedOrderId == null && !record.relatedOrderName ? [] : ['Заказ ' + (record.relatedOrderName?.trim() || '—')];
  }
  const related: string[] = [];
  pushOrderRelated(related, record.relatedOrderId, record.relatedOrderName);
  pushClientRelated(related, record.relatedClientId, record.relatedClientName);
  pushRelated(related, 'Платёж', record.relatedPaymentId);
  pushRelated(related, 'Дедлайн', record.relatedDeadlineId);
  pushRelated(related, 'Произв. событие', record.relatedProductionEventId);
  // never the id (ERP rule «без ID»): the name, else a dash
  if (record.relatedUserId != null) related.push(`Пользователь ${stringValue(record.relatedUserName) ?? '—'}`);

  for (const entity of record.relatedEntities ?? []) {
    related.push(relatedEntityLabel(entity));
  }

  return dedupeStrings(related);
}

function pushRelated(parts: string[], label: string, id: number | null | undefined): void {
  if (id != null) parts.push(`${label} #${id}`);
}

function pushOrderRelated(parts: string[], id: number | null | undefined, orderName?: string | null): void {
  if (id != null || orderName) parts.push(orderEntityLabel(id ?? undefined, orderName ?? undefined));
}

function pushClientRelated(parts: string[], id: number | null | undefined, clientName?: string | null): void {
  if (id != null || clientName) parts.push(clientEntityLabel(id ?? undefined, clientName ?? undefined));
}

function relatedEntityLabel(entity: AuditRelatedEntity): string {
  return auditEntityLabel(entity.entityType, String(entity.entityId), entity.entityName, entity.detailNumber);
}

function auditEntityLabel(
  entityType: string,
  entityId: string | null,
  entityName?: string | null,
  detailNumber?: number | null
): string {
  if (entityType === 'order') return orderEntityLabel(numberValue(entityId), entityName ?? undefined);
  if (entityType === 'client') return clientEntityLabel(numberValue(entityId), entityName ?? undefined);
  if (isDetailEntityType(entityType)) {
    return detailEntityLabel(numberValue(entityId), detailNumber ?? undefined);
  }

  const label = ENTITY_LABELS[entityType] ?? humanizeToken(entityType);
  // internal record without a human name: its label only (the id stays for filtering, not for display)
  if (ID_LESS_ENTITY_TYPES.has(entityType)) return label;
  const name = stringValue(entityName);
  if (entityId && name) return `${label} ${name} (#${entityId})`;
  if (entityId) return `${label} #${entityId}`;
  return label;
}

function orderEntityLabel(orderId: number | null | undefined, orderName?: string | null): string {
  const name = stringValue(orderName);
  if (name && orderId != null) return `Заказ ${name} (#${orderId})`;
  if (name) return `Заказ ${name}`;
  if (orderId != null) return `Заказ #${orderId}`;
  return 'Заказ';
}

function clientEntityLabel(clientId: number | null | undefined, clientName?: string | null): string {
  const name = stringValue(clientName);
  if (name && clientId != null) return `Клиент ${name} (#${clientId})`;
  if (name) return `Клиент ${name}`;
  if (clientId != null) return `Клиент #${clientId}`;
  return 'Клиент';
}

function detailEntityLabel(detailId: number | null | undefined, detailNumber?: number | null): string {
  if (detailNumber != null && detailId != null) return `Деталь №${detailNumber} (#${detailId})`;
  if (detailNumber != null) return `Деталь №${detailNumber}`;
  if (detailId != null) return `Деталь #${detailId}`;
  return 'Деталь';
}

function isDetailEntityType(entityType: string | null | undefined): boolean {
  return entityType === 'order_detail' || entityType === 'detail';
}

function detailTransferRouteLabel(record: AuditLogEventDto, metadata: JsonObject): string {
  const source = detailTransferOrderLabel(
    numberValue(metadata.sourceOrderId) ?? numericEntityId(record.entityId),
    stringValue(metadata.sourceOrderName) ??
      (record.entityType === 'order' ? record.entityName ?? undefined : undefined)
  );
  const target = detailTransferOrderLabel(
    numberValue(metadata.targetOrderId) ?? record.relatedOrderId ?? undefined,
    stringValue(metadata.targetOrderName) ?? record.relatedOrderName ?? undefined
  );
  return `${source} → ${target}`;
}

function detailTransferOrderLabel(orderId: number | undefined, orderName: string | undefined): string {
  if (orderId != null) return orderEntityLabel(orderId, orderName);
  if (orderName) return `Заказ ${orderName}`;
  return 'заказ не указан';
}

function numericEntityId(entityId: string | null): number | undefined {
  return numberValue(entityId);
}

function formatTransferDetailList(metadata: JsonObject): string | null {
  const movedDetails = Array.isArray(metadata.movedDetails) ? metadata.movedDetails : [];
  if (movedDetails.length > 0) {
    const labels = movedDetails.map(formatTransferDetail).filter((label): label is string => Boolean(label));
    if (labels.length > 0) {
      const visible = labels.slice(0, 6);
      const suffix = labels.length > visible.length ? ` и ещё ${labels.length - visible.length}` : '';
      return `${visible.join(', ')}${suffix}`;
    }
  }

  const ids = numericArray(metadata.movedDetailIds) ?? numericArray(metadata.detailIds);
  return ids ? formatIdList(ids) : null;
}

function formatTransferDetail(value: unknown): string | null {
  const detail = objectOrEmpty(value);
  const detailId = numberValue(detail.detailId);
  const sourceNumber = numberValue(detail.sourceDetailNumber);
  const targetNumber = numberValue(detail.targetDetailNumber);
  const numberPart =
    sourceNumber != null && targetNumber != null && sourceNumber !== targetNumber
      ? `№${sourceNumber}→№${targetNumber}`
      : sourceNumber != null
      ? `№${sourceNumber}`
      : targetNumber != null
      ? `№${targetNumber}`
      : null;
  const idPart = detailId != null ? `(#${detailId})` : null;
  const sizePart = formatTransferDetailSize(detail);
  const main = numberPart
    ? ['Деталь', numberPart, idPart].filter(Boolean).join(' ')
    : detailId != null
    ? `Деталь #${detailId}`
    : null;
  if (!main && !sizePart) return null;
  return sizePart ? `${main || 'деталь'} (${sizePart})` : main;
}

function formatTransferDetailSize(detail: JsonObject): string | null {
  const height = numberValue(detail.height);
  const width = numberValue(detail.width);
  const quantity = numberValue(detail.quantity);
  if (height == null || width == null || quantity == null) return null;
  return `${height}x${width} x${quantity}`;
}

function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? humanizeToken(field);
}

function formatFieldValue(field: string, value: unknown): string {
  if (field === 'productionStatusFromDetailsEnabled') {
    if (value === true) return 'Авто по деталям';
    if (value === false) return 'Ручной';
  }

  if (field.endsWith('Id') && (typeof value === 'number' || typeof value === 'string')) {
    return `#${String(value)}`;
  }

  return formatAuditValue(value);
}

export function formatAuditValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'не указано';
  if (typeof value === 'boolean') return value ? 'Да' : 'Нет';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'string') return formatStringValue(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return 'пусто';
    if (value.every((item) => typeof item === 'number' || typeof item === 'string')) {
      return formatIdList(value);
    }
    return `список: ${value.length}`;
  }

  const object = objectOrEmpty(value);
  const named =
    stringValue(object.name) ??
    stringValue(object.title) ??
    stringValue(object.orderStatusName) ??
    stringValue(object.productionStatusName) ??
    stringValue(object.paymentStatusName);
  return named ?? 'изменено';
}

function readableFallbackValue(value: unknown): string {
  if (value === null || value === undefined) return 'нет данных';
  return formatAuditValue(value);
}

function formatStringValue(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return 'пусто';

  const maybeDate = Date.parse(trimmed);
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed) && Number.isFinite(maybeDate)) {
    return new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(trimmed));
  }

  return trimmed;
}

function manualSvgFileKindLabel(kind: string | undefined): string {
  if (kind === 'svg') return 'SVG';
  if (kind === 'gcode') return 'G-code';
  if (kind === 'screenshot') return 'скрин';
  return 'файл';
}

function formatDisplayNumber(value: string): string {
  const normalized = value.trim();
  if (!normalized) return '—';
  if (normalized.startsWith('№')) return normalized;
  if (normalized.startsWith('#')) {
    const withoutHash = normalized.slice(1).trim();
    return withoutHash ? `№${withoutHash}` : normalized;
  }
  return `№${normalized}`;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 Б';
  if (value < 1024) return `${value} Б`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} КБ`;
  return `${(value / 1024 / 1024).toFixed(1)} МБ`;
}

function humanizeToken(value: string): string {
  const withSpaces = value
    .replace(/[_-]+/g, ' ')
    .replace(/([a-zа-яё])([A-ZА-ЯЁ])/g, '$1 $2')
    .trim()
    .toLocaleLowerCase('ru-RU');
  return withSpaces.charAt(0).toLocaleUpperCase('ru-RU') + withSpaces.slice(1);
}

function isTechnicalField(field: string): boolean {
  if (TECHNICAL_FIELD_NAMES.has(field)) return true;
  const normalized = field.toLocaleLowerCase('ru-RU');
  return TECHNICAL_FIELD_PARTS.some((part) => normalized.includes(part));
}

function isDiffPair(value: unknown): value is { before: unknown; after: unknown } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return 'before' in value || 'after' in value;
}

function objectOrEmpty(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as JsonObject;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function numericArray(value: unknown): Array<number | string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = value.filter((item): item is number | string => typeof item === 'number' || typeof item === 'string');
  return ids.length > 0 ? ids : undefined;
}

function detailLabels(record: AuditLogEventDto, metadata: JsonObject): Map<string, string> {
  const labels = new Map<string, string>();

  const recordDetailId = isDetailEntityType(record.entityType) ? numericEntityId(record.entityId) : undefined;
  if (recordDetailId != null) {
    labels.set(
      String(recordDetailId),
      detailEntityLabel(recordDetailId, record.entityDetailNumber ?? numberValue(metadata.detailNumber))
    );
  }

  const metadataDetailId = numberValue(metadata.detailId);
  if (metadataDetailId != null && !labels.has(String(metadataDetailId))) {
    labels.set(String(metadataDetailId), detailEntityLabel(metadataDetailId, numberValue(metadata.detailNumber)));
  }

  for (const entity of record.relatedEntities ?? []) {
    if (!isDetailEntityType(entity.entityType)) continue;
    labels.set(String(entity.entityId), detailEntityLabel(entity.entityId, entity.detailNumber));
  }

  return labels;
}

function formatDetailIdList(ids: Array<number | string>, labelsById: Map<string, string>): string {
  const visible = ids.slice(0, 8).map((id) => labelsById.get(String(id)) ?? `#${String(id)}`);
  const suffix = ids.length > visible.length ? ` и ещё ${ids.length - visible.length}` : '';
  return `${visible.join(', ')}${suffix}`;
}

function formatIdList(ids: Array<number | string>): string {
  const visible = ids.slice(0, 8).map((id) => `#${String(id)}`);
  const suffix = ids.length > visible.length ? ` и ещё ${ids.length - visible.length}` : '';
  return `${visible.join(', ')}${suffix}`;
}

/** «Реакция: 👍 → 💯»; an unknown reading is named so. */
function addChatReactionChanges(metadata: Record<string, unknown>, changes: AuditReadableChange[]): void {
  if (!Array.isArray(metadata.changes)) return;
  const text = (value: unknown) => (Array.isArray(value) && value.length > 0 ? value.map(String).join(' ') : 'неизвестно');
  for (const item of metadata.changes) {
    const change = objectOrEmpty(item);
    changes.push({ label: 'Реакция', before: text(change.before), after: text(change.after) });
  }
}

function dedupeChanges(changes: AuditReadableChange[]): AuditReadableChange[] {
  const seen = new Set<string>();
  return changes.filter((change) => {
    const key = `${change.label}|${change.before}|${change.after}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    if (!value || seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
