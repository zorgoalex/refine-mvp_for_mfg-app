/**
 * «Распилено» from the CNC chat — pure rules (plan spec_erp/plans/cnc-chat-sawn-signals, §11–§14).
 * A 👍 under a file the bot sent is an incoming signal; the journal records it whatever the MDF board does.
 */

export type MessageRole = 'file' | 'comment' | 'unknown';
export type RoleSource = 'worker_audit' | 'send_order' | 'ambiguous';
export type PeerType = 'user' | 'channel' | 'chat';
export type AuthorsState = 'complete' | 'partial' | 'unavailable';
export type ApplyState =
  | 'pending' | 'held_disabled' | 'held_baseline' | 'held_history' | 'held_return_barrier' | 'held_engine'
  | 'retry_wait' | 'failed_final' | 'applied' | 'already_completed' | 'closed';
export type BlockedReason =
  | 'stale_observation' | 'closed' | 'return_barrier' | 'engine_mode' | 'already_completed' | 'already_applied'
  | 'read_only' | 'not_eligible';

export const POSITIVE_OBSERVATION_MAX_AGE_MS = 15 * 60_000;
export const FRESH_REACTION_MAX_AGE_MS = 6 * 60 * 60_000;
export const FRESH_PREVIOUS_POLL_MAX_AGE_MS = 30 * 60_000;
export const AUTHORS_RECHECK_MS = 30 * 60_000;
export const OBSERVATION_WINDOW_DAYS = 30;
export const RECENT_SEND_MS = 7 * 24 * 60 * 60_000;
export const RECENT_POLL_INTERVAL_MS = 2 * 60_000;
export const OLD_POLL_INTERVAL_MS = 30 * 60_000;
export const MAX_APPLY_ATTEMPTS = 10;

/** States the automatic path (after a report, retries) may pick up. */
export const AUTO_APPLY_STATES: readonly ApplyState[] = ['pending', 'retry_wait'];
/** States a user may apply with «Применить накопленные» (an explicit confirmation bypasses the switch). */
export const MANUAL_APPLY_STATES: readonly ApplyState[] = [
  'pending', 'held_disabled', 'held_baseline', 'held_history', 'retry_wait', 'failed_final',
];
export const TERMINAL_APPLY_STATES: readonly ApplyState[] = ['applied', 'already_completed', 'closed'];

/**
 * Role of every message id of one manual send (F17). The worker always sends the files one message each and then
 * a separate «Задание №…» message last, even without the user's text.
 * 1) the worker audit says which message carried the reply text; 2) otherwise ids = files + 1 → the last is the
 * comment, ids = files → all are files; 3) anything else is ambiguous → `unknown` (journal only).
 */
export function resolveMessageRoles(input: {
  sentMessageIds: readonly string[];
  fileCount: number;
  auditRoles: ReadonlyMap<string, 'file' | 'comment'>;
}): Map<string, { role: MessageRole; source: RoleSource }> {
  const roles = new Map<string, { role: MessageRole; source: RoleSource }>();
  const ids = input.sentMessageIds;
  const allAudited = ids.length > 0 && ids.every((id) => input.auditRoles.has(id));
  if (allAudited) {
    for (const id of ids) roles.set(id, { role: input.auditRoles.get(id)!, source: 'worker_audit' });
    return roles;
  }
  if (input.fileCount > 0 && ids.length === input.fileCount + 1) {
    ids.forEach((id, index) => roles.set(id, {
      role: index === ids.length - 1 ? 'comment' : 'file',
      source: 'send_order',
    }));
    return roles;
  }
  if (input.fileCount > 0 && ids.length === input.fileCount) {
    for (const id of ids) roles.set(id, { role: 'file', source: 'send_order' });
    return roles;
  }
  for (const id of ids) {
    const audited = input.auditRoles.get(id);
    roles.set(id, audited ? { role: audited, source: 'worker_audit' } : { role: 'unknown', source: 'ambiguous' });
  }
  return roles;
}

/** Only a file message can open or keep a packet signal (parity with the old import and #207). */
export function roleOpensPacketSignal(role: MessageRole): boolean {
  return role === 'file';
}

export interface ReportedReactor {
  peerType: PeerType;
  peerId: string;
  displayName: string | null;
  username: string | null;
  reactedAt: string | null;
  /** Reactions of the set this person left, as reported; absent = unknown. */
  reactions?: string[];
}

