import { auditService } from '../../../common/audit/audit.service';
import type { TransactionClient } from '../../../database/database.types';
import type { CurrentUser } from '../../../permissions/current-user';
import { uniformProductionStatus } from '../../../shared/production-status/production-summary';
import {
  changeDetailsProductionStatusFromAutomationInTransaction,
  changeOrderStatusFromAutomationInTransaction,
  clearDetailsProductionStatusFromAutomationInTransaction,
  changeProductionStatusFromAutomationInTransaction,
  type AutomationActionContext,
  type AutomationActionResult,
} from '../../production-actions/adapters/pg-production-action-repository';
import { ProductionActionStatusNotFoundError } from '../../production-actions/errors/production-action.errors';
import { loadMdfBoardEvents } from '../adapters/pg-mdf-board-event-repository';
import { markMdfShadowSource } from '../../mdf-board/application/mdf-shadow';
import { isMdfBoardEvent, type MdfBoardDetailScope, type MdfBoardEventInput, type MdfBoardResolvedEvent } from './mdf-board-event.types';
import { snapshotPinnedMdfBatch, type MdfAutomationRulePin, type PinnedMdfAutomationInput } from './mdf-pinned-batch';
import {
  listEnabledRulesForEvent,
  listEnabledRulesForManualRefresh,
  loadOrderAutomationState,
  loadRulesForPinnedExecution,
} from '../adapters/pg-status-automation-repository';
import {
  evaluateRuleConditions,
} from '../domain/status-automation-evaluator';
import type {
  OrderAutomationState,
  StatusAutomationEvent,
  StatusAutomationEventType,
  StatusAutomationRule,
} from './status-automation.types';

export interface MdfOrderMachineFilesPresentAutomationInput extends MdfBoardEventInput {
  /** Legacy audit hint only. Membership is always resolved from source. */
  orderIds?: Iterable<number | null | undefined>;
}

export interface MdfBoardColumnAutomationInput extends MdfBoardEventInput {
  eventType: Extract<
    StatusAutomationEvent['eventType'],
    'mdf.board.completed' | 'mdf.board.baths' | 'mdf.board.baths_ready' | 'mdf.board.baths_laminated'
  >;
  orderIds?: Iterable<number | null | undefined>;
}

// Only the server resolver can attach a scope. A generic event cannot opt into
// an all-order MDF action by supplying an event name or fabricated detail IDs.
const mdfScopes = new WeakMap<StatusAutomationEvent, MdfBoardDetailScope>();
const evaluationStates = new WeakMap<StatusAutomationEvent, OrderAutomationState>();
const executedRules = new WeakMap<TransactionClient, Set<string>>();
const pinnedRules = new WeakMap<TransactionClient, readonly StatusAutomationRule[]>();
const pinnedExecutionModes = new WeakMap<TransactionClient, 'accepted_job' | 'live_command'>();
// Live commands can dispatch several sources in one transaction. Freeze their
// rule selection once, without treating live resolver output as accepted evidence.
const liveMdfPins = new WeakMap<TransactionClient, readonly MdfAutomationRulePin[]>();
// Transactions of MDF commands (board, CNC, card return). Detail clearing never runs
// there: their previews and forward-only contracts cover status advances only.
const mdfDetailContexts = new WeakMap<TransactionClient, number>();
// One composition evaluation chain per order: a clear action re-triggers the same
// event; the nested pass shares applied action types and finishes the evaluation.
interface CompositionChain { appliedActionTypes: Set<string>; generation: number }
const compositionChains = new WeakMap<TransactionClient, Map<number, CompositionChain>>();
// Orders under a manual refresh in this transaction (see evaluateAllStatusAutomationRulesForOrder).
const manualRefreshOrders = new WeakMap<TransactionClient, Set<number>>();

/** Marks the transaction as an MDF command for everything run inside `run`. */
export async function withMdfDetailAutomationContext<T>(tx: TransactionClient, run: () => Promise<T>): Promise<T> {
  mdfDetailContexts.set(tx, (mdfDetailContexts.get(tx) ?? 0) + 1);
  try {
    return await run();
  } finally {
    const depth = (mdfDetailContexts.get(tx) ?? 1) - 1;
    if (depth > 0) mdfDetailContexts.set(tx, depth);
    else mdfDetailContexts.delete(tx);
  }
}

function isMdfDetailContext(tx: TransactionClient): boolean {
  return (mdfDetailContexts.get(tx) ?? 0) > 0 || pinnedRules.has(tx);
}

