import type {
  CreateStatusAutomationRuleRequest,
  StatusAutomationActionType,
  StatusAutomationConditionsDto,
  StatusAutomationEventType,
  StatusAutomationEventTypeDto,
  StatusAutomationOrderSource,
  StatusAutomationRuleDto,
  LdspAutomationStage,
  StatusAutomationStatusMappingEntryDto,
  UpdateStatusAutomationRuleRequest,
} from '../../../api/types/statusAutomationApi.types';
import { LDSP_AUTOMATION_STAGE_LABELS, LDSP_AUTOMATION_STAGES } from '../../../api/types/statusAutomationApi.types';

export interface StatusAutomationEventSelectGroup {
  label: string;
  options: Array<{ value: StatusAutomationEventType; label: string }>;
}

const EVENT_GROUPS = [
  { key: 'messages', label: 'Входящие сообщения' },
  { key: 'order', label: 'Заказ' },
  { key: 'dates', label: 'Даты' },
  { key: 'statuses', label: 'Статусы' },
  { key: 'production', label: 'Производство' },
  { key: 'payments', label: 'Оплаты' },
  { key: 'other', label: 'Другие' },
] as const;

const LEGACY_EVENT_GROUPS: Partial<Record<StatusAutomationEventType, Exclude<(typeof EVENT_GROUPS)[number]['key'], 'other'>>> = {
  'order.created': 'order',
  'order.updated': 'order',
  'order.planned_completion_date_changed': 'dates',
  'order.status_changed': 'statuses',
  'order.production_status_changed': 'statuses',
  'mdf.order_machine_files_present': 'production',
  'payment.created': 'payments',
  'order.payment_status_changed': 'payments',
};

export function buildEventTypeSelectOptions(
  eventTypes: readonly StatusAutomationEventTypeDto[],
): StatusAutomationEventSelectGroup[] {
  return EVENT_GROUPS.map((group) => ({
    label: group.label,
    options: eventTypes
      .filter((eventType) => (eventType.group ?? LEGACY_EVENT_GROUPS[eventType.eventType] ?? 'other') === group.key)
      .map((eventType) => ({ value: eventType.eventType, label: eventType.title })),
  })).filter((group) => group.options.length > 0);
}

export interface StatusAutomationCatalogs {
  orderStatusNames: Map<number, string>;
  paymentStatusNames: Map<number, string>;
  productionStatusNames: Map<number, string>;
}

export interface StatusAutomationStatusCatalog {
  orderStatusIds: ReadonlySet<number>;
  activeOrderStatusIds: ReadonlySet<number>;
  paymentStatusIds: ReadonlySet<number>;
  productionStatusIds: ReadonlySet<number>;
  activeProductionStatusIds: ReadonlySet<number>;
}

export interface StatusAutomationRulesExportFile {
  schema: 'erp.statusAutomationRules.v1';
  exportedAt: string;
  rules: CreateStatusAutomationRuleRequest[];
}

export interface StatusAutomationImportIssue {
  index: number;
  name: string;
  reasons: string[];
}

export interface StatusAutomationImportReadyRule {
  index: number;
  name: string;
  rule: CreateStatusAutomationRuleRequest;
}

export interface StatusAutomationImportPlan {
  rulesToCreate: StatusAutomationImportReadyRule[];
  skippedDuplicates: StatusAutomationImportIssue[];
  failedRules: StatusAutomationImportIssue[];
}

export interface StatusAutomationFormValues {
  name: string;
  eventType: StatusAutomationEventType;
  actionType: StatusAutomationActionType;
  targetStatusId: number | null;
  statusMappingEntries?: StatusAutomationStatusMappingEntryDto[];
  detailTransitionMode?: 'set_exact' | 'advance_only';
  /** Column of the «ЛДСП-работы» board for `move_ldsp_board_card`. */
  ldspStage?: LdspAutomationStage;
  currentOrderStatusIn?: number[];
  currentOrderStatusNotIn?: number[];
  previousOrderStatusIn?: number[];
  currentPaymentStatusIn?: number[];
  currentPaymentStatusNotIn?: number[];
  currentProductionStatusIn?: number[];
  currentProductionStatusNotIn?: number[];
  anyProductionStatusIn?: number[];
  paidShareGte?: number;
  orderSourceIn?: StatusAutomationOrderSource[];
  signalCodeIn?: string[];
  firstPaymentOnly?: boolean;
  priority: number;
  isEnabled: boolean;
}

export const STATUS_AUTOMATION_CONDITION_KEYS = [
  'signalCodeIn',
  'currentOrderStatusIn',
  'currentOrderStatusNotIn',
  'previousOrderStatusIn',
  'currentPaymentStatusIn',
  'currentPaymentStatusNotIn',
  'currentProductionStatusIn',
  'currentProductionStatusNotIn',
  'anyProductionStatusIn',
  'paidShareGte',
  'orderSourceIn',
  'firstPaymentOnly',
] as const;

export type StatusAutomationConditionKey = (typeof STATUS_AUTOMATION_CONDITION_KEYS)[number];

export interface StatusAutomationRuleBuilderState {
  form: StatusAutomationFormValues;
  activeConditionKeys: StatusAutomationConditionKey[];
}

const ORDER_SOURCE_LABELS: Record<StatusAutomationOrderSource, string> = {
  manual: 'Вручную',
  bazis: 'Базис',
  import: 'Импорт',
};

const CONDITION_KEYS = STATUS_AUTOMATION_CONDITION_KEYS;

const ACTION_TYPES: StatusAutomationActionType[] = [
  'change_order_status',
  'change_production_status',
  'change_details_production_status',
  'clear_details_production_status',
  'map_order_status_to_details_production_status',
  'map_production_status_to_order_status',
  'move_ldsp_board_card',
];

