import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service';
import { PgLabelPrintSawOrdersRepository, type SawOrderMark } from '../../label-print/adapters/pg-label-print-saw-orders-repository';
import { listEnabledRulesForEvent, loadRulesForPinnedExecution } from '../../status-automation/adapters/pg-status-automation-repository';
import { isStatusAutomationEnabled } from '../../status-automation/application/status-automation-runtime';
import {
  isLdspSawOrderEvent, LDSP_SAW_ORDER_EVENTS, type LdspSawOrderEventType, type StatusAutomationRule,
} from '../../status-automation/application/status-automation.types';
import { PgLdspBoardRepository, type LdspBoardAutomation } from '../adapters/pg-ldsp-board-repository';
import { decideLdspAutomationMove, isLdspStage, ldspStageNeeds, type LdspStage } from '../domain/ldsp-stage';
import { LdspBoardRuntimeConfigService } from '../ldsp-board-runtime-config.service';

const FIRST_SWEEP_DELAY_MS = 45_000;
const SWEEP_INTERVAL_MS = 60_000;
/** A sweep between the full ones looks only at the orders whose labels came in lately. */
const RECENT_WINDOW_MINUTES = 10;
/** The full sweep: after a start, once an hour and when the set of rules changed. */
const FULL_WINDOW_MINUTES = 30 * 24 * 60;
const FULL_SWEEP_EVERY_MS = 60 * 60_000;
const MARKS_BATCH = 200;

export interface LdspAutomationSweepResult { rules: number; candidates: number; moved: number; skipped: number; failed: number }

type RuleOutcome = 'moved' | 'skipped' | 'none';

/** The rule of the board with its target column read and checked. */
interface BoardRule { rule: StatusAutomationRule; eventType: LdspSawOrderEventType; stage: LdspStage }

/**
 * Whether the saw order is in the state the event names. «Напечатана бирка детали» — at least one label of a part;
 * «распилены все детали» — labels of all pieces, and only when the numbers of the part labels are known for every
 * printed file (otherwise offcut labels may be counted in and the order would look sawn too early).
 */
export function ldspSawOrderEventHolds(eventType: LdspSawOrderEventType, mark: SawOrderMark): boolean {
  if (eventType === 'ldsp.saw_order.label_printed') return mark.printedCount >= 1;
  return mark.exact && mark.pieceCount > 0 && mark.printedCount >= mark.pieceCount;
}

/**
 * «ЛДСП-работы» moved by the rules of «Автостатусы». A saw order has no command of its own to hang a rule on —
 * its labels come from the agent of the saw centre, its composition from the agent of «Базис-Раскрой» — so the
 * state is looked at on a timer: for every enabled rule of a saw-order event, the orders with printed labels the
 * rule has not worked on yet. A rule works on an order once (`ldsp_board_rule_runs`): a card taken back by hand is
 * not moved again by the same rule. Every order is handled in its own transaction under the lock of the order.
 */