/** INTERNAL execution primitive, not an API or complete job handler. Caller owns
 * active-mode cutover lock, durable job claim/pins, verified evidence, actor authorization, demand
 * fences and sorted owner/source locks BEFORE entering. No receipt acceptance,
 * legacy evidence inference, publication, job completion or scheduler here.
 * All synchronous downstream rules use the same pins. Caller must roll back
 * business effects on any error; in-memory recursion guards are always restored.
 */
export async function executePinnedMdfAutomation(tx: TransactionClient, input: PinnedMdfAutomationInput) {
  return executePinnedMdfBatch(tx, input, 'accepted_job');
}

/** Shared action engine. Only the private live-command route may supply legacy
 * resolved events; it never accepts evidence or runs allocation/publication.
 */
async function executePinnedMdfBatch(tx: TransactionClient, input: PinnedMdfAutomationInput,
  executionMode: 'accepted_job' | 'live_command') {
  if (pinnedRules.has(tx)) throw new Error('MDF_PINNED_EXECUTION_REENTRANT');
  const batch = snapshotPinnedMdfBatch(input, executionMode === 'live_command', executionMode === 'accepted_job');
  if (!isStatusAutomationEnabled()) return { status: 'disabled' as const, selectedRuleCount: 0, skippedPins: [] };
  const previousVisited = executedRules.get(tx);
  // Install before the first await: concurrent/reentrant use of this same tx
  // must not fall through to current rules while definitions are loading.
  pinnedRules.set(tx, []);
  pinnedExecutionModes.set(tx, executionMode);
  executedRules.set(tx, executionMode === 'accepted_job' ? new Set() : previousVisited ?? new Set());
  try {
    const definitions = await loadRulesForPinnedExecution(tx, batch.pins.map(pin => pin.ruleId));
    const byId = new Map(definitions.map(rule => [rule.id, rule]));
    const selected: StatusAutomationRule[] = [];
    const skippedPins: Array<{ ruleId: number; version: number; reason: string }> = [];
    const orderIds = [...new Set([...batch.events.map(event => event.orderId),
      ...(batch.productionCompositionOrderIds ?? [])])].sort((a, b) => a - b);
    for (const pin of batch.pins) {
      const rule = byId.get(pin.ruleId);
      const reason = !rule ? 'pinned_rule_missing' : !rule.isEnabled ? 'pinned_rule_disabled'
        : rule.version !== pin.version ? 'pinned_rule_version_changed' : null;
      if (!reason && rule) { selected.push(rule); continue; }
      skippedPins.push({ ...pin, reason: reason! });
      await auditService.record(tx, {
        event: 'status_automation.rule_skipped', entityType: 'status_automation_rule', entityId: pin.ruleId,
        actorUserId: batch.actor.id, actorUsername: batch.actor.username, actorRole: batch.actor.role,
        requestId: batch.requestId, source: 'backend-status-automation',
        relatedOrderId: orderIds.length === 1 ? orderIds[0] : null,
        relatedEntities: orderIds.map(entityId => ({ entityType: 'order', entityId })),
        metadata: { reason, executionMode, expectedRuleVersion: pin.version, currentRuleVersion: rule?.version ?? null,
          sourceIdempotencyKey: batch.sourceIdempotencyKey },
      });
    }
    selected.sort((a, b) => a.priority - b.priority || a.id - b.id);
    pinnedRules.set(tx, selected);
    await executeResolvedMdfEvents(tx, batch, batch.events, selected);
    for (const orderId of batch.productionCompositionOrderIds ?? []) {
      await evaluateProductionCompositionAutomation(tx, { orderId, actor: batch.actor,
        requestId: batch.requestId,
        sourceIdempotencyKey: `${batch.sourceIdempotencyKey}:cnc-physical-priority:order-${orderId}` });
    }
    return { status: 'evaluated' as const, selectedRuleCount: selected.length, skippedPins };
  } finally {
    pinnedRules.delete(tx);
    pinnedExecutionModes.delete(tx);
    if (executionMode === 'accepted_job') {
      if (previousVisited) executedRules.set(tx, previousVisited);
      else executedRules.delete(tx);
    }
  }
}

export interface ManualStatusAutomationOrderRefreshInput {
  orderId: number;
  actor: CurrentUser;
  requestId: string;
  sourceIdempotencyKey: string;
}

export interface StatusAutomationOrderRefreshSummary {
  orderId: number;
  orderFound: boolean;
  evaluatedRuleCount: number;
  matchedRuleCount: number;
  executedActionCount: number;
  skippedRuleCount: number;
  skippedActionCount: number;
}

