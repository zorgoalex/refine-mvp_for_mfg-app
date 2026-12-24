import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import dayjs from 'dayjs';
import { describe, expect, it } from 'vitest';
import { apiRoutes } from '../../api/apiRoutes';
import { createCncSawnIdempotencyKey } from '../../api/cncSawnSignalsApi';
import { withQuery } from '../../api/ordersApi';
import type { CncSawnApplyPreviewItem, CncSawnApplyState, CncSawnSignalItem } from '../../api/types/cncSawnSignals.types';
import {
  buildSawnConfirmItems,
  buildSawnSignalsQuery,
  collectSawnCandidates,
  sawnCandidateLabel,
  sawnChunks,
  sawnEligibleIds,
  sawnIdsToPreview,
  SAWN_PREVIEW_BATCH,
  sawnReactionsText,
  sawnReactorText,
  SAWN_APPLY_STATE_LABELS,
  SAWN_BLOCKED_REASON_LABELS,
} from './sawnSignals';

const STATES: CncSawnApplyState[] = ['pending', 'held_disabled', 'held_baseline', 'held_history',
  'held_return_barrier', 'held_engine', 'retry_wait', 'failed_final', 'applied', 'already_completed', 'closed'];

function previewItem(id: number, eligible: boolean): CncSawnApplyPreviewItem {
  return {
    packetSignalId: id, packetId: `p${id}`, cuttingSequenceNo: id, cutJobDisplayNumber: String(id + 20), applyState: 'held_baseline', eligible,
    blockedReason: eligible ? null : 'closed', effect: { details: [], orders: [], events: [] }, effectDigest: `d${id}`,
  };
}

