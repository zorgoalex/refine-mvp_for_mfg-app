import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canonicalReaction, decideApply, diffEpisodes, episodeReactionChanges, initialApplyState, isValidSawnReaction, knownReactions,
  normalizeSawnReactions,
  parseSawnReactionsSetting, resolveMessageRoles, roleOpensPacketSignal, sameReactionSet, signalFreshness, signalOrigin,
  type ApplyDecisionInput,
} from './cnc-chat-signals.domain';
import { parseSawnSignalReport } from './cnc-chat-signals.dto';

const at = (iso: string) => new Date(iso);

describe('resolveMessageRoles (F17)', () => {
  it('takes roles from the worker audit when every message is audited', () => {
    const roles = resolveMessageRoles({ sentMessageIds: ['10', '11', '12'], fileCount: 3,
      auditRoles: new Map([['10', 'file'], ['11', 'file'], ['12', 'comment']]) });
    expect([...roles.values()].map((role) => role.role)).toEqual(['file', 'file', 'comment']);
    expect(roles.get('12')!.source).toBe('worker_audit');
  });

  it('treats the last of files + 1 ids as the mandatory «Задание №…» comment even without user text', () => {
    const roles = resolveMessageRoles({ sentMessageIds: ['1', '2', '3', '4'], fileCount: 3, auditRoles: new Map() });
    expect(roles.get('4')).toEqual({ role: 'comment', source: 'send_order' });
    expect(roles.get('1')).toEqual({ role: 'file', source: 'send_order' });
  });

  it('marks every id as a file when ids equal files, and ambiguous counts as unknown', () => {
    expect(resolveMessageRoles({ sentMessageIds: ['1', '2'], fileCount: 2, auditRoles: new Map() }).get('2')!.role).toBe('file');
    const ambiguous = resolveMessageRoles({ sentMessageIds: ['1', '2', '3', '4', '5'], fileCount: 2, auditRoles: new Map() });
    expect([...ambiguous.values()].every((role) => role.role === 'unknown')).toBe(true);
  });

  it('opens a packet signal only from a file message (empty text + no audit + 👍 on the job number → journal only)', () => {
    const roles = resolveMessageRoles({ sentMessageIds: ['1', '2'], fileCount: 1, auditRoles: new Map() });
    expect(roleOpensPacketSignal(roles.get('2')!.role)).toBe(false);
    expect(roleOpensPacketSignal('unknown')).toBe(false);
    expect(roleOpensPacketSignal('file')).toBe(true);
  });
});

describe('diffEpisodes (F6, F14)', () => {
  const ivan = { peerType: 'user' as const, peerId: '1', displayName: 'Иван', username: null, reactedAt: null };
  const petr = { peerType: 'user' as const, peerId: '2', displayName: 'Пётр', username: null, reactedAt: null };

  it('closes every open episode when 👍 is gone', () => {
    expect(diffEpisodes({ thumbsCount: 0, authors: null, open: [{ signalId: 5, peerType: 'user', peerId: '1' }] }))
      .toEqual({ open: [], close: [5] });
  });

  it('A removed, B added with an unchanged count: a complete list closes A and opens B', () => {
    const diff = diffEpisodes({ thumbsCount: 1, authors: { state: 'complete', reactors: [petr] },
      open: [{ signalId: 5, peerType: 'user', peerId: '1' }] });
    expect(diff.close).toEqual([5]);
    expect(diff.open).toEqual([petr]);
  });

  it('a partial list never closes named authors', () => {
    const diff = diffEpisodes({ thumbsCount: 2, authors: { state: 'partial', reactors: [petr] },
      open: [{ signalId: 5, peerType: 'user', peerId: '1' }] });
    expect(diff.close).toEqual([]);
    expect(diff.open).toEqual([petr]);
  });

  it('opens one anonymous episode when authors are unavailable, and supersedes it once a name is known', () => {
    const anonymous = diffEpisodes({ thumbsCount: 1, authors: { state: 'unavailable', reactors: [] }, open: [] });
    expect(anonymous.open).toEqual([{ peerType: 'anonymous', peerId: '0', displayName: null, username: null, reactedAt: null }]);
    const named = diffEpisodes({ thumbsCount: 1, authors: { state: 'partial', reactors: [ivan] },
      open: [{ signalId: 9, peerType: 'anonymous', peerId: '0' }] });
    expect(named.close).toEqual([9]);
    expect(named.open).toEqual([ivan]);
  });

  it('types a channel reactor separately from a user with the same id', () => {
    const channel = { ...ivan, peerType: 'channel' as const };
    const diff = diffEpisodes({ thumbsCount: 2, authors: { state: 'complete', reactors: [ivan, channel] },
      open: [{ signalId: 1, peerType: 'user', peerId: '1' }] });
    expect(diff.close).toEqual([]);
    expect(diff.open).toEqual([channel]);
  });
});