const MEANINGFUL_SKIP_REASONS = new Set([
  'same_status',
  'target_status_missing',
  'no_details',
  'lower_priority_same_target',
  'mapping_source_status_missing',
  'production_status_not_in_list',
  'production_status_excluded',
  'production_status_absent',
  'production_composition_not_uniform',
]);

interface StatusAutomationActionRunResult extends AutomationActionResult {
  resolvedTargetStatusId: number | null;
  mappingSourceStatusId?: number;
  mappingDirection?: 'order_to_details' | 'production_to_order';
}

export function isStatusAutomationEnabled(): boolean {
  return process.env.BACKEND_STATUS_AUTOMATION === 'true';
}

export async function evaluateStatusAutomation(
  tx: TransactionClient,
  event: StatusAutomationEvent,
): Promise<void> {
  if (!isStatusAutomationEnabled()) {
    return;
  }
  if (event.eventType === 'order.status_changed' && event.cause === 'derived_from_production_composition') return;
  await evaluateEventRules(tx, event);
  if (event.eventType === 'order.created' || event.eventType === 'order.updated') {
    await evaluateProductionCompositionAutomation(tx, event);
  }
}

/** Runs a rolled-back what-if (SAVEPOINT) without leaking its rule-visit guards
 * into the same transaction's real command, which must evaluate rules afresh. */
export async function withIsolatedStatusAutomationVisits<T>(
  tx: TransactionClient,
  run: () => Promise<T>,
): Promise<T> {
  const previous = executedRules.get(tx);
  executedRules.set(tx, new Set(previous ?? []));
  try {
    return await run();
  } finally {
    if (previous) executedRules.set(tx, previous);
    else executedRules.delete(tx);
  }
}

/** Called after the source command persists its complete ordinary-detail changes. */
export async function evaluateProductionCompositionAutomation(
  tx: TransactionClient,
  input: Pick<StatusAutomationEvent, 'orderId' | 'actor' | 'requestId' | 'sourceIdempotencyKey'>,
): Promise<void> {
  await evaluateStatusAutomation(tx, {
    ...input, eventType: 'order.production_status_changed', origin: 'automation',
    cause: 'derived_from_production_composition',
    sourceIdempotencyKey: `${input.sourceIdempotencyKey ?? input.requestId}:production-composition`,
  });
}

async function evaluateEventRules(tx: TransactionClient, event: StatusAutomationEvent): Promise<void> {
  const mdfScope = mdfScopes.get(event);
  if (isMdfBoardEvent(event.eventType) && !mdfScope) return;
  const allRules = (pinnedRules.get(tx) ?? await listEnabledRulesForEvent(tx, event.eventType))
    .filter(rule => rule.eventType === event.eventType);
  // Automation-originated order status changes still need their downstream detail cascade.
  // Restrict that second hop to detail-only actions so status rules cannot recurse in cycles.
  const productionEvent = event.eventType === 'order.production_status_changed';
  const compatibleRules = allRules.filter(rule => mdfScope
    ? rule.actionType === 'change_details_production_status'
    : !productionEvent || isProductionOrderAction(rule));
  if (productionEvent) for (const rule of allRules) {
    if (!isProductionOrderAction(rule)) await recordRuleSkipped(tx, event, rule, 'production_order_action_required');
  }
  if (mdfScope) for (const rule of allRules) {
    if (rule.actionType !== 'change_details_production_status') await recordRuleSkipped(tx, event, rule, 'mdf_detail_action_required');
  }
  let rules = productionEvent || event.cause === 'derived_from_production_composition'
    ? compatibleRules.filter(isProductionOrderAction)
    : event.origin === 'automation'
    ? compatibleRules.filter((rule) =>
      rule.actionType === 'change_details_production_status'
      || rule.actionType === 'clear_details_production_status'
      || rule.actionType === 'map_order_status_to_details_production_status')
    : compatibleRules;
  if (manualRefreshOrders.get(tx)?.has(event.orderId)) {
    rules = rules.filter(rule => rule.actionType !== 'clear_details_production_status');
  }
  const clearForbidden = isMdfDetailContext(tx);
  if (clearForbidden) for (const rule of rules) {
    if (rule.actionType === 'clear_details_production_status') await recordRuleSkipped(tx, event, rule, 'mdf_clear_forbidden');
  }
  const runnableRules = clearForbidden ? rules.filter(rule => rule.actionType !== 'clear_details_production_status') : rules;
  if (runnableRules.length === 0) {
    return;
  }

  const chains = compositionChains.get(tx) ?? new Map<number, CompositionChain>();
  compositionChains.set(tx, chains);
  const outerChain = productionEvent && !mdfScope ? chains.get(event.orderId) : undefined;
  const chain = productionEvent && !mdfScope
    ? outerChain ?? { appliedActionTypes: new Set<string>(), generation: 0 } : undefined;
  if (chain) {
    chain.generation += 1;
    if (!outerChain) chains.set(event.orderId, chain);
  }
  const generation = chain?.generation;
  try {
    await evaluateRuleList(tx, event, runnableRules, mdfScope, chain, generation);
  } finally {
    if (chain && !outerChain) chains.delete(event.orderId);
  }
}