export interface OpenEpisode {
  signalId: number;
  peerType: PeerType | 'anonymous';
  peerId: string;
  /** Stored reactions; null = unknown. */
  reactions?: string[] | null;
}

export interface EpisodeDiff {
  open: Array<ReportedReactor | { peerType: 'anonymous'; peerId: '0'; displayName: null; username: null; reactedAt: null;
    reactions?: undefined }>;
  close: number[];
}

const ANONYMOUS = { peerType: 'anonymous', peerId: '0', displayName: null, username: null, reactedAt: null } as const;

/**
 * Reactor episodes of one present message (F6, F14). Named episodes are closed only by a complete list; with a
 * partial/unavailable/absent list a 👍 without any open episode opens one anonymous episode, and only 0 👍 closes.
 */
export function diffEpisodes(input: {
  thumbsCount: number;
  authors: { state: AuthorsState; reactors: ReportedReactor[] } | null;
  open: readonly OpenEpisode[];
}): EpisodeDiff {
  if (input.thumbsCount <= 0) return { open: [], close: input.open.map((episode) => episode.signalId) };
  const key = (peerType: string, peerId: string) => `${peerType}:${peerId}`;
  const openKeys = new Map(input.open.map((episode) => [key(episode.peerType, episode.peerId), episode.signalId]));
  const reactors = input.authors?.state === 'unavailable' ? [] : uniqueReactors(input.authors?.reactors ?? []);
  const toOpen: EpisodeDiff['open'] = reactors.filter((reactor) => !openKeys.has(key(reactor.peerType, reactor.peerId)));
  const close: number[] = [];
  if (input.authors?.state === 'complete' && reactors.length > 0) {
    const present = new Set(reactors.map((reactor) => key(reactor.peerType, reactor.peerId)));
    for (const episode of input.open) if (!present.has(key(episode.peerType, episode.peerId))) close.push(episode.signalId);
  } else if (reactors.length > 0) {
    // A named author is now known: the anonymous placeholder is superseded.
    for (const episode of input.open) if (episode.peerType === 'anonymous') close.push(episode.signalId);
  }
  const remainingOpen = input.open.length - close.length + toOpen.length;
  if (remainingOpen === 0) toOpen.push(ANONYMOUS);
  return { open: toOpen, close };
}

