import { describe, expect, it } from 'vitest';
import { readOnecWriteState } from './onecWriteApi';

const intent = {
  intentId: 'i', commandType: 'counterparty.ensure', state: 'succeeded' as const, resultCode: null, candidates: [], approvedAt: '', updatedAt: '', attemptNo: 1,
  attemptStatus: 'finished' as const, attemptResult: null, attemptCode: null, canRetry: false, canResolve: false, canCancel: false, evidenceSeq: 1,
};
const preview = { payload: { erpKey: 'client:4', name: 'Тест', kind: 'legal' as const }, payloadHash: 'h', issues: [], stale: null, candidates: [], duplicateFound: false, ready: true };
const entity = { entityType: 'client' as const, entityId: 4, entityName: 'Тест', linked: false };

describe('ERP → 1C writes: the answer of the backend', () => {
  it('the previous backend: no similar objects, the code under its old name', () => {
    const state = readOnecWriteState({ ...entity, intent: { ...intent, counterpartyCode: '00-77' }, preview });
    expect(state.preview).toMatchObject({ similar: [], similarHash: null });
    expect(state.intent?.objectCode).toBe('00-77');
  });

  it('the current backend is read as it is', () => {
    const similar = [{ refKey1c: 'r', name: 'Лен', code: null }];
    const state = readOnecWriteState({ ...entity, intent: { ...intent, objectCode: 'НФ-1' }, preview: { ...preview, similar, similarHash: 'x' } });
    expect(state.preview).toMatchObject({ similar, similarHash: 'x' });
    expect(state.intent?.objectCode).toBe('НФ-1');
    expect(readOnecWriteState({ ...entity, intent: null, preview: null })).toMatchObject({ intent: null, preview: null });
  });
});