async function evaluateRuleList(
  tx: TransactionClient,
  event: StatusAutomationEvent,
  rules: readonly StatusAutomationRule[],
  mdfScope: MdfBoardDetailScope | undefined,
  chain: CompositionChain | undefined,
  generation: number | undefined,
): Promise<void> {
  const appliedActionTypes = chain?.appliedActionTypes ?? new Set<string>();
  const visited = executedRules.get(tx) ?? new Set<string>();
  executedRules.set(tx, visited);
  const eligibleDetailIds = mdfScope ? [...new Set(mdfScope.details
    .filter(detail => detail.requiredQuantity > 0 && detail.eligibleQuantity >= detail.requiredQuantity)
    .map(detail => detail.detailId))] : undefined;
  for (const rule of rules) {
    const visitKey = `${event.orderId}:${rule.id}:${event.signalOccurrenceId ?? (mdfScope ? `${mdfScope.source.kind}:${mdfScope.source.id}` : 'order')}`;
    // In a composition chain a rule that already ran is settled; do not re-audit it.
    if (chain && visited.has(visitKey)) continue;
    const state = await loadOrderAutomationState(tx, event.orderId, eligibleDetailIds);
    if (!state) return;
    evaluationStates.set(event, state);
    const evaluation = evaluateRuleConditions(rule, state, event);
    if (!evaluation.matched) {
      if (evaluation.reason && MEANINGFUL_SKIP_REASONS.has(evaluation.reason)) {
        await recordRuleSkipped(tx, event, rule, evaluation.reason);
      }
      continue;
    }
    if (appliedActionTypes.has(rule.actionType)) {
      await recordRuleSkipped(tx, event, rule, 'lower_priority_same_target');
      continue;
    }
    if (visited.has(visitKey)) continue;
    visited.add(visitKey);
    appliedActionTypes.add(rule.actionType);
    const outboxIdempotencyKey = buildOutboxIdempotencyKey(event, rule);
    const context: AutomationActionContext = {
      actor: event.actor,
      requestId: event.requestId,
      ruleId: rule.id,
      ruleName: rule.name,
      eventType: event.eventType,
      outboxIdempotencyKey,
      ...(event.eventType === 'order.production_status_changed'
        ? { cause: 'derived_from_production_composition' as const } : {}),
      ...(mdfScope ? { mdfBoardScope: mdfScope } : {}),
    };

    let result: StatusAutomationActionRunResult;
    try {
      result = await runAutomationAction(tx, event.orderId, state, rule, context);
    } catch (error: unknown) {
      if (!(error instanceof ProductionActionStatusNotFoundError)) {
        throw error;
      }
      await recordRuleSkipped(tx, event, rule, 'target_status_missing');
      visited.delete(visitKey);
      continue;
    }

    if (result.status === 'executed') {
      await recordRuleApplied(tx, event, rule, result);
      // The action re-evaluated this composition and that nested pass already
      // handled the remaining rules against the fresh state.
      if (chain && chain.generation !== generation) return;
    } else {
      visited.delete(visitKey);
      if (result.skipReason !== undefined && MEANINGFUL_SKIP_REASONS.has(result.skipReason)) {
        await recordRuleSkipped(tx, event, rule, result.skipReason);
      }
    }
  }
}

export async function evaluateAllStatusAutomationRulesForOrder(
  tx: TransactionClient,
  input: ManualStatusAutomationOrderRefreshInput,
): Promise<StatusAutomationOrderRefreshSummary> {
  // Clear rules belong to this pass only (global priority order): a composition
  // re-evaluation that an action triggers must not run them ahead of it.
  const orders = manualRefreshOrders.get(tx) ?? new Set<number>();
  manualRefreshOrders.set(tx, orders);
  const ownMarker = !orders.has(input.orderId);
  orders.add(input.orderId);
  try {
    return await evaluateAllRulesForOrderInPass(tx, input);
  } finally {
    if (ownMarker) orders.delete(input.orderId);
  }
}