function uniqueReactors(reactors: readonly ReportedReactor[]): ReportedReactor[] {
  const seen = new Set<string>();
  return reactors.filter((reactor) => {
    const key = `${reactor.peerType}:${reactor.peerId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Reported reactions → those of the set, canonical, in the set's order, without repeats; nothing left = unknown. */
export function knownReactions(values: readonly string[] | undefined, set: readonly string[]): string[] | null {
  const seen = new Set((values ?? []).map(canonicalReaction));
  const known = set.filter((reaction) => seen.has(reaction));
  return known.length > 0 ? known : null;
}

export interface EpisodeReactionChange { signalId: number; before: string[] | null; after: string[] }

/**
 * Which open episodes get another «какая реакция» value. Descriptive only: episodes, origin and packet signals never
 * depend on it. Only what one reading really showed for the person is stored — nothing is merged across readings or
 * inferred from the message — and unknown never replaces known. A cut-off list may miss the person's second reaction,
 * so it only fills an unknown value, unless a single reaction of the set stands on the message.
 */
export function episodeReactionChanges(input: {
  authors: { state: AuthorsState; reactors: ReportedReactor[] } | null;
  messageReactions: string[] | null;
  open: readonly OpenEpisode[];
  closed: readonly number[];
  set: readonly string[];
}): EpisodeReactionChange[] {
  const reactors = input.authors?.state === 'unavailable' ? [] : uniqueReactors(input.authors?.reactors ?? []);
  const observed = new Map(reactors.map((reactor) => [`${reactor.peerType}:${reactor.peerId}`,
    knownReactions(reactor.reactions, input.set)]));
  const fullReading = input.authors?.state === 'complete' || input.messageReactions?.length === 1;
  const changes: EpisodeReactionChange[] = [];
  for (const episode of input.open) {
    if (input.closed.includes(episode.signalId)) continue;
    const before = episode.reactions ?? null;
    const after = episode.peerType === 'anonymous'
      ? input.messageReactions : observed.get(`${episode.peerType}:${episode.peerId}`) ?? null;
    if (!after || (before && episode.peerType !== 'anonymous' && !fullReading)) continue;
    // Compared as a set: reordering the set in the settings is not a change of the reaction.
    if (before && sameReactionSet(before, after)) continue;
    changes.push({ signalId: episode.signalId, before, after });
  }
  return changes;
}

/**
 * Notification freshness (F7): fresh only for a message sent after activation and either a known reaction time
 * within 6 h, or a previous successful poll ≤30 min earlier that saw 0 👍. Everything else is «late»: journal,
 * audit and the packet event, but no per-order notification fan-out.
 */
export function signalFreshness(input: {
  observedAt: Date;
  sendFinishedAt: Date;
  activatedAt: Date;
  reactedAt: Date | null;
  previousSuccessfulPollAt: Date | null;
  previousThumbsCount: number;
}): 'fresh' | 'late' {
  if (input.sendFinishedAt.getTime() < input.activatedAt.getTime()) return 'late';
  if (input.reactedAt && input.observedAt.getTime() - input.reactedAt.getTime() <= FRESH_REACTION_MAX_AGE_MS) return 'fresh';
  if (
    input.previousSuccessfulPollAt
    && input.previousThumbsCount === 0
    && input.observedAt.getTime() - input.previousSuccessfulPollAt.getTime() <= FRESH_PREVIOUS_POLL_MAX_AGE_MS
  ) return 'fresh';
  return 'late';
}

/**
 * Baseline (never auto-applied): the reaction was already there at the first poll of a message sent before
 * activation, or at the first poll under a new reaction set of a message sent before that set changed.
 */
export function signalOrigin(input: {
  sendFinishedAt: Date; activatedAt: Date; firstPoll: boolean;
  /** First successful observation of this message under the claim's reaction set revision (after a change). */
  firstUnderRevision?: boolean; reactionsChangedAt?: Date | null;
}): 'live' | 'baseline' {
  if (input.firstPoll && input.sendFinishedAt.getTime() < input.activatedAt.getTime()) return 'baseline';
  // «First under a new set» already means the message existed (or its send had started) before the change:
  // registration stamps a later message with the current revision.
  if (input.firstUnderRevision) return 'baseline';
  return 'live';
}

// ───────────────────────── configurable «Распилено» reactions ─────────────────────────

export const DEFAULT_SAWN_REACTIONS: readonly string[] = ['👍'];
export const MAX_SAWN_REACTIONS = 8;
const MAX_REACTION_CODE_POINTS = 16;
const VARIATION_SELECTORS = /[\uFE0E\uFE0F]/gu;

/** Canonical form shared with the worker: no variation selectors, NFC (Telegram sends «❤», pickers insert «❤️»). */
export function canonicalReaction(value: string): string {
  return value.replace(VARIATION_SELECTORS, '').normalize('NFC');
}

/** One ordinary emoji: a single grapheme with a pictograph or a flag letter, no letters/digits/spaces/controls. */
export function isValidSawnReaction(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  if ([...value].length > MAX_REACTION_CODE_POINTS) return false;
  if (/[\p{L}\p{N}\p{White_Space}\p{Cc}]/u.test(value)) return false;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(value)) return false;
  const segments = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value)];
  return segments.length === 1;
}

/** Validates, canonicalises and de-duplicates (first occurrence wins, order kept). Throws a message on failure. */
export function normalizeSawnReactions(values: readonly string[]): string[] {
  const result: string[] = [];
  for (const raw of values) {
    if (!isValidSawnReaction(raw)) throw new Error(`invalid reaction: ${JSON.stringify(raw)}`);
    const value = canonicalReaction(raw);
    if (value.length === 0 || !isValidSawnReaction(value)) throw new Error(`invalid reaction: ${JSON.stringify(raw)}`);
    if (!result.includes(value)) result.push(value);
  }
  if (result.length === 0) throw new Error('at least one reaction is required');
  if (result.length > MAX_SAWN_REACTIONS) throw new Error(`at most ${MAX_SAWN_REACTIONS} reactions`);
  return result;
}

/** The same set regardless of order. */
export function sameReactionSet(left: readonly string[], right: readonly string[]): boolean {
  const a = new Set(left.map(canonicalReaction));
  const b = new Set(right.map(canonicalReaction));
  return a.size === b.size && [...a].every((value) => b.has(value));
}

/** Stored setting value (absent row → default set, revision 0); tolerant to a malformed row. */
export function parseSawnReactionsSetting(value: unknown): { reactions: string[]; revision: number; changedAt: Date | null } {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : null;
  const revision = Number(record?.revision);
  const changedAt = typeof record?.changedAt === 'string' ? new Date(record.changedAt) : null;
  let reactions: string[];
  try {
    reactions = Array.isArray(record?.value) ? normalizeSawnReactions(record!.value as string[]) : [...DEFAULT_SAWN_REACTIONS];
  } catch {
    reactions = [...DEFAULT_SAWN_REACTIONS];
  }
  return {
    reactions,
    revision: Number.isInteger(revision) && revision > 0 ? revision : 0,
    changedAt: changedAt && !Number.isNaN(changedAt.getTime()) ? changedAt : null,
  };
}

export function initialApplyState(input: { origin: 'live' | 'baseline'; applyToPacket: boolean }): ApplyState {
  if (input.origin === 'baseline') return 'held_baseline';
  return input.applyToPacket ? 'pending' : 'held_disabled';
}

export function nextPollDelayMs(sendFinishedAt: Date, now: Date): number {
  return now.getTime() - sendFinishedAt.getTime() <= RECENT_SEND_MS ? RECENT_POLL_INTERVAL_MS : OLD_POLL_INTERVAL_MS;
}

export function retryDelayMs(attempts: number): number {
  return Math.min(300_000, 2_000 * 2 ** Math.max(0, attempts - 1));
}

export interface ApplyDecisionInput {
  mode: 'auto' | 'manual' | 'preview';
  applyState: ApplyState;
  origin: 'live' | 'baseline';
  engineQueued: boolean;
  signalOpen: boolean;
  anyFileMessageMissing: boolean;
  lastPositiveObservedAt: Date;
  now: Date;
  packetCompleted: boolean;
  returnBarrier: boolean;
  returnHistory: boolean;
  applyToPacket: boolean;
}

export type ApplyDecision =
  | { kind: 'apply' }
  | { kind: 'hold'; state: ApplyState; reason: BlockedReason }
  | { kind: 'blocked'; reason: BlockedReason };

/**
 * One decision table (F12), evaluated under the packet and signal locks after the MDF boundary.
 * `hold` persists a state; `blocked` answers without changing the signal (F11: a stale observation recovers by
 * itself at the next positive poll).
 */
export function decideApply(input: ApplyDecisionInput): ApplyDecision {
  if (input.applyState === 'applied') return { kind: 'blocked', reason: 'already_applied' };
  if (input.applyState === 'already_completed') return { kind: 'blocked', reason: 'already_completed' };
  if (input.applyState === 'closed' || !input.signalOpen) return { kind: 'blocked', reason: 'closed' };
  // A baseline 👍 is applied only by an explicit user confirmation, never by the automatic path (R2 #1).
  if (input.mode === 'auto' && input.origin === 'baseline') return { kind: 'blocked', reason: 'not_eligible' };
  const allowed = input.mode === 'auto' ? AUTO_APPLY_STATES : MANUAL_APPLY_STATES;
  if (!allowed.includes(input.applyState) && !(input.mode !== 'auto' && input.applyState === 'held_engine')) {
    return { kind: 'blocked', reason: input.applyState === 'held_return_barrier' ? 'return_barrier' : 'not_eligible' };
  }
  if (input.engineQueued) return { kind: 'hold', state: 'held_engine', reason: 'engine_mode' };
  if (input.anyFileMessageMissing) return { kind: 'blocked', reason: 'closed' };
  if (input.now.getTime() - input.lastPositiveObservedAt.getTime() > POSITIVE_OBSERVATION_MAX_AGE_MS) {
    return { kind: 'blocked', reason: 'stale_observation' };
  }
  if (input.packetCompleted) return { kind: 'hold', state: 'already_completed', reason: 'already_completed' };
  if (input.returnBarrier) return { kind: 'hold', state: 'held_return_barrier', reason: 'return_barrier' };
  if (input.mode === 'auto') {
    if (input.returnHistory) return { kind: 'hold', state: 'held_history', reason: 'not_eligible' };
    if (!input.applyToPacket) return { kind: 'hold', state: 'held_disabled', reason: 'not_eligible' };
  }
  return { kind: 'apply' };
}

/** Errors of the MDF boundary that mean «try again later» (read-only mode, cutover freeze from #207). */
export const MDF_RETRY_LATER_CODES: readonly string[] = ['MDF_ENGINE_READ_ONLY', 'MDF_CUTOVER_IN_PROGRESS'];