describe('sawn signals UI helpers', () => {
  it('has a Russian label for every apply state and blocked reason', () => {
    for (const state of STATES) expect(SAWN_APPLY_STATE_LABELS[state]).toMatch(/[А-Яа-яЁё]/);
    expect(Object.keys(SAWN_APPLY_STATE_LABELS).sort()).toEqual([...STATES].sort());
    for (const reason of ['stale_observation', 'closed', 'return_barrier', 'engine_mode', 'already_completed', 'already_applied', 'read_only'] as const) {
      expect(SAWN_BLOCKED_REASON_LABELS[reason]).toMatch(/[А-Яа-яЁё]/);
    }
  });

  it('builds the list query and drops empty filters', () => {
    expect(buildSawnSignalsQuery({})).toEqual({
      from: undefined, to: undefined, cutJobDisplayNumber: undefined, applyState: undefined, openOnly: undefined, page: 1, pageSize: 50,
    });
    const query = buildSawnSignalsQuery({
      period: [dayjs('2026-11-01'), dayjs('2026-11-04')], cutJobDisplayNumber: ' 391 ', applyState: 'held_disabled', openOnly: true,
    }, 2, 25);
    expect(query).toMatchObject({ cutJobDisplayNumber: '391', applyState: 'held_disabled', openOnly: true, page: 2, pageSize: 25 });
    expect(query.from).toBe(dayjs('2026-11-01').startOf('day').toISOString());
    expect(buildSawnSignalsQuery({ cutJobDisplayNumber: '  ' }).cutJobDisplayNumber).toBeUndefined();
    const url = withQuery(apiRoutes.cncTelegram.sawnSignals, buildSawnSignalsQuery({ openOnly: true, cutJobDisplayNumber: '5' }));
    expect(url).toContain('/cnc-telegram/sawn-signals?');
    expect(url).toContain('openOnly=true');
    expect(url).toContain('cutJobDisplayNumber=5');
    expect(url).not.toContain('applyState');
  });

  it('routes match the contract paths', () => {
    expect(apiRoutes.cncTelegram.sawnSignalSettings).toMatch(/\/cnc-telegram\/sawn-signals\/settings$/);
    expect(apiRoutes.cncTelegram.sawnSignalsApplyPreview).toMatch(/\/cnc-telegram\/sawn-signals\/apply-pending\/preview$/);
    expect(apiRoutes.cncTelegram.sawnSignalsApplyConfirm).toMatch(/\/cnc-telegram\/sawn-signals\/apply-pending\/confirm$/);
  });

  it('shows hidden reactors as hidden by Telegram', () => {
    expect(sawnReactorText(null)).toBe('скрыто Telegram');
    expect(sawnReactorText({ peerType: 'user', peerId: '1', displayName: 'Иван', username: 'ivan' })).toBe('Иван (@ivan)');
    expect(sawnReactorText({ peerType: 'user', peerId: '1', displayName: null, username: 'ivan' })).toBe('@ivan');
  });

  it('shows which reaction was put, and a dash when it is unknown', () => {
    expect(sawnReactionsText(['👍'])).toBe('👍');
    expect(sawnReactionsText(['👍', '💯'])).toBe('👍 💯');
    for (const unknown of [null, undefined, []]) expect(sawnReactionsText(unknown)).toBe('—');
    const tab = readFileSync(join(__dirname, 'TelegramSawnSignals.tsx'), 'utf8');
    expect(tab).toContain("title: 'Реакция'");
    expect(tab).toContain('sawnReactionsText(r.reactions)');
  });

  it('confirms only eligible and still-selected items with their digests', () => {
    const items = [previewItem(1, true), previewItem(2, false), previewItem(3, true)];
    expect(sawnEligibleIds(items)).toEqual([1, 3]);
    expect(buildSawnConfirmItems(items, [1, 2, 3])).toEqual([
      { packetSignalId: 1, effectDigest: 'd1' }, { packetSignalId: 3, effectDigest: 'd3' },
    ]);
    expect(buildSawnConfirmItems(items, [3])).toEqual([{ packetSignalId: 3, effectDigest: 'd3' }]);
    expect(buildSawnConfirmItems(items, [])).toEqual([]);
  });

  it('generates idempotency keys within the contract bounds (8..128)', () => {
    const a = createCncSawnIdempotencyKey();
    expect(a.length).toBeGreaterThanOrEqual(8);
    expect(a.length).toBeLessThanOrEqual(128);
    expect(createCncSawnIdempotencyKey()).not.toBe(a);
  });

  it('wires the tab, permission gating and settings switch (source guard)', () => {
    const audit = readFileSync(join(__dirname, 'TelegramWorkerAudit.tsx'), 'utf8');
    const tab = readFileSync(join(__dirname, 'TelegramSawnSignals.tsx'), 'utf8');
    const config = readFileSync(join(__dirname, '../configuration/components/StatusAutomationConfig.tsx'), 'utf8');
    expect(audit).toContain("key: 'sawn-signals', label: 'Сигналы «Распилено»'");
    expect(audit).not.toMatch(/can\([^)]*\)\s*\?\s*\[\s*\{\s*key: 'sawn-signals'/);
    expect(tab).toContain("can('cut.manage')");
    expect(tab).toContain('{canManage && <Button onClick={() => setApplyOpen(true)}>Применить накопленные…</Button>}');
    expect(tab).toContain('скрыто Telegram');
    expect(tab).toContain('≈ при наблюдении');
    expect(tab).toContain('поздний');
    expect(config).toContain('Переносить файл в «Распилено» по реакции из чата');
    expect(config).toContain('canView={canViewSawnSettings}');
    expect(config).toContain('onSettings={(settings) => { setSawnApplyToPacket(settings.applyToPacket);');
    expect(config).toContain("const canViewSawnSettings = canManageSawnSignals || can('audit.view');");
    expect(config).toContain("can('cut.manage')");
    expect(config).toContain('cncSawnSignalsApi.settings()');
  });
  it('lists each open accumulated packet once, in cutting order, and previews them in small batches', () => {
    const row = (signalId: number, seq: number | null, ps: { id: number; state: CncSawnApplyState; closed?: boolean } | null) => ({
      signalId, chatId: 'c', messageId: signalId, messageRole: 'file', packetId: 'p', cuttingSequenceNo: seq,
      cutJobDisplayNumber: seq === null ? null : String(seq + 20), reactor: null, reactedAt: null, firstObservedAt: '2026-12-06T00:00:00Z',
      clearedObservedAt: null, messageMissingObservedAt: null, origin: 'baseline',
      packetSignal: ps && { packetSignalId: ps.id, applyState: ps.state, freshness: 'fresh', appliedAt: null,
        closedObservedAt: ps.closed ? '2026-12-06T00:00:00Z' : null },
    }) as CncSawnSignalItem;
    const candidates = collectSawnCandidates([
      row(1, 400, { id: 10, state: 'held_baseline' }),
      row(2, 400, { id: 10, state: 'held_baseline' }),
      row(3, null, { id: 30, state: 'held_disabled' }),
      row(4, 399, { id: 20, state: 'held_baseline' }),
      row(5, 398, { id: 40, state: 'applied' }),
      row(6, 397, { id: 50, state: 'held_baseline', closed: true }),
      row(7, 396, null),
    ]);
    expect(candidates.map((c) => c.packetSignalId)).toEqual([20, 10, 30]);
    expect(candidates.map((c) => c.cutJobDisplayNumber)).toEqual(['419', '420', null]);
    // One cutting sent twice: same number and file, told apart by the time of sending.
    const [first, second] = collectSawnCandidates([
      { ...row(8, 401, { id: 60, state: 'held_disabled' }), programName: 'E2E.TXT', sentAt: '2026-12-15T12:04:07Z' },
      { ...row(9, 401, { id: 70, state: 'held_disabled' }), programName: 'E2E.TXT', sentAt: '2026-12-15T12:04:51Z' },
    ]);
    expect(first.cutJobDisplayNumber).toBe(second.cutJobDisplayNumber);
    expect(sawnCandidateLabel(first)).not.toBe(sawnCandidateLabel(second));
    expect(sawnCandidateLabel(first)).toMatch(/^Отметить раскрой 421, E2E\.TXT, отправлен .*:07$/);
    expect(sawnCandidateLabel(candidates[2])).toBe('Отметить раскрой —');
    // The file sent again: a newer comment and a cleared reaction do not give their time to the signal.
    const signal = { id: 80, state: 'held_disabled' as const };
    const at = (minute: number) => `2026-12-15T12:0${minute}:00Z`;
    const resent = [
      { ...row(13, 402, signal), messageRole: 'comment' as const, sentAt: at(4) },
      { ...row(12, 402, signal), clearedObservedAt: at(9), sentAt: at(3) },
      { ...row(11, 402, signal), sentAt: at(2) },
      { ...row(10, 402, signal), messageMissingObservedAt: at(9), sentAt: at(1) },
    ];
    expect(collectSawnCandidates(resent).map((c) => c.sentAt)).toEqual([at(2)]);
    expect(collectSawnCandidates(resent.slice(0, 2)).map((c) => c.sentAt)).toEqual([null]);
    expect(SAWN_PREVIEW_BATCH).toBeLessThanOrEqual(10);
    expect(sawnChunks([1, 2, 3, 4, 5, 6, 7], 5)).toEqual([[1, 2, 3, 4, 5], [6, 7]]);
    expect(sawnChunks([], 5)).toEqual([]);
  });

  it('previews only the selected packets, in batches, and applies only previewed ones (source guard)', () => {
    const tab = readFileSync(join(__dirname, 'TelegramSawnSignals.tsx'), 'utf8');
    expect(tab).toContain('sawnIdsToPreview(candidates, selected, previewed)');
    expect(tab).toContain('sawnChunks(ids, SAWN_PREVIEW_BATCH)');
    expect(tab).toContain('cncSawnSignalsApi.applyPreview(chunk)');
    expect(tab).toContain('Предпросмотр выбранных');
    expect(tab).toContain('buildSawnConfirmItems(previewItems, selected)');
    expect(tab).not.toContain('sawnChunks(list.map');
    expect(tab).not.toContain('раскрой ERP');
    // The number people see in the chat («Раскрой №…»), never the second numbering or an internal id.
    expect(tab).toContain("{r.cutJobDisplayNumber ?? '—'}");
    expect(tab).toContain("{row.cutJobDisplayNumber ?? '—'}");
    expect(tab).toContain('name="cutJobDisplayNumber"');
    expect(tab).toContain('aria-label={sawnCandidateLabel(row)}');
    expect(tab).toContain('formatDateTime(row.sentAt)');
    expect(tab).not.toContain('cuttingSequenceNo');
    expect(tab).not.toContain('#${d.detailId}');
    expect(tab).not.toContain('#{r.messageId}');
  });

  it('previews only selected packets that have no preview yet, in list order', () => {
    const c = (id: number) => ({ packetSignalId: id, cuttingSequenceNo: id, cutJobDisplayNumber: String(id), programName: null, sentAt: null, applyState: 'held_baseline' as const });
    expect(sawnIdsToPreview([c(1), c(2), c(3), c(4)], [4, 2, 3], new Set([3]))).toEqual([2, 4]);
    expect(sawnIdsToPreview([c(1)], [], new Set())).toEqual([]);
  });
});