async function evaluateAllRulesForOrderInPass(
  tx: TransactionClient,
  input: ManualStatusAutomationOrderRefreshInput,
): Promise<StatusAutomationOrderRefreshSummary> {
  if (pinnedRules.has(tx)) throw new Error('MDF_PINNED_MANUAL_REFRESH_FORBIDDEN');
  let state = await loadOrderAutomationState(tx, input.orderId);
  if (state === null) {
    return emptyOrderRefreshSummary(input.orderId, false);
  }

  const rules = await listEnabledRulesForManualRefresh(tx);
  const summary = emptyOrderRefreshSummary(input.orderId, true);
  summary.evaluatedRuleCount = rules.length;
  if (rules.length === 0) {
    return summary;
  }

  const appliedActionTypes = new Set<string>();
  const visited = executedRules.get(tx) ?? new Set<string>();
  executedRules.set(tx, visited);
  for (const rule of rules) {
    const event = manualRefreshEventForRule(input, rule.eventType);
    state = await loadOrderAutomationState(tx, input.orderId);
    if (!state) break;
    evaluationStates.set(event, state);
    if (event.eventType === 'order.production_status_changed' && !isProductionOrderAction(rule)) {
      summary.skippedRuleCount += 1;
      await recordRuleSkipped(tx, event, rule, 'production_order_action_required');
      continue;
    }
    if (isMdfBoardEvent(rule.eventType)) {
      summary.skippedRuleCount += 1;
      await recordRuleSkipped(tx, event, rule, 'mdf_source_required');
      continue;
    }
    const evaluation = evaluateRuleConditions(rule, state, event);
    if (!evaluation.matched) {
      summary.skippedRuleCount += 1;
      if (evaluation.reason && MEANINGFUL_SKIP_REASONS.has(evaluation.reason)) {
        await recordRuleSkipped(tx, event, rule, evaluation.reason);
      }
      continue;
    }

    if (appliedActionTypes.has(rule.actionType)) {
      summary.skippedRuleCount += 1;
      await recordRuleSkipped(tx, event, rule, 'lower_priority_same_target');
      continue;
    }

    appliedActionTypes.add(rule.actionType);
    const visitKey = `${input.orderId}:${rule.id}:order`;
    if (visited.has(visitKey)) { summary.skippedRuleCount += 1; continue; }
    visited.add(visitKey);
    summary.matchedRuleCount += 1;
    const outboxIdempotencyKey = buildOutboxIdempotencyKey(event, rule);
    const context: AutomationActionContext = {
      actor: input.actor,
      requestId: input.requestId,
      ruleId: rule.id,
      ruleName: rule.name,
      eventType: rule.eventType,
      outboxIdempotencyKey,
      ...(rule.eventType === 'order.production_status_changed'
        ? { cause: 'derived_from_production_composition' as const } : {}),
    };

    let result: StatusAutomationActionRunResult;
    try {
      result = await runAutomationAction(tx, input.orderId, state, rule, context);
    } catch (error: unknown) {
      if (!(error instanceof ProductionActionStatusNotFoundError)) {
        throw error;
      }
      summary.skippedActionCount += 1;
      await recordRuleSkipped(tx, event, rule, 'target_status_missing');
      visited.delete(visitKey);
      continue;
    }

    if (result.status === 'executed') {
      summary.executedActionCount += 1;
      await recordRuleApplied(tx, event, rule, result);
    } else {
      visited.delete(visitKey);
      summary.skippedActionCount += 1;
      if (result.skipReason !== undefined && MEANINGFUL_SKIP_REASONS.has(result.skipReason)) {
        await recordRuleSkipped(tx, event, rule, result.skipReason);
      }
    }
  }

  return summary;
}

export async function evaluateMdfOrderMachineFilesPresentAutomation(
  tx: TransactionClient,
  input: MdfOrderMachineFilesPresentAutomationInput,
): Promise<void> {
  await dispatchMdfBoardEvent(tx, input);
}

export async function evaluateMdfBoardColumnAutomation(
  tx: TransactionClient,
  input: MdfBoardColumnAutomationInput,
): Promise<void> {
  await dispatchMdfBoardEvent(tx, input);
}