const isLdspAutomationStage = (value: unknown): value is LdspAutomationStage =>
  typeof value === 'string' && (LDSP_AUTOMATION_STAGES as readonly string[]).includes(value);

const ldspStageName = (stage: LdspAutomationStage | undefined): string =>
  (stage && LDSP_AUTOMATION_STAGE_LABELS[stage]) ?? 'не выбрана';

/** The action sets one status chosen in the rule (not a mapping, not a column of the «ЛДСП-работы» board). */
export function usesTargetStatus(actionType: StatusAutomationActionType): boolean {
  return !isStatusMappingAction(actionType) && actionType !== 'move_ldsp_board_card';
}

export function isStatusMappingAction(actionType: StatusAutomationActionType): boolean {
  return actionType === 'map_order_status_to_details_production_status' ||
    actionType === 'map_production_status_to_order_status';
}

export function describeAction(
  rule: StatusAutomationRuleDto,
  catalogs: StatusAutomationCatalogs,
): string {
  if (isStatusMappingAction(rule.actionType)) {
    const sourceNames = rule.actionType === 'map_order_status_to_details_production_status'
      ? catalogs.orderStatusNames
      : catalogs.productionStatusNames;
    const targetNames = rule.actionType === 'map_order_status_to_details_production_status'
      ? catalogs.productionStatusNames
      : catalogs.orderStatusNames;
    return (rule.actionConfig?.statusMapping?.entries ?? [])
      .map((entry) => `${formatStatusIds(entry.sourceStatusIds, sourceNames)} → ${targetNames.get(entry.targetStatusId) ?? `#${entry.targetStatusId}`}`)
      .join('; ');
  }
  if (rule.actionType === 'move_ldsp_board_card') {
    return `ЛДСП-работы: колонка «${ldspStageName(rule.actionConfig?.ldspStage)}»`;
  }
  const targetNames = rule.actionType === 'change_order_status'
    ? catalogs.orderStatusNames
    : catalogs.productionStatusNames;
  const target = `${targetNames.get(rule.targetStatusId ?? 0) ?? `#${rule.targetStatusId ?? '?'}`}`;
  return rule.actionType === 'change_details_production_status'
    && rule.actionConfig?.detailTransitionMode === 'advance_only'
    ? `${target} (только вперёд)`
    : target;
}

const ORDER_SOURCES: StatusAutomationOrderSource[] = ['manual', 'bazis', 'import'];

export function describeConditions(
  conditions: StatusAutomationConditionsDto | undefined,
  catalogs: StatusAutomationCatalogs,
): string {
  const parts: string[] = [];
  const current = conditions ?? {};

  if (current.currentOrderStatusIn?.length) {
    parts.push(`Статус заказа — один из: ${formatStatusIds(current.currentOrderStatusIn, catalogs.orderStatusNames)}`);
  }
  if (current.currentOrderStatusNotIn?.length) {
    parts.push(
      `Статус заказа — не входит в: ${formatStatusIds(
        current.currentOrderStatusNotIn,
        catalogs.orderStatusNames,
      )}`,
    );
  }
  if (current.previousOrderStatusIn?.length) {
    parts.push(`Предыдущий статус заказа — один из: ${formatStatusIds(current.previousOrderStatusIn, catalogs.orderStatusNames)}`);
  }
  if (current.currentPaymentStatusIn?.length) {
    parts.push(`Статус оплаты — один из: ${formatStatusIds(current.currentPaymentStatusIn, catalogs.paymentStatusNames)}`);
  }
  if (current.currentPaymentStatusNotIn?.length) {
    parts.push(
      `Статус оплаты — не входит в: ${formatStatusIds(
        current.currentPaymentStatusNotIn,
        catalogs.paymentStatusNames,
      )}`,
    );
  }
  if (current.currentProductionStatusIn?.length) {
    parts.push(
      `Все учитываемые детали имеют одинаковый статус — один из: ${formatStatusIds(
        current.currentProductionStatusIn,
        catalogs.productionStatusNames,
      )}`,
    );
  }
  if (current.currentProductionStatusNotIn?.length) {
    parts.push(
      `Ни одна учитываемая деталь не имеет статус из списка: ${formatStatusIds(
        current.currentProductionStatusNotIn,
        catalogs.productionStatusNames,
      )}`,
    );
  }
  if (current.anyProductionStatusIn?.length) {
    parts.push(
      `Хотя бы одна деталь в статусах: ${formatStatusIds(
        current.anyProductionStatusIn,
        catalogs.productionStatusNames,
      )}`,
    );
  }
  if (current.paidShareGte !== undefined) {
    parts.push(`Оплачено ≥ ${current.paidShareGte}%`);
  }
  if (current.orderSourceIn?.length) {
    parts.push(
      `Источник: ${current.orderSourceIn
        .map((source) => ORDER_SOURCE_LABELS[source] ?? source)
        .join(', ')}`,
    );
  }
  if (current.signalCodeIn?.length) parts.push(`Сигналы: ${current.signalCodeIn.join(', ')}`);
  if (current.firstPaymentOnly === true) {
    parts.push('Только первый платёж');
  }

  return parts.length > 0 ? parts.join('; ') : 'Без условий';
}

function formatStatusIds(ids: number[], names: Map<number, string>): string {
  return ids.map((id) => names.get(id) ?? `#${id}`).join(', ');
}

export function describeFormConditions(
  form: StatusAutomationFormValues,
  catalogs: StatusAutomationCatalogs,
): string {
  const description = describeConditions(buildConditions(form), catalogs);
  return description === 'Без условий' ? 'Без дополнительных условий' : description;
}

export function describeFormAction(
  form: StatusAutomationFormValues,
  catalogs: StatusAutomationCatalogs,
): string {
  const entries = form.statusMappingEntries ?? [];
  if (form.actionType === 'map_order_status_to_details_production_status') {
    const completeEntries = entries.filter(
      (entry) => entry.sourceStatusIds.length > 0 && entry.targetStatusId > 0,
    );
    const mapping = completeEntries
      .map((entry) => `${formatStatusIds(entry.sourceStatusIds, catalogs.orderStatusNames)} → ${catalogs.productionStatusNames.get(entry.targetStatusId) ?? `#${entry.targetStatusId}`}`)
      .join('; ');
    const suffix = completeEntries.length < entries.length
      ? [mapping, 'соответствие не заполнено'].filter(Boolean).join('; ')
      : mapping || 'соответствия не заданы';
    return `Менять статус деталей: ${suffix}`;
  }
  if (form.actionType === 'map_production_status_to_order_status') {
    const completeEntries = entries.filter(
      (entry) => entry.sourceStatusIds.length > 0 && entry.targetStatusId > 0,
    );
    const mapping = completeEntries
      .map((entry) => `${formatStatusIds(entry.sourceStatusIds, catalogs.productionStatusNames)} → ${catalogs.orderStatusNames.get(entry.targetStatusId) ?? `#${entry.targetStatusId}`}`)
      .join('; ');
    const suffix = completeEntries.length < entries.length
      ? [mapping, 'соответствие не заполнено'].filter(Boolean).join('; ')
      : mapping || 'соответствия не заданы';
    return `Менять статус заказа: ${suffix}`;
  }

  if (form.actionType === 'move_ldsp_board_card') {
    return `Перенести заказ Базис-распила на доске «ЛДСП-работы» в колонку «${ldspStageName(form.ldspStage)}»`;
  }
  const targetNames = form.actionType === 'change_order_status'
    ? catalogs.orderStatusNames
    : catalogs.productionStatusNames;
  const targetName = form.targetStatusId === null
    ? 'не выбран'
    : targetNames.get(form.targetStatusId) ?? `#${form.targetStatusId}`;
  if (form.actionType === 'change_order_status') {
    return `Установить заказу статус «${targetName}»`;
  }
  if (form.actionType === 'change_details_production_status') {
    return `Установить всем производственным деталям статус «${targetName}»`;
  }
  if (form.actionType === 'clear_details_production_status') {
    return `Снять статус «${targetName}» у деталей, где он стоит`;
  }
  return `Установить заказу производственный статус «${targetName}»`;
}

export function allowedConditionKeysForEvent(
  descriptor: StatusAutomationEventTypeDto | null,
): string[] {
  return descriptor ? [...descriptor.allowedConditions] : [];
}

export function statusAutomationConditionKeysFromForm(
  form: StatusAutomationFormValues,
): StatusAutomationConditionKey[] {
  return STATUS_AUTOMATION_CONDITION_KEYS.filter((key) => {
    const value = form[key];
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== false;
  });
}

export function statusAutomationConditionIsFilled(
  form: StatusAutomationFormValues,
  key: StatusAutomationConditionKey,
): boolean {
  const value = form[key];
  return key === 'firstPaymentOnly'
    ? value === true
    : Array.isArray(value)
      ? value.length > 0
      : value !== undefined;
}

export function addStatusAutomationCondition(
  state: StatusAutomationRuleBuilderState,
  key: StatusAutomationConditionKey,
): StatusAutomationRuleBuilderState {
  return {
    form: key === 'firstPaymentOnly' ? { ...state.form, firstPaymentOnly: true } : state.form,
    activeConditionKeys: state.activeConditionKeys.includes(key)
      ? state.activeConditionKeys
      : [...state.activeConditionKeys, key],
  };
}

export function removeStatusAutomationCondition(
  state: StatusAutomationRuleBuilderState,
  key: StatusAutomationConditionKey,
): StatusAutomationRuleBuilderState {
  return {
    form: clearStatusAutomationCondition(state.form, key),
    activeConditionKeys: state.activeConditionKeys.filter((item) => item !== key),
  };
}

export function changeStatusAutomationEvent(
  state: StatusAutomationRuleBuilderState,
  descriptor: StatusAutomationEventTypeDto,
): StatusAutomationRuleBuilderState {
  const allowed = new Set(descriptor.allowedConditions);
  let form: StatusAutomationFormValues = { ...state.form, eventType: descriptor.eventType };
  if (!descriptor.allowedActions.includes(form.actionType)) {
    form.actionType = (descriptor.allowedActions[0] as StatusAutomationActionType | undefined) ?? form.actionType;
  }
  for (const key of STATUS_AUTOMATION_CONDITION_KEYS) {
    if (!allowed.has(key)) {
      form = clearStatusAutomationCondition(form, key);
    }
  }
  return {
    form,
    activeConditionKeys: state.activeConditionKeys.filter((key) => allowed.has(key)),
  };
}

function clearStatusAutomationCondition(
  form: StatusAutomationFormValues,
  key: StatusAutomationConditionKey,
): StatusAutomationFormValues {
  switch (key) {
    case 'currentOrderStatusIn': return { ...form, currentOrderStatusIn: [] };
    case 'currentOrderStatusNotIn': return { ...form, currentOrderStatusNotIn: [] };
    case 'previousOrderStatusIn': return { ...form, previousOrderStatusIn: [] };
    case 'currentPaymentStatusIn': return { ...form, currentPaymentStatusIn: [] };
    case 'currentPaymentStatusNotIn': return { ...form, currentPaymentStatusNotIn: [] };
    case 'currentProductionStatusIn': return { ...form, currentProductionStatusIn: [] };
    case 'currentProductionStatusNotIn': return { ...form, currentProductionStatusNotIn: [] };
    case 'anyProductionStatusIn': return { ...form, anyProductionStatusIn: [] };
    case 'paidShareGte': return { ...form, paidShareGte: undefined };
    case 'signalCodeIn': return { ...form, signalCodeIn: [] };
    case 'orderSourceIn': return { ...form, orderSourceIn: [] };
    case 'firstPaymentOnly': return { ...form, firstPaymentOnly: undefined };
  }
}

export function changeStatusAutomationAction(
  form: StatusAutomationFormValues,
  actionType: StatusAutomationActionType,
): StatusAutomationFormValues {
  return {
    ...form,
    actionType,
    targetStatusId: null,
    statusMappingEntries: isStatusMappingAction(actionType)
      ? [{ sourceStatusIds: [], targetStatusId: 0 }]
      : form.statusMappingEntries,
  };
}

export function validateStatusAutomationRuleBuilder(
  state: StatusAutomationRuleBuilderState,
  descriptor: StatusAutomationEventTypeDto | null,
): string[] {
  const errors: string[] = [];
  if (!state.form.name.trim()) errors.push('Укажите название правила');
  if (!descriptor || !descriptor.allowedActions.includes(state.form.actionType)) {
    errors.push('Выберите допустимое действие');
  }
  if (state.activeConditionKeys.some((key) => !statusAutomationConditionIsFilled(state.form, key))) {
    errors.push('Заполните или удалите пустое условие');
  }
  if (isStatusMappingAction(state.form.actionType)) {
    const entries = state.form.statusMappingEntries ?? [];
    if (entries.length === 0 || entries.some((entry) => entry.sourceStatusIds.length === 0 || entry.targetStatusId < 1)) {
      errors.push('Заполните все строки соответствий статусов');
    }
    const sourceIds = entries.flatMap((entry) => entry.sourceStatusIds);
    if (new Set(sourceIds).size !== sourceIds.length) {
      errors.push('Один исходный статус нельзя маппить дважды');
    }
  } else if (state.form.actionType === 'move_ldsp_board_card') {
    if (!isLdspAutomationStage(state.form.ldspStage)) errors.push('Выберите колонку доски «ЛДСП-работы»');
  } else if ((state.form.targetStatusId ?? 0) < 1) {
    errors.push('Выберите целевой статус');
  }
  return errors;
}

function buildConditions(form: StatusAutomationFormValues): StatusAutomationConditionsDto {
  const conditions: StatusAutomationConditionsDto = {};

  if (form.currentOrderStatusIn?.length) {
    conditions.currentOrderStatusIn = [...form.currentOrderStatusIn];
  }
  if (form.currentOrderStatusNotIn?.length) {
    conditions.currentOrderStatusNotIn = [...form.currentOrderStatusNotIn];
  }
  if (form.previousOrderStatusIn?.length) {
    conditions.previousOrderStatusIn = [...form.previousOrderStatusIn];
  }
  if (form.currentPaymentStatusIn?.length) {
    conditions.currentPaymentStatusIn = [...form.currentPaymentStatusIn];
  }
  if (form.currentPaymentStatusNotIn?.length) {
    conditions.currentPaymentStatusNotIn = [...form.currentPaymentStatusNotIn];
  }
  if (form.currentProductionStatusIn?.length) {
    conditions.currentProductionStatusIn = [...form.currentProductionStatusIn];
  }
  if (form.currentProductionStatusNotIn?.length) {
    conditions.currentProductionStatusNotIn = [...form.currentProductionStatusNotIn];
  }
  if (form.anyProductionStatusIn?.length) {
    conditions.anyProductionStatusIn = [...form.anyProductionStatusIn];
  }
  if (form.paidShareGte !== undefined) {
    conditions.paidShareGte = form.paidShareGte;
  }
  if (form.orderSourceIn?.length) {
    conditions.orderSourceIn = [...form.orderSourceIn];
  }
  if (form.signalCodeIn?.length) conditions.signalCodeIn = [...new Set(form.signalCodeIn)];
  if (form.firstPaymentOnly !== undefined) {
    conditions.firstPaymentOnly = form.firstPaymentOnly;
  }

  return conditions;
}

export function buildCreatePayload(
  form: StatusAutomationFormValues,
): CreateStatusAutomationRuleRequest {
  const actionConfig = buildActionConfig(form);
  return {
    name: form.name,
    eventType: form.eventType,
    actionType: form.actionType,
    targetStatusId: usesTargetStatus(form.actionType) ? form.targetStatusId : null,
    conditions: buildConditions(form),
    ...(actionConfig ? { actionConfig } : {}),
    priority: form.priority,
    isEnabled: form.isEnabled,
  };
}

export function buildUpdatePayload(
  rule: StatusAutomationRuleDto,
  form: StatusAutomationFormValues,
): UpdateStatusAutomationRuleRequest {
  const actionConfig = buildActionConfig(form);
  return {
    name: form.name,
    eventType: form.eventType,
    actionType: form.actionType,
    targetStatusId: usesTargetStatus(form.actionType) ? form.targetStatusId : null,
    conditions: buildConditions(form),
    ...(actionConfig ? { actionConfig } : {}),
    priority: form.priority,
    isEnabled: form.isEnabled,
    version: rule.version,
  };
}

function buildActionConfig(form: StatusAutomationFormValues) {
  if (isStatusMappingAction(form.actionType)) {
    return { statusMapping: { entries: (form.statusMappingEntries ?? []).map((entry) => ({ ...entry, sourceStatusIds: [...entry.sourceStatusIds] })) } };
  }
  if (form.actionType === 'move_ldsp_board_card') {
    return form.ldspStage ? { ldspStage: form.ldspStage } : undefined;
  }
  return form.actionType === 'change_details_production_status'
    ? { detailTransitionMode: form.eventType.startsWith('mdf.') ? 'advance_only' as const : form.detailTransitionMode ?? 'set_exact' as const }
    : undefined;
}

export function buildStatusAutomationRulesExportFile(
  rules: readonly StatusAutomationRuleDto[],
  exportedAt = new Date().toISOString(),
): StatusAutomationRulesExportFile {
  return {
    schema: 'erp.statusAutomationRules.v1',
    exportedAt,
    rules: rules.map((rule) => ({
      name: rule.name,
      eventType: rule.eventType,
      actionType: rule.actionType,
      targetStatusId: rule.targetStatusId,
      conditions: normalizeConditionsForExport(rule.conditions),
      ...(rule.actionConfig && Object.keys(rule.actionConfig).length > 0
        ? { actionConfig: rule.actionConfig }
        : {}),
      priority: rule.priority,
      isEnabled: rule.isEnabled,
    })),
  };
}

export function readStatusAutomationRulesImportSource(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  if (isRecord(value) && Array.isArray(value.rules)) {
    return value.rules;
  }
  throw new Error('JSON должен содержать массив правил или объект с полем rules');
}

export function planStatusAutomationRulesImport(
  rawRules: readonly unknown[],
  context: {
    existingRules: readonly StatusAutomationRuleDto[];
    eventTypes: readonly StatusAutomationEventTypeDto[];
    statusCatalog: StatusAutomationStatusCatalog;
  },
): StatusAutomationImportPlan {
  const existingSignatures = new Set(
    context.existingRules.map((rule) => statusAutomationRuleSignature(rule)),
  );
  const incomingSignatures = new Set<string>();
  const rulesToCreate: StatusAutomationImportReadyRule[] = [];
  const skippedDuplicates: StatusAutomationImportIssue[] = [];
  const failedRules: StatusAutomationImportIssue[] = [];
  const eventTypeByName = new Map(context.eventTypes.map((eventType) => [eventType.eventType, eventType]));

  rawRules.forEach((rawRule, rawIndex) => {
    const index = rawIndex + 1;
    const parsed = parseImportedStatusAutomationRule(rawRule);
    const name = parsed.rule?.name ?? `Правило ${index}`;
    if (parsed.errors.length > 0 || !parsed.rule) {
      failedRules.push({ index, name, reasons: parsed.errors });
      return;
    }

    const validationErrors = validateImportedStatusAutomationRule(
      parsed.rule,
      eventTypeByName,
      context.statusCatalog,
    );
    if (validationErrors.length > 0) {
      failedRules.push({ index, name, reasons: validationErrors });
      return;
    }

    const signature = statusAutomationRuleSignature(parsed.rule);
    if (existingSignatures.has(signature)) {
      skippedDuplicates.push({ index, name, reasons: ['Такое правило уже есть в текущем приложении'] });
      return;
    }
    if (incomingSignatures.has(signature)) {
      skippedDuplicates.push({ index, name, reasons: ['Такое правило уже есть в этом JSON-файле'] });
      return;
    }

    incomingSignatures.add(signature);
    rulesToCreate.push({ index, name, rule: parsed.rule });
  });

  return { rulesToCreate, skippedDuplicates, failedRules };
}

export function statusAutomationRuleSignature(
  rule: Pick<
    CreateStatusAutomationRuleRequest,
    'eventType' | 'actionType' | 'targetStatusId' | 'conditions' | 'actionConfig' | 'priority' | 'isEnabled'
  >,
): string {
  return JSON.stringify({
    eventType: rule.eventType,
    actionType: rule.actionType,
    targetStatusId: rule.targetStatusId,
    conditions: normalizeConditionsForExport(rule.conditions ?? {}),
    actionConfig: rule.actionConfig ?? {},
    priority: rule.priority ?? 100,
    isEnabled: rule.isEnabled ?? false,
  });
}

function parseImportedStatusAutomationRule(
  rawRule: unknown,
): { rule: CreateStatusAutomationRuleRequest | null; errors: string[] } {
  if (!isRecord(rawRule)) {
    return { rule: null, errors: ['Правило должно быть JSON-объектом'] };
  }

  const errors: string[] = [];
  const name = typeof rawRule.name === 'string' ? rawRule.name.trim() : '';
  if (!name) errors.push('Не указано название правила');
  if (name.length > 200) errors.push('Название правила длиннее 200 символов');

  const eventType = typeof rawRule.eventType === 'string' ? rawRule.eventType.trim() : '';
  if (!eventType) errors.push('Не указано событие');

  const actionType = rawRule.actionType;
  if (!isStatusAutomationActionType(actionType)) {
    errors.push('Не указано допустимое действие правила');
  }

  const mappingAction = isStatusAutomationActionType(actionType) && isStatusMappingAction(actionType);
  const boardAction = actionType === 'move_ldsp_board_card';
  const noTargetStatus = mappingAction || boardAction;
  const targetStatusId = noTargetStatus ? null : toPositiveInteger(rawRule.targetStatusId);
  if (!noTargetStatus && targetStatusId === null) {
    errors.push('Не указан целевой статус');
  }
  const actionConfigResult = boardAction
    ? parseImportedBoardActionConfig(rawRule.actionConfig)
    : parseImportedActionConfig(rawRule.actionConfig, mappingAction);
  errors.push(...actionConfigResult.errors);

  const priority = rawRule.priority === undefined ? 100 : toInteger(rawRule.priority);
  if (priority === null) {
    errors.push('Приоритет должен быть целым числом');
  }

  const isEnabled =
    rawRule.isEnabled === undefined
      ? false
      : typeof rawRule.isEnabled === 'boolean'
        ? rawRule.isEnabled
        : null;
  if (isEnabled === null) {
    errors.push('Поле isEnabled должно быть boolean');
  }

  const conditionsResult = parseImportedConditions(rawRule.conditions);
  errors.push(...conditionsResult.errors);

  if (
    errors.length > 0 ||
    !eventType ||
    !isStatusAutomationActionType(actionType) ||
    (!noTargetStatus && targetStatusId === null) ||
    priority === null ||
    isEnabled === null ||
    !conditionsResult.conditions
  ) {
    return { rule: null, errors };
  }

  return {
    rule: {
      name,
      eventType: eventType as StatusAutomationEventType,
      actionType,
      targetStatusId,
      conditions: conditionsResult.conditions,
      ...(actionConfigResult.actionConfig ? { actionConfig: actionConfigResult.actionConfig } : {}),
      priority,
      isEnabled,
    },
    errors: [],
  };
}

function parseImportedBoardActionConfig(
  rawConfig: unknown,
): { actionConfig: CreateStatusAutomationRuleRequest['actionConfig']; errors: string[] } {
  if (isRecord(rawConfig) && isLdspAutomationStage(rawConfig.ldspStage) && Object.keys(rawConfig).every((key) => key === 'ldspStage')) {
    return { actionConfig: { ldspStage: rawConfig.ldspStage }, errors: [] };
  }
  return { actionConfig: undefined, errors: ['Не указана колонка доски «ЛДСП-работы»'] };
}

function parseImportedActionConfig(
  rawConfig: unknown,
  mappingAction: boolean,
): { actionConfig: CreateStatusAutomationRuleRequest['actionConfig']; errors: string[] } {
  if (!mappingAction) {
    if (rawConfig === undefined || rawConfig === null) {
      return { actionConfig: undefined, errors: [] };
    }
    if (
      isRecord(rawConfig)
      && (rawConfig.detailTransitionMode === 'set_exact'
        || rawConfig.detailTransitionMode === 'advance_only')
      && Object.keys(rawConfig).every((key) => key === 'detailTransitionMode')
    ) {
      return {
        actionConfig: { detailTransitionMode: rawConfig.detailTransitionMode },
        errors: [],
      };
    }
    return { actionConfig: undefined, errors: ['Некорректный режим изменения деталей'] };
  }
  if (!isRecord(rawConfig) || !isRecord(rawConfig.statusMapping) || !Array.isArray(rawConfig.statusMapping.entries)) {
    return { actionConfig: undefined, errors: ['Не указан маппинг статусов'] };
  }

  const errors: string[] = [];
  const seen = new Set<number>();
  const entries = rawConfig.statusMapping.entries.flatMap((rawEntry, index) => {
    if (!isRecord(rawEntry)) {
      errors.push(`Строка маппинга ${index + 1} должна быть объектом`);
      return [];
    }
    const sources = parsePositiveIntegerArray(rawEntry.sourceStatusIds, `Строка маппинга ${index + 1}`);
    errors.push(...sources.errors);
    const target = toPositiveInteger(rawEntry.targetStatusId);
    if (sources.value.length === 0) errors.push(`Строка маппинга ${index + 1}: нет исходных статусов`);
    if (target === null) errors.push(`Строка маппинга ${index + 1}: нет целевого статуса`);
    for (const source of sources.value) {
      if (seen.has(source)) errors.push(`Исходный статус #${source} указан несколько раз`);
      seen.add(source);
    }
    return target === null ? [] : [{ sourceStatusIds: sources.value, targetStatusId: target }];
  });
  if (entries.length === 0) errors.push('Маппинг должен содержать хотя бы одну строку');
  return {
    actionConfig: errors.length === 0 ? { statusMapping: { entries } } : undefined,
    errors,
  };
}

function parseImportedConditions(
  rawConditions: unknown,
): { conditions: StatusAutomationConditionsDto | null; errors: string[] } {
  if (rawConditions === undefined || rawConditions === null) {
    return { conditions: {}, errors: [] };
  }
  if (!isRecord(rawConditions)) {
    return { conditions: null, errors: ['Условия должны быть JSON-объектом'] };
  }

  const errors: string[] = [];
  const unknownKeys = Object.keys(rawConditions).filter(
    (key) => !(CONDITION_KEYS as readonly string[]).includes(key),
  );
  if (unknownKeys.length > 0) {
    errors.push(`Неизвестные условия: ${unknownKeys.join(', ')}`);
  }

  const conditions: StatusAutomationConditionsDto = {};
  if (rawConditions.signalCodeIn !== undefined) {
    if (!Array.isArray(rawConditions.signalCodeIn) || rawConditions.signalCodeIn.some(v => typeof v !== 'string' || !/^[a-z][a-z0-9_.-]{1,63}$/.test(v))) errors.push('Некорректные коды сигналов');
    else conditions.signalCodeIn = [...new Set(rawConditions.signalCodeIn as string[])];
  }
  const statusArrays: Array<[keyof StatusAutomationConditionsDto, unknown]> = [
    ['currentOrderStatusIn', rawConditions.currentOrderStatusIn],
    ['currentOrderStatusNotIn', rawConditions.currentOrderStatusNotIn],
    ['previousOrderStatusIn', rawConditions.previousOrderStatusIn],
    ['currentPaymentStatusIn', rawConditions.currentPaymentStatusIn],
    ['currentPaymentStatusNotIn', rawConditions.currentPaymentStatusNotIn],
    ['currentProductionStatusIn', rawConditions.currentProductionStatusIn],
    ['currentProductionStatusNotIn', rawConditions.currentProductionStatusNotIn],
    ['anyProductionStatusIn', rawConditions.anyProductionStatusIn],
  ];

  for (const [key, value] of statusArrays) {
    const parsed = parsePositiveIntegerArray(value, key);
    errors.push(...parsed.errors);
    if (parsed.value.length > 0) {
      assignStatusArrayCondition(conditions, key, parsed.value);
    }
  }

  if (rawConditions.paidShareGte !== undefined) {
    const paidShareGte = toNumber(rawConditions.paidShareGte);
    if (paidShareGte === null || paidShareGte < 0 || paidShareGte > 100) {
      errors.push('Доля оплаты должна быть числом от 0 до 100');
    } else {
      conditions.paidShareGte = paidShareGte;
    }
  }

  if (rawConditions.orderSourceIn !== undefined) {
    if (!Array.isArray(rawConditions.orderSourceIn)) {
      errors.push('Источник заказа должен быть массивом');
    } else {
      const invalidSources = rawConditions.orderSourceIn.filter(
        (source) => !isStatusAutomationOrderSource(source),
      );
      if (invalidSources.length > 0) {
        errors.push(`Неизвестные источники заказа: ${invalidSources.join(', ')}`);
      }
      const sources = uniqueByOrder(
        rawConditions.orderSourceIn.filter(isStatusAutomationOrderSource),
        ORDER_SOURCES,
      );
      if (sources.length > 0) {
        conditions.orderSourceIn = sources;
      }
    }
  }

  if (rawConditions.firstPaymentOnly !== undefined) {
    if (typeof rawConditions.firstPaymentOnly !== 'boolean') {
      errors.push('Поле firstPaymentOnly должно быть boolean');
    } else {
      conditions.firstPaymentOnly = rawConditions.firstPaymentOnly;
    }
  }

  return { conditions: errors.length > 0 ? null : conditions, errors };
}

function validateImportedStatusAutomationRule(
  rule: CreateStatusAutomationRuleRequest,
  eventTypeByName: ReadonlyMap<string, StatusAutomationEventTypeDto>,
  statusCatalog: StatusAutomationStatusCatalog,
): string[] {
  const errors: string[] = [];
  const descriptor = eventTypeByName.get(rule.eventType);
  if (!descriptor) {
    errors.push(`Событие «${rule.eventType}» отсутствует в текущем приложении`);
  } else {
    if (!descriptor.allowedActions.includes(rule.actionType)) {
      errors.push(`Действие «${rule.actionType}» не подходит для события «${descriptor.title}»`);
    }
    const allowedConditions = new Set(descriptor.allowedConditions);
    const invalidConditions = Object.keys(rule.conditions ?? {}).filter(
      (condition) => !allowedConditions.has(condition),
    );
    if (invalidConditions.length > 0) {
      errors.push(`Условия не подходят для события «${descriptor.title}»: ${invalidConditions.join(', ')}`);
    }
  }

  if (rule.actionType === 'map_order_status_to_details_production_status') {
    for (const entry of rule.actionConfig?.statusMapping?.entries ?? []) {
      pushMissingStatusErrors(errors, entry.sourceStatusIds, statusCatalog.orderStatusIds, 'исходные статусы заказа');
      pushMissingStatusErrors(errors, [entry.targetStatusId], statusCatalog.productionStatusIds, 'целевые статусы производства');
    }
  } else if (rule.actionType === 'map_production_status_to_order_status') {
    for (const entry of rule.actionConfig?.statusMapping?.entries ?? []) {
      pushMissingStatusErrors(errors, entry.sourceStatusIds, statusCatalog.productionStatusIds, 'исходные статусы производства');
      pushMissingStatusErrors(errors, [entry.targetStatusId], statusCatalog.orderStatusIds, 'целевые статусы заказа');
    }
  } else if (rule.actionType === 'move_ldsp_board_card') {
    // The target is a column of the board, not a status of a catalog.
  } else if (rule.actionType === 'change_order_status' && rule.targetStatusId !== null) {
    if (!statusCatalog.orderStatusIds.has(rule.targetStatusId)) {
      errors.push(`Целевой статус заказа #${rule.targetStatusId} отсутствует`);
    } else if (!statusCatalog.activeOrderStatusIds.has(rule.targetStatusId)) {
      errors.push(`Целевой статус заказа #${rule.targetStatusId} неактивен`);
    }
  } else if (rule.targetStatusId !== null && !statusCatalog.productionStatusIds.has(rule.targetStatusId)) {
    errors.push(`Целевой производственный статус #${rule.targetStatusId} отсутствует`);
  } else if (rule.targetStatusId !== null && !statusCatalog.activeProductionStatusIds.has(rule.targetStatusId)) {
    errors.push(`Целевой производственный статус #${rule.targetStatusId} неактивен`);
  }

  const conditions = rule.conditions ?? {};
  pushMissingStatusErrors(errors, conditions.currentOrderStatusIn, statusCatalog.orderStatusIds, 'статусы заказа');
  pushMissingStatusErrors(errors, conditions.currentOrderStatusNotIn, statusCatalog.orderStatusIds, 'исключающие статусы заказа');
  pushMissingStatusErrors(errors, conditions.previousOrderStatusIn, statusCatalog.orderStatusIds, 'предыдущие статусы заказа');
  pushMissingStatusErrors(errors, conditions.currentPaymentStatusIn, statusCatalog.paymentStatusIds, 'статусы оплаты');
  pushMissingStatusErrors(errors, conditions.currentPaymentStatusNotIn, statusCatalog.paymentStatusIds, 'исключающие статусы оплаты');
  pushMissingStatusErrors(errors, conditions.currentProductionStatusIn, statusCatalog.productionStatusIds, 'статусы производства');
  pushMissingStatusErrors(errors, conditions.currentProductionStatusNotIn, statusCatalog.productionStatusIds, 'исключающие статусы производства');
  pushMissingStatusErrors(errors, conditions.anyProductionStatusIn, statusCatalog.productionStatusIds, 'статусы производства (хотя бы одна деталь)');

  return errors;
}

function normalizeConditionsForExport(
  conditions: StatusAutomationConditionsDto | undefined,
): StatusAutomationConditionsDto {
  const normalized: StatusAutomationConditionsDto = {};
  if (conditions?.currentOrderStatusIn?.length) {
    normalized.currentOrderStatusIn = uniqueNumbers(conditions.currentOrderStatusIn);
  }
  if (conditions?.currentOrderStatusNotIn?.length) {
    normalized.currentOrderStatusNotIn = uniqueNumbers(conditions.currentOrderStatusNotIn);
  }
  if (conditions?.previousOrderStatusIn?.length) {
    normalized.previousOrderStatusIn = uniqueNumbers(conditions.previousOrderStatusIn);
  }
  if (conditions?.currentPaymentStatusIn?.length) {
    normalized.currentPaymentStatusIn = uniqueNumbers(conditions.currentPaymentStatusIn);
  }
  if (conditions?.currentPaymentStatusNotIn?.length) {
    normalized.currentPaymentStatusNotIn = uniqueNumbers(conditions.currentPaymentStatusNotIn);
  }
  if (conditions?.currentProductionStatusIn?.length) {
    normalized.currentProductionStatusIn = uniqueNumbers(conditions.currentProductionStatusIn);
  }
  if (conditions?.currentProductionStatusNotIn?.length) {
    normalized.currentProductionStatusNotIn = uniqueNumbers(conditions.currentProductionStatusNotIn);
  }
  if (conditions?.anyProductionStatusIn?.length) {
    normalized.anyProductionStatusIn = uniqueNumbers(conditions.anyProductionStatusIn);
  }
  if (conditions?.paidShareGte !== undefined) {
    normalized.paidShareGte = conditions.paidShareGte;
  }
  if (conditions?.orderSourceIn?.length) {
    normalized.orderSourceIn = uniqueByOrder(conditions.orderSourceIn, ORDER_SOURCES);
  }
  if (conditions?.signalCodeIn?.length) normalized.signalCodeIn = [...new Set(conditions.signalCodeIn)].sort();
  if (conditions?.firstPaymentOnly !== undefined) {
    normalized.firstPaymentOnly = conditions.firstPaymentOnly;
  }
  return normalized;
}

function pushMissingStatusErrors(
  errors: string[],
  ids: readonly number[] | undefined,
  availableIds: ReadonlySet<number>,
  label: string,
): void {
  const missingIds = (ids ?? []).filter((id) => !availableIds.has(id));
  if (missingIds.length > 0) {
    errors.push(`Отсутствуют ${label}: ${missingIds.map((id) => `#${id}`).join(', ')}`);
  }
}

function assignStatusArrayCondition(
  conditions: StatusAutomationConditionsDto,
  key: keyof StatusAutomationConditionsDto,
  value: number[],
): void {
  switch (key) {
    case 'currentOrderStatusIn':
      conditions.currentOrderStatusIn = value;
      return;
    case 'currentOrderStatusNotIn':
      conditions.currentOrderStatusNotIn = value;
      return;
    case 'previousOrderStatusIn':
      conditions.previousOrderStatusIn = value;
      return;
    case 'currentPaymentStatusIn':
      conditions.currentPaymentStatusIn = value;
      return;
    case 'currentPaymentStatusNotIn':
      conditions.currentPaymentStatusNotIn = value;
      return;
    case 'currentProductionStatusIn':
      conditions.currentProductionStatusIn = value;
      return;
    case 'currentProductionStatusNotIn':
      conditions.currentProductionStatusNotIn = value;
      return;
    case 'anyProductionStatusIn':
      conditions.anyProductionStatusIn = value;
      return;
    default:
      return;
  }
}

function parsePositiveIntegerArray(
  value: unknown,
  field: string,
): { value: number[]; errors: string[] } {
  if (value === undefined) {
    return { value: [], errors: [] };
  }
  if (!Array.isArray(value)) {
    return { value: [], errors: [`${field} должен быть массивом`] };
  }
  const parsed = value.map(toPositiveInteger);
  const invalid = parsed.some((item) => item === null);
  return {
    value: uniqueNumbers(parsed.filter((item): item is number => item !== null)),
    errors: invalid ? [`${field} должен содержать только положительные целые id`] : [],
  };
}

function uniqueNumbers(values: readonly number[]): number[] {
  return Array.from(new Set(values)).sort((left, right) => left - right);
}

function uniqueByOrder<T extends string>(values: readonly T[], order: readonly T[]): T[] {
  const set = new Set(values);
  return order.filter((item) => set.has(item));
}

function isStatusAutomationActionType(value: unknown): value is StatusAutomationActionType {
  return typeof value === 'string' && (ACTION_TYPES as readonly string[]).includes(value);
}

function isStatusAutomationOrderSource(value: unknown): value is StatusAutomationOrderSource {
  return typeof value === 'string' && (ORDER_SOURCES as readonly string[]).includes(value);
}

function toPositiveInteger(value: unknown): number | null {
  const parsed = toInteger(value);
  return parsed !== null && parsed > 0 ? parsed : null;
}

function toInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function toNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
