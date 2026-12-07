import type {
  StatusAutomationActionType,
  StatusAutomationConditions,
  StatusAutomationEventType,
} from '../application/status-automation.types';

export interface StatusAutomationEventDescriptor {
  eventType: StatusAutomationEventType;
  title: string; // русское название для UI
  group: 'order' | 'dates' | 'statuses' | 'payments' | 'production' | 'messages';
  description: string;
  allowedConditions: ReadonlyArray<keyof StatusAutomationConditions>;
  allowedActions: ReadonlyArray<StatusAutomationActionType>;
}

const BASE_CONDITIONS: ReadonlyArray<keyof StatusAutomationConditions> = [
  'currentOrderStatusIn',
  'currentOrderStatusNotIn',
  'currentPaymentStatusIn',
  'currentPaymentStatusNotIn',
  'currentProductionStatusIn',
  'currentProductionStatusNotIn',
  'anyProductionStatusIn',
  'paidShareGte',
  'orderSourceIn',
];

const ALLOWED_ACTIONS: ReadonlyArray<StatusAutomationActionType> = [
  'change_order_status',
  'change_production_status',
  'change_details_production_status',
  'clear_details_production_status',
];
const MDF_ACTIONS: ReadonlyArray<StatusAutomationActionType> = ['change_details_production_status'];
/** Saw-order events have no ERP order: the only thing a rule can do is move the card of the saw order. */
const LDSP_ACTIONS: ReadonlyArray<StatusAutomationActionType> = ['move_ldsp_board_card'];

const ORDER_STATUS_CHANGED_ACTIONS: ReadonlyArray<StatusAutomationActionType> = [
  ...ALLOWED_ACTIONS,
  'map_order_status_to_details_production_status',
];

const PRODUCTION_STATUS_CHANGED_ACTIONS: ReadonlyArray<StatusAutomationActionType> = [
  'change_order_status',
  'map_production_status_to_order_status',
  'clear_details_production_status',
];

export const STATUS_AUTOMATION_EVENTS: ReadonlyArray<StatusAutomationEventDescriptor> = [
  {
    eventType: 'message.signal_detected', title: 'Получен входящий сигнал', group: 'messages',
    description: 'Ключевое сообщение из подключённого источника связано с заказом.',
    allowedConditions: [...BASE_CONDITIONS, 'signalCodeIn'], allowedActions: ALLOWED_ACTIONS,
  },
  {
    eventType: 'payment.created',
    title: 'Платёж создан',
    group: 'payments',
    description: 'После добавления нового платежа к заказу.',
    allowedConditions: [...BASE_CONDITIONS, 'firstPaymentOnly'],
    allowedActions: ALLOWED_ACTIONS,
  },
  {
    eventType: 'order.payment_status_changed',
    title: 'Изменился статус оплаты',
    group: 'payments',
    description: 'Когда изменился расчётный статус оплаты заказа.',
    allowedConditions: BASE_CONDITIONS,
    allowedActions: ALLOWED_ACTIONS,
  },
  {
    eventType: 'order.created',
    title: 'Заказ создан',
    group: 'order',
    description: 'После успешного создания заказа.',
    allowedConditions: BASE_CONDITIONS,
    allowedActions: ALLOWED_ACTIONS,
  },
  {
    eventType: 'order.updated',
    title: 'Заказ сохранён',
    group: 'order',
    description: 'После каждого успешного сохранения существующего заказа.',
    allowedConditions: BASE_CONDITIONS,
    allowedActions: ALLOWED_ACTIONS,
  },
  {
    eventType: 'order.planned_completion_date_changed',
    title: 'Изменилась плановая дата готовности',
    group: 'dates',
    description: 'Когда плановая дата готовности установлена, изменена или очищена.',
    allowedConditions: BASE_CONDITIONS,
    allowedActions: ALLOWED_ACTIONS,
  },
  {
    eventType: 'order.status_changed',
    title: 'Изменился статус заказа',
    group: 'statuses',
    description: 'Когда заказу назначен другой обычный статус.',
    allowedConditions: [...BASE_CONDITIONS, 'previousOrderStatusIn'],
    allowedActions: ORDER_STATUS_CHANGED_ACTIONS,
  },
  {
    eventType: 'order.production_status_changed',
    title: 'Изменился статус производства',
    group: 'statuses',
    description: 'После изменения производственных статусов или состава обычных деталей заказа. Для перехода заказа все детали должны иметь одинаковый непустой статус. ХДФ исключён.',
    allowedConditions: BASE_CONDITIONS,
    allowedActions: PRODUCTION_STATUS_CHANGED_ACTIONS,
  },
  {
    eventType: 'mdf.order_machine_files_present',
    title: 'Файлы заказа на станке',
    group: 'production',
    description: 'Файлы на станке: только позиции исходной карточки, после размещения полного количества позиции в файлах станка и БАЗИС. Статусы деталей — только вперёд.',
    allowedConditions: BASE_CONDITIONS,
    allowedActions: MDF_ACTIONS,
  },
  {
    eventType: 'mdf.board.completed',
    title: 'МДФ-доска распилено',
    group: 'production',
    description: 'Распилено: только позиции исходной карточки, после распила полного количества позиции суммарно в файлах станка и БАЗИС. Статусы деталей — только вперёд.',
    allowedConditions: BASE_CONDITIONS,
    allowedActions: MDF_ACTIONS,
  },
  {
    eventType: 'mdf.board.baths',
    title: 'МДФ-доска карты ванн',
    group: 'production',
    description: 'Карты ванн: только позиции исходной ванны, после размещения полного количества позиции в ваннах. Статусы деталей — только вперёд.',
    allowedConditions: BASE_CONDITIONS,
    allowedActions: MDF_ACTIONS,
  },
  {
    eventType: 'mdf.board.baths_ready',
    title: 'МДФ-работы готовы к закатке',
    group: 'production',
    description: 'Готовы к закатке: только позиции исходной ванны, когда полное количество позиции готово в ваннах. Статусы деталей — только вперёд.',
    allowedConditions: BASE_CONDITIONS,
    allowedActions: MDF_ACTIONS,
  },
  {
    eventType: 'mdf.board.baths_laminated',
    title: 'МДФ-работы закатаны',
    group: 'production',
    description: 'Закатаны: только позиции исходной ванны, после закатки полного количества позиции суммарно в ваннах. Статусы деталей — только вперёд.',
    allowedConditions: BASE_CONDITIONS,
    allowedActions: MDF_ACTIONS,
  },
  {
    eventType: 'ldsp.saw_order.label_printed',
    title: 'Заказ Базис-распила: напечатана бирка детали',
    group: 'production',
    description: 'На пильном центре напечатана хотя бы одна бирка детали заказа Базис-распила (распил начат). Правило срабатывает по заказу распила один раз и переносит его карточку на доске «ЛДСП-работы» только вперёд, на следующий этап.',
    allowedConditions: [],
    allowedActions: LDSP_ACTIONS,
  },
  {
    eventType: 'ldsp.saw_order.sawn',
    title: 'Заказ Базис-распила: распилены все детали',
    group: 'production',
    description: 'Напечатаны бирки всех деталей заказа Базис-распила, и номера бирок деталей известны точно. Правило срабатывает по заказу распила один раз и переносит его карточку на доске «ЛДСП-работы» только вперёд, на следующий этап.',
    allowedConditions: [],
    allowedActions: LDSP_ACTIONS,
  },
];

export function getEventDescriptor(eventType: string): StatusAutomationEventDescriptor | null {
  return STATUS_AUTOMATION_EVENTS.find((descriptor) => descriptor.eventType === eventType) ?? null;
}