/** Single internal API for all five MDF events. Never called from board GET. */
export async function dispatchMdfBoardEvent(tx: TransactionClient, input: MdfBoardEventInput): Promise<void> {
  if (pinnedRules.has(tx)) throw new Error('MDF_PINNED_LEGACY_DISPATCH_FORBIDDEN');
  if (input.source) markMdfShadowSource(tx, input);
  if (!isStatusAutomationEnabled() || !input.source) return;
  // The board-event read compiles under PostgreSQL JIT for 10+ s on a busy host (its cost estimate is inflated):
  // off for this transaction, as in the MDF board commands.
  await tx.query('SET LOCAL jit=off');
  const usePins = process.env.BACKEND_MDF_PINNED_DISPATCH === 'true';
  let pins = liveMdfPins.get(tx);
  // Do not query a new set on later source dispatches in this transaction.
  // New/enabled rules take effect on the NEXT transaction, not halfway through.
  const rules = usePins && pins ? [] : await listEnabledRulesForManualRefresh(tx);
  if (usePins && !pins) {
    pins = !rules.some(rule => isMdfBoardEvent(rule.eventType)) ? [] : rules.filter(rule => isMdfBoardEvent(rule.eventType)
      || rule.eventType === 'order.production_status_changed')
      .map(rule => ({ ruleId: rule.id, version: rule.version }));
    liveMdfPins.set(tx, pins);
  }
  if (usePins) {
    if (!pins?.length) return;
    const resolved = await resolveMdfDispatchEvents(tx, input);
    await executePinnedMdfBatch(tx, { ...input, pins, events: resolved }, 'live_command');
    return;
  }
  const mdfRules = rules.filter(rule => isMdfBoardEvent(rule.eventType));
  if (!mdfRules.length) return;
  await executeResolvedMdfEvents(tx, input, await resolveMdfDispatchEvents(tx, input), mdfRules);
}

async function resolveMdfDispatchEvents(tx: TransactionClient, input: MdfBoardEventInput): Promise<MdfBoardResolvedEvent[]> {
  const initial = await loadMdfBoardEvents(tx, input.source);
  const resolved = initial.filter(e => e.scope.source.kind === input.source.kind && e.scope.source.id === input.source.id);
  // Resolve impacted mixed-order baths in their own full context, before any
  // status writes. This avoids circular evidence from earlier rules in the batch.
  const baths = new Set(initial.filter(e => e.scope.source.kind === 'bath'
    && !(input.source.kind === 'bath' && e.scope.source.id === input.source.id)).map(e => e.scope.source.id));
  for (const id of baths) resolved.push(...await loadMdfBoardEvents(tx, { kind: 'bath', id }));
  return resolved;
}

async function executeResolvedMdfEvents(
  tx: TransactionClient,
  input: Pick<MdfBoardEventInput, 'actor' | 'requestId' | 'sourceIdempotencyKey'>,
  resolved: readonly MdfBoardResolvedEvent[],
  rules: readonly StatusAutomationRule[],
): Promise<void> {
  await withMdfDetailAutomationContext(tx, () => executeResolvedMdfEventsInContext(tx, input, resolved, rules));
}

async function executeResolvedMdfEventsInContext(
  tx: TransactionClient,
  input: Pick<MdfBoardEventInput, 'actor' | 'requestId' | 'sourceIdempotencyKey'>,
  resolved: readonly MdfBoardResolvedEvent[],
  rules: readonly StatusAutomationRule[],
): Promise<void> {
  for (const entry of resolved) {
    if (!rules.some(rule => rule.eventType === entry.eventType)) continue;
    const eligible = entry.scope.details.filter(d => d.requiredQuantity > 0 && d.eligibleQuantity >= d.requiredQuantity);
    const event: StatusAutomationEvent = {
      eventType: entry.eventType, origin: 'user', orderId: entry.orderId,
      actor: input.actor, requestId: input.requestId,
      sourceIdempotencyKey: `${input.sourceIdempotencyKey}:${entry.scope.source.kind}:${entry.scope.source.id}:${entry.eventType}:order-${entry.orderId}`,
    };
    mdfScopes.set(event, entry.scope);
    if (!eligible.length) {
      for (const rule of rules.filter(r => r.eventType === event.eventType)) {
        await recordRuleSkipped(tx, event, rule, 'mdf_quantity_incomplete');
      }
      continue;
    }
    await evaluateStatusAutomation(tx, event);
  }
}

function emptyOrderRefreshSummary(
  orderId: number,
  orderFound: boolean,
): StatusAutomationOrderRefreshSummary {
  return {
    orderId,
    orderFound,
    evaluatedRuleCount: 0,
    matchedRuleCount: 0,
    executedActionCount: 0,
    skippedRuleCount: 0,
    skippedActionCount: 0,
  };
}

