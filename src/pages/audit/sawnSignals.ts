import type { Dayjs } from 'dayjs';
import type {
  CncSawnApplyConfirmItem,
  CncSawnApplyPreviewItem,
  CncSawnApplyResultKind,
  CncSawnApplyState,
  CncSawnBlockedReason,
  CncSawnMessageRole,
  CncSawnSignalItem,
  CncSawnSignalOrigin,
  CncSawnSignalReactor,
  CncSawnSignalsQuery,
} from '../../api/types/cncSawnSignals.types';
import { formatDateTimeFull } from '../../utils/dateFormat';

export const SAWN_APPLY_STATE_LABELS: Record<CncSawnApplyState, string> = {
  pending: 'Ожидает переноса',
  held_disabled: 'Не перенесён: перенос выключен',
  held_baseline: 'Не перенесён: накоплен до запуска или до смены реакций',
  held_history: 'Не перенесён: пакет возвращали вручную',
  held_return_barrier: 'Не перенесён: пакет возвращён в работу',
  held_engine: 'Не перенесён: пакеты ведёт движок',
  retry_wait: 'Повтор позже',
  failed_final: 'Ошибка переноса',
  applied: 'Перенесён',
  already_completed: 'Уже завершён',
  closed: 'Закрыт (реакция снята)',
};

export const SAWN_APPLY_STATE_COLORS: Record<CncSawnApplyState, string> = {
  pending: 'processing',
  held_disabled: 'default',
  held_baseline: 'default',
  held_history: 'gold',
  held_return_barrier: 'orange',
  held_engine: 'default',
  retry_wait: 'gold',
  failed_final: 'red',
  applied: 'green',
  already_completed: 'green',
  closed: 'default',
};

export const SAWN_BLOCKED_REASON_LABELS: Record<CncSawnBlockedReason, string> = {
  stale_observation: 'Сигнал устарел: ERP давно не видела реакцию',
  closed: 'Реакция уже снята',
  return_barrier: 'Пакет возвращён в работу',
  engine_mode: 'Пакеты ведёт движок',
  already_completed: 'Пакет уже завершён',
  already_applied: 'Сигнал уже применён',
  read_only: 'Учёт переключается, повторите позже',
};

export const SAWN_APPLY_RESULT_LABELS: Record<CncSawnApplyResultKind, string> = {
  applied: 'Применено',
  stale_conflict: 'Устарело — обновите предпросмотр',
  blocked: 'Заблокировано',
  retry_later: 'Повторите позже',
};

export const SAWN_APPLY_RESULT_COLORS: Record<CncSawnApplyResultKind, string> = {
  applied: 'green',
  stale_conflict: 'gold',
  blocked: 'red',
  retry_later: 'orange',
};

export const SAWN_ROLE_LABELS: Record<CncSawnMessageRole, string> = {
  file: 'файл',
  comment: 'комментарий',
  unknown: 'неизвестно',
};

export const SAWN_ORIGIN_LABELS: Record<CncSawnSignalOrigin, string> = {
  live: 'новый',
  baseline: 'накоплен',
};

export const SAWN_APPLY_STATE_OPTIONS = (Object.keys(SAWN_APPLY_STATE_LABELS) as CncSawnApplyState[])
  .map((value) => ({ value, label: SAWN_APPLY_STATE_LABELS[value] }));

export interface SawnFilterValues {
  period?: [Dayjs, Dayjs] | null;
  cutJobDisplayNumber?: string | null;
  applyState?: CncSawnApplyState | null;
  openOnly?: boolean;
}

export function buildSawnSignalsQuery(values: SawnFilterValues, page = 1, pageSize = 50): CncSawnSignalsQuery {
  return {
    from: values.period?.[0]?.startOf('day').toISOString(),
    to: values.period?.[1]?.endOf('day').toISOString(),
    cutJobDisplayNumber: values.cutJobDisplayNumber?.trim() || undefined,
    applyState: values.applyState || undefined,
    openOnly: values.openOnly ? true : undefined,
    page,
    pageSize,
  };
}

export function sawnReactorText(reactor: CncSawnSignalReactor | null): string {
  if (!reactor) return 'скрыто Telegram';
  const name = reactor.displayName?.trim();
  const username = reactor.username?.trim();
  if (name && username) return `${name} (@${username})`;
  if (name) return name;
  if (username) return `@${username}`;
  return '—';
}