describe('origin, freshness and the initial state (F7, F12)', () => {
  const activatedAt = at('2026-11-05T10:00:00Z');
  it('a 👍 already present at the first poll of an old send is baseline and held', () => {
    const origin = signalOrigin({ sendFinishedAt: at('2026-11-01T10:00:00Z'), activatedAt, firstPoll: true });
    expect(origin).toBe('baseline');
    expect(initialApplyState({ origin, applyToPacket: true })).toBe('held_baseline');
  });

  it('a live signal is pending only with the switch on', () => {
    expect(initialApplyState({ origin: 'live', applyToPacket: true })).toBe('pending');
    expect(initialApplyState({ origin: 'live', applyToPacket: false })).toBe('held_disabled');
  });

  it('is fresh with a recent previous zero poll or a recent reaction time; late after downtime', () => {
    const base = { observedAt: at('2026-11-05T12:00:00Z'), sendFinishedAt: at('2026-11-05T11:00:00Z'), activatedAt,
      reactedAt: null, previousSuccessfulPollAt: at('2026-11-05T11:58:00Z'), previousThumbsCount: 0 };
    expect(signalFreshness(base)).toBe('fresh');
    expect(signalFreshness({ ...base, previousSuccessfulPollAt: at('2026-11-05T11:00:00Z') })).toBe('late');
    expect(signalFreshness({ ...base, previousSuccessfulPollAt: null, reactedAt: at('2026-11-05T09:00:00Z') })).toBe('fresh');
    expect(signalFreshness({ ...base, sendFinishedAt: at('2026-11-04T11:00:00Z') })).toBe('late');
  });
});

describe('decideApply (F11, F12)', () => {
  const now = at('2026-11-05T12:00:00Z');
  const base: ApplyDecisionInput = {
    mode: 'auto', applyState: 'pending', origin: 'live', engineQueued: false, signalOpen: true, anyFileMessageMissing: false,
    lastPositiveObservedAt: at('2026-11-05T11:55:00Z'), now, packetCompleted: false, returnBarrier: false,
    returnHistory: false, applyToPacket: true,
  };

  it('applies a fresh pending live signal', () => {
    expect(decideApply(base)).toEqual({ kind: 'apply' });
  });

  it('a stale observation is answered, not persisted, and recovers after a fresh poll', () => {
    expect(decideApply({ ...base, lastPositiveObservedAt: at('2026-11-05T11:40:00Z') }))
      .toEqual({ kind: 'blocked', reason: 'stale_observation' });
    expect(decideApply({ ...base, lastPositiveObservedAt: at('2026-11-05T11:59:00Z') })).toEqual({ kind: 'apply' });
  });

  it('active MDF engine holds the signal (the engine completes packets), shadow/legacy apply', () => {
    expect(decideApply({ ...base, engineQueued: true })).toEqual({ kind: 'hold', state: 'held_engine', reason: 'engine_mode' });
  });

  it('auto never applies baseline/disabled/history; manual does, but never through an active return barrier', () => {
    expect(decideApply({ ...base, applyState: 'held_baseline' }).kind).toBe('blocked');
    expect(decideApply({ ...base, mode: 'manual', applyState: 'held_baseline' })).toEqual({ kind: 'apply' });
    expect(decideApply({ ...base, mode: 'manual', applyState: 'held_disabled', applyToPacket: false })).toEqual({ kind: 'apply' });
    expect(decideApply({ ...base, returnHistory: true })).toEqual({ kind: 'hold', state: 'held_history', reason: 'not_eligible' });
    expect(decideApply({ ...base, mode: 'manual', applyState: 'held_history', returnHistory: true })).toEqual({ kind: 'apply' });
    expect(decideApply({ ...base, mode: 'manual', returnBarrier: true }))
      .toEqual({ kind: 'hold', state: 'held_return_barrier', reason: 'return_barrier' });
    expect(decideApply({ ...base, mode: 'manual', applyState: 'held_return_barrier' }))
      .toEqual({ kind: 'blocked', reason: 'return_barrier' });
  });

  it('the switch turned off after opening holds an automatic apply', () => {
    expect(decideApply({ ...base, applyToPacket: false })).toEqual({ kind: 'hold', state: 'held_disabled', reason: 'not_eligible' });
  });

  it('closed or deleted signals are never applied; completed packets are held as already completed', () => {
    expect(decideApply({ ...base, signalOpen: false })).toEqual({ kind: 'blocked', reason: 'closed' });
    expect(decideApply({ ...base, anyFileMessageMissing: true })).toEqual({ kind: 'blocked', reason: 'closed' });
    expect(decideApply({ ...base, packetCompleted: true }))
      .toEqual({ kind: 'hold', state: 'already_completed', reason: 'already_completed' });
    expect(decideApply({ ...base, applyState: 'applied' })).toEqual({ kind: 'blocked', reason: 'already_applied' });
  });

  it('auto never applies a baseline signal even after a retry state', () => {
    expect(decideApply({ ...base, origin: 'baseline', applyState: 'retry_wait' })).toEqual({ kind: 'blocked', reason: 'not_eligible' });
    expect(decideApply({ ...base, mode: 'manual', origin: 'baseline', applyState: 'held_baseline' })).toEqual({ kind: 'apply' });
  });

  it('manual may retry failed_final; auto picks only pending/retry_wait', () => {
    expect(decideApply({ ...base, mode: 'manual', applyState: 'failed_final' })).toEqual({ kind: 'apply' });
    expect(decideApply({ ...base, applyState: 'failed_final' }).kind).toBe('blocked');
    expect(decideApply({ ...base, applyState: 'retry_wait' })).toEqual({ kind: 'apply' });
  });
});