function manualRefreshEventForRule(
  input: ManualStatusAutomationOrderRefreshInput,
  eventType: StatusAutomationEventType,
): StatusAutomationEvent {
  return {
    eventType,
    origin: 'user',
    ...(eventType === 'order.production_status_changed' ? { cause: 'derived_from_production_composition' as const } : {}),
    orderId: input.orderId,
    actor: input.actor,
    requestId: input.requestId,
    sourceIdempotencyKey: `${input.sourceIdempotencyKey}:manual-${eventType}:order-${input.orderId}`,
  };
}

// Actions allowed on order.production_status_changed. Clearing only removes a
// status, so a composition re-evaluation it triggers cannot re-add it (no cycle);
// each rule still runs at most once per order per transaction (visited keys).
function isProductionOrderAction(rule: StatusAutomationRule): boolean {
  return rule.actionType === 'change_order_status' || rule.actionType === 'map_production_status_to_order_status'
    || rule.actionType === 'clear_details_production_status';
}

function buildOutboxIdempotencyKey(
  event: StatusAutomationEvent,
  rule: StatusAutomationRule,
): string {
  const baseKey = event.sourceIdempotencyKey ?? `req-${event.requestId}`;
  // orderId в ключе обязателен: перенос платежа гоняет автоматику для ДВУХ
  // заказов с одним requestId — без orderId второй outbox дропается ON CONFLICT.
  return `${baseKey}:automation-${rule.id}:order-${event.orderId}`;
}

async function runAutomationAction(
  tx: TransactionClient,
  orderId: number,
  state: OrderAutomationState,
  rule: StatusAutomationRule,
  context: AutomationActionContext,
): Promise<StatusAutomationActionRunResult> {
  const run = async (
    targetStatusId: number,
    action: () => Promise<AutomationActionResult>,
    mapping?: Pick<StatusAutomationActionRunResult, 'mappingSourceStatusId' | 'mappingDirection'>,
  ): Promise<StatusAutomationActionRunResult> => ({
    ...(await action()),
    resolvedTargetStatusId: targetStatusId,
    ...mapping,
  });

  switch (rule.actionType) {
    case 'change_order_status':
      return run(requireTargetStatusId(rule), () =>
        changeOrderStatusFromAutomationInTransaction(tx, orderId, requireTargetStatusId(rule), context),
      );
    case 'change_production_status':
      return run(requireTargetStatusId(rule), () =>
        changeProductionStatusFromAutomationInTransaction(tx, orderId, requireTargetStatusId(rule), context),
      );
    case 'change_details_production_status':
      return run(requireTargetStatusId(rule), () =>
        changeDetailsProductionStatusFromAutomationInTransaction(
          tx,
          orderId,
          requireTargetStatusId(rule),
          context,
          context.mdfBoardScope ? 'advance_only' : rule.actionConfig?.detailTransitionMode ?? 'set_exact',
        ),
      );
    case 'clear_details_production_status':
      return run(requireTargetStatusId(rule), () =>
        clearDetailsProductionStatusFromAutomationInTransaction(tx, orderId, requireTargetStatusId(rule), context),
      );
    case 'map_order_status_to_details_production_status': {
      const targetStatusId = resolveMappedStatusId(rule, state.orderStatusId);
      if (targetStatusId === null) {
        return { status: 'skipped', skipReason: 'mapping_source_status_missing', resolvedTargetStatusId: null };
      }
      return run(
        targetStatusId,
        () => changeDetailsProductionStatusFromAutomationInTransaction(tx, orderId, targetStatusId, context),
        { mappingSourceStatusId: state.orderStatusId, mappingDirection: 'order_to_details' },
      );
    }
    case 'map_production_status_to_order_status': {
      const sourceStatusId = uniformProductionStatus(state.productionSummary);
      if (sourceStatusId === null) {
        return { status: 'skipped', skipReason: 'mapping_source_status_missing', resolvedTargetStatusId: null };
      }
      const targetStatusId = resolveMappedStatusId(rule, sourceStatusId);
      if (targetStatusId === null) {
        return { status: 'skipped', skipReason: 'mapping_source_status_missing', resolvedTargetStatusId: null };
      }
      return run(
        targetStatusId,
        () => changeOrderStatusFromAutomationInTransaction(tx, orderId, targetStatusId,
          { ...context, cause: 'derived_from_production_composition' }),
        { mappingSourceStatusId: sourceStatusId, mappingDirection: 'production_to_order' },
      );
    }
    case 'move_ldsp_board_card':
      // Allowed only for saw-order events, which never come here: «ЛДСП-работы» evaluates and applies them itself.
      return { status: 'skipped', skipReason: 'ldsp_saw_order_required', resolvedTargetStatusId: null };
  }
}