/** Emoji the person put; an unknown reaction (old records, a hidden list) is a dash. */
export function sawnReactionsText(reactions: readonly string[] | null | undefined): string {
  return reactions?.length ? reactions.join(' ') : '—';
}

export function sawnEligibleIds(items: readonly CncSawnApplyPreviewItem[]): number[] {
  return items.filter((item) => item.eligible).map((item) => item.packetSignalId);
}

/** Confirm payload: only eligible previewed items that are still checked, with their digests. */
export function buildSawnConfirmItems(
  items: readonly CncSawnApplyPreviewItem[],
  selectedIds: readonly number[],
): CncSawnApplyConfirmItem[] {
  const selected = new Set(selectedIds);
  return items
    .filter((item) => item.eligible && selected.has(item.packetSignalId))
    .map((item) => ({ packetSignalId: item.packetSignalId, effectDigest: item.effectDigest }));
}

/** Packet-signal states the backend offers in «Применить накопленные» (manual states + held ones it explains). */
export const SAWN_CANDIDATE_STATES: readonly CncSawnApplyState[] = [
  'pending', 'held_disabled', 'held_baseline', 'held_history', 'retry_wait', 'failed_final',
  'held_engine', 'held_return_barrier',
];

/** Selected packets previewed per request: each preview replays the whole apply, so a request stays short. */
export const SAWN_PREVIEW_BATCH = 5;

export interface SawnCandidate {
  packetSignalId: number;
  cuttingSequenceNo: number | null;
  /** Number shown in the chat («Раскрой №…»), the only one shown to people. */
  cutJobDisplayNumber: string | null;
  /** One cutting can be sent several times under one number: the file and the time tell them apart. */
  programName: string | null;
  sentAt: string | null;
  applyState: CncSawnApplyState;
}

/**
 * Open packet signals of the journal rows, one per packet signal, in the backend's order
 * (cutting sequence number, nulls last, then id).
 */
export function collectSawnCandidates(items: readonly CncSawnSignalItem[]): SawnCandidate[] {
  const byId = new Map<number, SawnCandidate>();
  for (const item of items) {
    const ps = item.packetSignal;
    if (!ps || ps.closedObservedAt || !SAWN_CANDIDATE_STATES.includes(ps.applyState)) continue;
    if (!byId.has(ps.packetSignalId)) {
      byId.set(ps.packetSignalId, { packetSignalId: ps.packetSignalId, cuttingSequenceNo: item.cuttingSequenceNo,
        cutJobDisplayNumber: item.cutJobDisplayNumber, programName: item.programName ?? null, sentAt: null,
        applyState: ps.applyState });
    }
    // Only an open reaction on the file stands behind the signal: a comment or a cleared one may belong to another send.
    // Rows come newest first, so the earliest such reaction wins.
    if (item.messageRole === 'file' && !item.clearedObservedAt && !item.messageMissingObservedAt) {
      byId.get(ps.packetSignalId)!.sentAt = item.sentAt ?? null;
    }
  }
  return [...byId.values()].sort((a, b) => {
    if (a.cuttingSequenceNo === null && b.cuttingSequenceNo !== null) return 1;
    if (b.cuttingSequenceNo === null && a.cuttingSequenceNo !== null) return -1;
    return (a.cuttingSequenceNo ?? 0) - (b.cuttingSequenceNo ?? 0) || a.packetSignalId - b.packetSignalId;
  });
}

/** Accessible name of a row's checkbox: number, file and time of sending. */
export function sawnCandidateLabel(candidate: Pick<SawnCandidate, 'cutJobDisplayNumber' | 'programName' | 'sentAt'>): string {
  return [`Отметить раскрой ${candidate.cutJobDisplayNumber ?? '—'}`, candidate.programName,
    candidate.sentAt && `отправлен ${formatDateTimeFull(candidate.sentAt)}`].filter(Boolean).join(', ');
}

export function sawnChunks<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

/** Selected ids that still need a preview (not previewed yet), in candidate order. */
export function sawnIdsToPreview(
  candidates: readonly SawnCandidate[],
  selectedIds: readonly number[],
  previewedIds: ReadonlySet<number>,
): number[] {
  const selected = new Set(selectedIds);
  return candidates.map((c) => c.packetSignalId).filter((id) => selected.has(id) && !previewedIds.has(id));
}