describe('configurable «Распилено» reactions', () => {
  it('accepts one ordinary emoji and rejects words, pairs, bare joiners and spaces', () => {
    for (const ok of ['👍', '🔥', '❤', '❤️', '❤️‍🔥', '🤷‍♂️', '👍🏽', '🇰🇿', '✍']) expect(isValidSawnReaction(ok)).toBe(true);
    for (const bad of ['', 'готово', 'ok', '👍🔥', '\u200d', ' 👍', '👍 ', '1', '\n']) expect(isValidSawnReaction(bad)).toBe(false);
  });

  it('canonical form drops variation selectors so «❤️» from a picker matches Telegram «❤»', () => {
    expect(canonicalReaction('❤️')).toBe('❤');
    expect(canonicalReaction('❤️‍🔥')).toBe('❤‍🔥');
    expect(normalizeSawnReactions(['❤️', '❤', '👍'])).toEqual(['❤', '👍']);
    expect(() => normalizeSawnReactions([])).toThrow();
    expect(() => normalizeSawnReactions(['готово'])).toThrow();
    expect(() => normalizeSawnReactions(['😀', '😁', '😂', '🤣', '😃', '😄', '😅', '😆', '😉'])).toThrow();
  });

  it('a reordered set is the same set', () => {
    expect(sameReactionSet(['👍', '🔥'], ['🔥', '👍'])).toBe(true);
    expect(sameReactionSet(['👍'], ['👍', '🔥'])).toBe(false);
    expect(sameReactionSet(['❤️'], ['❤'])).toBe(true);
  });

  it('a missing or malformed setting is the default {👍} at revision 0', () => {
    expect(parseSawnReactionsSetting(undefined)).toEqual({ reactions: ['👍'], revision: 0, changedAt: null });
    expect(parseSawnReactionsSetting({ value: ['слово'], revision: 'x' })).toEqual({ reactions: ['👍'], revision: 0, changedAt: null });
    expect(parseSawnReactionsSetting({ value: ['🔥'], revision: 3, changedAt: '2026-12-16T10:00:00.000000Z' }))
      .toEqual({ reactions: ['🔥'], revision: 3, changedAt: new Date('2026-12-16T10:00:00Z') });
  });

  it('a reaction seen first under a new set on a message sent before the change is baseline', () => {
    const base = { activatedAt: at('2026-11-01T00:00:00Z'), firstPoll: false };
    const changedAt = at('2026-12-16T10:00:00Z');
    expect(signalOrigin({ ...base, sendFinishedAt: at('2026-12-15T10:00:00Z'), firstUnderRevision: true,
      reactionsChangedAt: changedAt })).toBe('baseline');
    // «First under» is stamped only for messages that existed (or whose send started) before the change.
    expect(signalOrigin({ ...base, sendFinishedAt: at('2026-12-16T11:00:00Z'), firstUnderRevision: true,
      reactionsChangedAt: changedAt })).toBe('baseline');
    expect(signalOrigin({ ...base, sendFinishedAt: at('2026-12-15T10:00:00Z'), firstUnderRevision: false,
      reactionsChangedAt: changedAt })).toBe('live');
  });
});