function requireTargetStatusId(rule: StatusAutomationRule): number {
  if (rule.targetStatusId === null) {
    throw new Error(`Rule ${rule.id} has no target status`);
  }
  return rule.targetStatusId;
}

function resolveMappedStatusId(rule: StatusAutomationRule, sourceStatusId: number): number | null {
  return rule.actionConfig?.statusMapping?.entries.find((entry) =>
    entry.sourceStatusIds.includes(sourceStatusId),
  )?.targetStatusId ?? null;
}

async function recordRuleApplied(
  tx: TransactionClient,
  event: StatusAutomationEvent,
  rule: StatusAutomationRule,
  result: StatusAutomationActionRunResult,
): Promise<void> {
  await auditService.record(tx, {
    event: 'status_automation.rule_applied',
    entityType: 'status_automation_rule',
    entityId: rule.id,
    actorUserId: event.actor.id,
    actorUsername: event.actor.username,
    actorRole: event.actor.role,
    requestId: event.requestId,
    source: 'backend-status-automation',
    relatedOrderId: event.orderId,
    metadata: {
      ...productionEvaluationAudit(event, rule),
      ...(pinnedExecutionModes.has(tx) ? { executionMode: pinnedExecutionModes.get(tx) } : {}),
      eventType: event.eventType,
      actionType: rule.actionType,
      targetStatusId: result.resolvedTargetStatusId,
      ...(result.mappingDirection ? {
        configuredTargetStatusId: rule.targetStatusId,
        mappingSourceStatusId: result.mappingSourceStatusId ?? null,
        mappingDirection: result.mappingDirection,
      } : {}),
      ruleName: rule.name,
      statusCommandAuditId: result.auditId ?? null,
      ...(mdfScopes.has(event) ? { mdfBoardScope: mdfScopes.get(event), sourceIdempotencyKey: event.sourceIdempotencyKey } : {}),
      paymentStatusIdBefore: event.paymentStatusIdBefore ?? null,
      paymentStatusIdAfter: event.paymentStatusIdAfter ?? null,
      plannedCompletionDateBefore: event.plannedCompletionDateBefore ?? null,
      plannedCompletionDateAfter: event.plannedCompletionDateAfter ?? null,
    },
  });
}

async function recordRuleSkipped(
  tx: TransactionClient,
  event: StatusAutomationEvent,
  rule: StatusAutomationRule,
  reason: string,
): Promise<void> {
  await auditService.record(tx, {
    event: 'status_automation.rule_skipped',
    entityType: 'status_automation_rule',
    entityId: rule.id,
    actorUserId: event.actor.id,
    actorUsername: event.actor.username,
    actorRole: event.actor.role,
    requestId: event.requestId,
    source: 'backend-status-automation',
    relatedOrderId: event.orderId,
    metadata: {
      ...productionEvaluationAudit(event, rule),
      ...(pinnedExecutionModes.has(tx) ? { executionMode: pinnedExecutionModes.get(tx) } : {}),
      eventType: event.eventType,
      actionType: rule.actionType,
      targetStatusId: rule.targetStatusId,
      ruleName: rule.name,
      reason,
      ...(mdfScopes.has(event) ? { mdfBoardScope: mdfScopes.get(event), sourceIdempotencyKey: event.sourceIdempotencyKey } : {}),
      plannedCompletionDateBefore: event.plannedCompletionDateBefore ?? null,
      plannedCompletionDateAfter: event.plannedCompletionDateAfter ?? null,
    },
  });
}

function productionEvaluationAudit(event: StatusAutomationEvent, rule: StatusAutomationRule) {
  return {
    ...(event.signalOccurrenceId ? { signalOccurrenceId: event.signalOccurrenceId, signalCode: event.signalCode } : {}),
    ruleVersion: rule.version,
    cause: event.cause ?? (event.eventType === 'order.production_status_changed'
      || rule.actionType === 'map_production_status_to_order_status'
      ? 'derived_from_production_composition' : null),
    productionSummary: evaluationStates.get(event)?.productionSummary ?? null,
    productionScope: mdfScopes.has(event) ? 'mdf_eligible_details' : 'ordinary_order_details',
    productionConditionMode: rule.conditions.anyProductionStatusIn?.length ? 'any_status_presence'
      : rule.conditions.currentProductionStatusIn?.length
      || rule.actionType === 'map_production_status_to_order_status'
      || event.eventType === 'order.production_status_changed'
      ? 'uniform_equality' : rule.conditions.currentProductionStatusNotIn?.length ? 'forbidden_status_absence' : null,
  };
}
