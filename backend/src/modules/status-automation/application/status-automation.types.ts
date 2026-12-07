import type { CurrentUser } from '../../../permissions/current-user';
import type { ProductionComposition } from '../../../shared/production-status/production-summary';

export type StatusAutomationEventType =
  | 'message.signal_detected'
  | 'payment.created'
  | 'order.payment_status_changed'
  | 'order.created'
  | 'order.updated'
  | 'order.planned_completion_date_changed'
  | 'order.status_changed'
  | 'order.production_status_changed'
  | 'mdf.order_machine_files_present'
  | 'mdf.board.completed'
  | 'mdf.board.baths'
  | 'mdf.board.baths_ready'
  | 'mdf.board.baths_laminated'
  | 'ldsp.saw_order.label_printed'
  | 'ldsp.saw_order.sawn';

export type StatusAutomationActionType =
  | 'change_order_status'
  | 'change_production_status'
  | 'change_details_production_status'
  | 'clear_details_production_status'
  | 'map_order_status_to_details_production_status'
  | 'map_production_status_to_order_status'
  | 'move_ldsp_board_card';

export type StatusAutomationOrigin = 'user' | 'automation' | 'external';

/** Internal execution identity, never an authenticated API principal. */
export type AutomationActor = Pick<CurrentUser, 'username'> & {
  id: string | null;
  role: CurrentUser['role'] | null;
};

export interface StatusAutomationConditions {
  signalCodeIn?: string[];
  currentOrderStatusIn?: number[];
  currentOrderStatusNotIn?: number[];
  previousOrderStatusIn?: number[];
  currentPaymentStatusIn?: number[];
  currentPaymentStatusNotIn?: number[];
  currentProductionStatusIn?: number[];
  currentProductionStatusNotIn?: number[];
  /** At least one counted detail has a status from the list (partial remakes). */
  anyProductionStatusIn?: number[];
  paidShareGte?: number; // 0..100
  orderSourceIn?: Array<'manual' | 'bazis' | 'import'>;
  firstPaymentOnly?: boolean; // только payment.created
}

export interface StatusAutomationStatusMappingEntry {
  sourceStatusIds: number[];
  targetStatusId: number;
}

/** Stages of the «ЛДСП-работы» board a rule may move a saw order to (never back to «К распилу»). */
export const LDSP_AUTOMATION_STAGES = ['sawn', 'edged', 'drilled', 'done'] as const;
export type LdspAutomationStage = typeof LDSP_AUTOMATION_STAGES[number];

/** Events of a saw order («Заказы Базис-распила»): they carry no ERP order and are evaluated by the board itself. */
export const LDSP_SAW_ORDER_EVENTS = ['ldsp.saw_order.label_printed', 'ldsp.saw_order.sawn'] as const;
export type LdspSawOrderEventType = typeof LDSP_SAW_ORDER_EVENTS[number];
export const isLdspSawOrderEvent = (eventType: string): eventType is LdspSawOrderEventType =>
  (LDSP_SAW_ORDER_EVENTS as readonly string[]).includes(eventType);

export interface StatusAutomationActionConfig {
  /** Target column of `move_ldsp_board_card`. */
  ldspStage?: LdspAutomationStage;
  detailTransitionMode?: 'set_exact' | 'advance_only';
  statusMapping?: {
    entries: StatusAutomationStatusMappingEntry[];
  };
}

export interface StatusAutomationRule {
  id: number;
  name: string;
  eventType: StatusAutomationEventType;
  actionType: StatusAutomationActionType;
  targetStatusId: number | null;
  conditions: StatusAutomationConditions;
  actionConfig?: StatusAutomationActionConfig;
  priority: number;
  isEnabled: boolean;
  version: number;
}

export interface StatusAutomationEvent {
  eventType: StatusAutomationEventType;
  origin: StatusAutomationOrigin;
  cause?: 'derived_from_production_composition';
  orderId: number;
  actor: AutomationActor;
  signalCode?: string;
  signalOccurrenceId?: string;
  requestId: string;
  sourceIdempotencyKey?: string;
  paymentsCountAfter?: number;
  paymentStatusIdBefore?: number;
  paymentStatusIdAfter?: number;
  orderStatusIdBefore?: number;
  orderStatusIdAfter?: number;
  plannedCompletionDateBefore?: string | null;
  plannedCompletionDateAfter?: string | null;
}

export interface OrderAutomationState {
  orderId: number;
  orderStatusId: number;
  paymentStatusId: number;
  productionStatusId: number | null;
  /** Missing = unknown; never infer composition from productionStatusId. */
  productionSummary?: ProductionComposition;
  productionStatusFromDetailsEnabled: boolean;
  finalAmount: number;
  paidAmount: number;
  source: 'manual' | 'bazis' | 'import';
  version: number;
  clientId: number | null;
}