describe('which reaction was put (plan 2026-12-23)', () => {
  const set = ['👍', '💯'];
  const person = (peerId: string, reactions?: string[]) => ({ peerType: 'user' as const, peerId, displayName: null,
    username: null, reactedAt: null, ...(reactions ? { reactions } : {}) });
  const open = (reactions: string[] | null, peerId = '1') => [{ signalId: 5, peerType: 'user' as const, peerId, reactions }];
  const changes = (input: Partial<Parameters<typeof episodeReactionChanges>[0]>) =>
    episodeReactionChanges({ authors: null, messageReactions: null, open: [], closed: [], set, ...input });

  it('keeps only reactions of the set, canonical, once, in the order of the set; nothing left is unknown', () => {
    expect(knownReactions(['💯', '👍', '💯', '🔥'], set)).toEqual(['👍', '💯']);
    expect(knownReactions(['❤️'], ['❤'])).toEqual(['❤']);
    for (const unknown of [undefined, [], ['🔥']]) expect(knownReactions(unknown, set)).toBeNull();
  });

  it('a complete list replaces the value and fills an unknown one; the same value is not a change', () => {
    const authors = { state: 'complete' as const, reactors: [person('1', ['💯'])] };
    expect(changes({ authors, open: open(['👍']) })).toEqual([{ signalId: 5, before: ['👍'], after: ['💯'] }]);
    expect(changes({ authors, open: open(null) })).toEqual([{ signalId: 5, before: null, after: ['💯'] }]);
    expect(changes({ authors, open: open(['💯']) })).toEqual([]);
  });

  it('the same two reactions under a reordered set are not a change', () => {
    expect(changes({ authors: { state: 'complete', reactors: [person('1', ['👍', '💯'])] }, set: ['💯', '👍'],
      open: open(['👍', '💯']) })).toEqual([]);
  });

  it('a cut-off list never narrows a known value, and two of them are not merged', () => {
    const partial = (reaction: string) => ({ state: 'partial' as const, reactors: [person('1', [reaction])] });
    const messageReactions = ['👍', '💯'];
    expect(changes({ authors: partial('💯'), messageReactions, open: open(['👍', '💯']) })).toEqual([]);
    expect(changes({ authors: partial('👍'), messageReactions, open: open(null) })[0].after).toEqual(['👍']);
    expect(changes({ authors: partial('💯'), messageReactions, open: open(['👍']) })).toEqual([]);
    expect(changes({ authors: { state: 'complete', reactors: [person('1', ['💯', '👍'])] }, messageReactions,
      open: open(['👍']) })[0].after).toEqual(['👍', '💯']);
  });

  it('a cut-off list is enough when a single reaction of the set stands on the message', () => {
    expect(changes({ authors: { state: 'partial', reactors: [person('1', ['💯'])] }, messageReactions: ['💯'],
      open: open(['👍']) })).toEqual([{ signalId: 5, before: ['👍'], after: ['💯'] }]);
  });

  it('unknown never replaces known: no fields, no authors, an unavailable list, a person not listed', () => {
    for (const authors of [null, { state: 'complete' as const, reactors: [person('1')] },
      { state: 'unavailable' as const, reactors: [person('1', ['💯'])] },
      { state: 'complete' as const, reactors: [person('2', ['💯'])] }]) {
      expect(changes({ authors, messageReactions: ['💯'], open: open(['👍']) })).toEqual([]);
    }
  });

  it('an anonymous episode follows the message; an episode closed by this report is left alone', () => {
    const anonymous = [{ signalId: 9, peerType: 'anonymous' as const, peerId: '0', reactions: ['👍'] }];
    expect(changes({ messageReactions: ['👍', '💯'], open: anonymous })[0].after).toEqual(['👍', '💯']);
    expect(changes({ messageReactions: null, open: anonymous })).toEqual([]);
    expect(changes({ messageReactions: ['💯'], open: anonymous, closed: [9] })).toEqual([]);
  });

  it('the report is accepted with, without and with empty reactions in one batch; unknown fields stay rejected', () => {
    const message = (messageId: number, extra: object = {}, reactor: object = {}) => ({ messageId, present: true, thumbsCount: 1,
      canSeeList: true, readError: null, authors: { state: 'complete', reactors: [{ ...person('1'), ...reactor }] }, ...extra });
    const report = (...messages: object[]) => ({ claimId: '00000000-0000-4000-8000-000000000325', claimToken: 'x'.repeat(32),
      observedAt: '2026-12-24T10:00:00Z', messages });
    const parsed = parseSawnSignalReport(report(message(1), message(2, { reactions: ['💯'] }, { reactions: ['💯'] }),
      message(3, { reactions: [] }, { reactions: [] })));
    expect(parsed.messages.map((entry) => entry.reactions)).toEqual([undefined, ['💯'], []]);
    expect(parsed.messages.map((entry) => entry.authors?.reactors[0].reactions)).toEqual([undefined, ['💯'], []]);
    expect(() => parseSawnSignalReport(report(message(1, { reaction: '💯' })))).toThrow();
  });

  it('accepts the very report the worker builds (shared fixture, compared with real output in the worker tests)', () => {
    const report = JSON.parse(readFileSync(new URL(
      '../../../../cnc-telegram-worker/tests/fixtures/sawn_signal_report.json', import.meta.url), 'utf8'));
    const [message] = parseSawnSignalReport(report).messages;
    expect(message.reactions).toEqual(['👍', '💯']);
    expect(message.authors?.reactors.map((reactor) => reactor.reactions)).toEqual([['👍', '💯'], ['👍']]);
  });
});