@Injectable()
export class LdspBoardAutomationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LdspBoardAutomationService.name);
  private timers: NodeJS.Timeout[] = [];
  private sweeping = false;
  private lastFullAt = 0;
  private lastRuleSignature = '';
  /** Orders looked at per query of a sweep. */
  pageSize = 500;

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(PgLdspBoardRepository) private readonly board: PgLdspBoardRepository,
    @Inject(PgLabelPrintSawOrdersRepository) private readonly labels: PgLabelPrintSawOrdersRepository,
    @Inject(LdspBoardRuntimeConfigService) private readonly config: LdspBoardRuntimeConfigService,
  ) {}

  onModuleInit(): void {
    if (!this.active()) return;
    this.timers = [
      setTimeout(() => { void this.tick(); }, FIRST_SWEEP_DELAY_MS),
      setInterval(() => { void this.tick(); }, SWEEP_INTERVAL_MS),
    ];
    for (const timer of this.timers) timer.unref?.();
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) { clearTimeout(timer); clearInterval(timer); }
    this.timers = [];
  }

  private active(): boolean {
    return this.config.enabled() && isStatusAutomationEnabled();
  }

  /** One timer step: never two at once, never throws. */
  async tick(now = Date.now()): Promise<void> {
    if (this.sweeping || !this.active()) return;
    this.sweeping = true;
    try {
      const rules = await this.rules();
      const signature = rules.map(({ rule }) => `${rule.id}:${rule.version}`).join(',');
      const full = signature !== this.lastRuleSignature || now - this.lastFullAt >= FULL_SWEEP_EVERY_MS;
      const result = await this.sweep(full ? FULL_WINDOW_MINUTES : RECENT_WINDOW_MINUTES, rules);
      if (full && result.failed === 0) { this.lastFullAt = now; this.lastRuleSignature = signature; }
      if (result.moved > 0 || result.failed > 0) {
        this.logger.log(`ldsp board rules: moved ${result.moved}, skipped ${result.skipped}, failed ${result.failed} of ${result.candidates}`);
      }
    } catch (error: unknown) {
      this.logger.warn(`ldsp board rules sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.sweeping = false;
    }
  }

  /** Enabled rules of the saw-order events with a readable target column, in the order they are applied. */
  async rules(): Promise<BoardRule[]> {
    const lists = await this.db.transaction(async (tx) => {
      const found: StatusAutomationRule[] = [];
      for (const eventType of LDSP_SAW_ORDER_EVENTS) found.push(...await listEnabledRulesForEvent(tx, eventType));
      return found;
    });
    return lists
      .flatMap((rule): BoardRule[] => {
        const stage = rule.actionConfig?.ldspStage;
        return rule.actionType === 'move_ldsp_board_card' && isLdspSawOrderEvent(rule.eventType) && isLdspStage(stage)
          ? [{ rule, eventType: rule.eventType, stage }] : [];
      })
      .sort((a, b) => a.rule.priority - b.rule.priority || a.rule.id - b.rule.id);
  }

  /** Applies the rules to the orders whose labels were received within the window. */
  async sweep(windowMinutes: number, rules?: BoardRule[]): Promise<LdspAutomationSweepResult> {
    const active = rules ?? await this.rules();
    const result: LdspAutomationSweepResult = { rules: active.length, candidates: 0, moved: 0, skipped: 0, failed: 0 };
    if (!active.length) return result;
    const ruleIds = active.map(({ rule }) => rule.id);
    const requestId = `ldsp-board-rules-${randomUUID()}`;
    // Page after page by the id of the order, to the end: orders that are not ready stay candidates and must not
    // keep the later ones from being looked at.
    for (let after = 0, done = false; !done;) {
      const page = await this.board.automationCandidates(ruleIds, windowMinutes, after, this.pageSize);
      ({ lastOrderId: after, done } = page);
      result.candidates += page.pairs.length;
      const wanted = new Map<number, Set<number>>();
      for (const pair of page.pairs) wanted.set(pair.orderId, (wanted.get(pair.orderId) ?? new Set<number>()).add(pair.ruleId));
      const orderIds = [...wanted.keys()];
      for (let from = 0; from < orderIds.length; from += MARKS_BATCH) {
        for (const mark of await this.labels.marks(orderIds.slice(from, from + MARKS_BATCH))) {
          // By priority: a card moved by one rule is seen in its new column by the next one.
          for (const boardRule of active) {
            if (!wanted.get(mark.orderId)?.has(boardRule.rule.id) || !ldspSawOrderEventHolds(boardRule.eventType, mark)) continue;
            try {
              const outcome = await this.apply(mark.orderId, boardRule, requestId);
              if (outcome === 'moved') result.moved += 1;
              else if (outcome === 'skipped') result.skipped += 1;
            } catch (error: unknown) {
              result.failed += 1;
              this.logger.warn(`ldsp board rule ${boardRule.rule.id} failed: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        }
      }
    }
    return result;
  }

  /**
   * One rule on one order, everything re-read under the lock of the order: the rule (still enabled, the same
   * version), that it has not worked on the order yet, the labels and the card. Nothing is written when the order
   * is not in the state of the event any more, or its composition changed after the stage was confirmed (a person
   * confirms it first; the rule tries again later).
   */
  private apply(orderId: number, boardRule: BoardRule, requestId: string): Promise<RuleOutcome> {
    const { rule, eventType, stage } = boardRule;
    return this.board.transaction(async (tx): Promise<RuleOutcome> => {
      const order = await this.board.lockOrder(tx, orderId);
      if (!order || order.mergedIntoOrderId !== null) return 'none';
      const [current] = await loadRulesForPinnedExecution(tx, [rule.id]);
      if (!current || !current.isEnabled || current.version !== rule.version) return 'none';
      if (await this.board.ruleRunExists(tx, orderId, rule.id)) return 'none';
      const [mark] = await this.labels.marks([orderId], tx);
      if (!mark || !ldspSawOrderEventHolds(eventType, mark)) return 'none';
      const automation: LdspBoardAutomation = {
        ruleId: rule.id, ruleName: rule.name, ruleVersion: rule.version, eventType, requestId,
        printedCount: mark.printedCount, pieceCount: mark.pieceCount,
      };
      const decision = decideLdspAutomationMove(order.card.stage, stage, ldspStageNeeds(order.totals));
      if (decision !== 'move') {
        await this.board.writeRuleRun(tx, order, automation, { skipped: { reason: decision, toStage: stage } });
        return 'skipped';
      }
      if (order.card.version > 0 && order.fingerprint !== order.card.confirmedFingerprint) return 'none';
      const moveId = await this.board.writeMove(tx, order, { kind: 'move', toStage: stage, automation });
      await this.board.writeRuleRun(tx, order, automation, { moved: { moveId, toStage: stage } });
      return 'moved';
    });
  }
}
