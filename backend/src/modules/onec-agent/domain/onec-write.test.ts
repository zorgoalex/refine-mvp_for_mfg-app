import { describe, expect, it } from 'vitest';
import { counterpartyDocument, counterpartyPayload, decideCounterpartyAttempt, decideNomenclatureAttempt, filmPayload, phoneForOnec } from './onec-write';

const REF = '0a1b2c3d-4e5f-4061-8a7b-9c0d1e2f3a4b';
const CONTRACT = '1a1b2c3d-4e5f-4061-8a7b-9c0d1e2f3a4b';
const success = (document: Record<string, unknown>) => JSON.stringify({ commandId: REF, status: 'succeeded', resultVersion: 1, document });
const businessError = (code: string, details: Record<string, unknown> = {}) =>
  JSON.stringify({ commandId: REF, status: 'business_error', resultVersion: 1, error: { code, message: 'm', retryable: false, details } });

describe('counterparty.ensure payload', () => {
  it('phones: +7 form of every usual KZ writing, the extension dropped', () => {
    expect(phoneForOnec('8 (701) 555-44-33')).toBe('+77015554433');
    expect(phoneForOnec('+7 701 555 44 33 доб. 12')).toBe('+77015554433');
    expect(phoneForOnec('7015554433')).toBe('+77015554433');
    expect(phoneForOnec('555-44-33')).toBeNull();
    // the extension is dropped before the digits are read; a foreign number or unknown trailing digits are never guessed
    expect(phoneForOnec('701 555 44 33 доб. 12')).toBe('+77015554433');
    expect(phoneForOnec('(701) 555-44-33-12')).toBeNull();
    expect(phoneForOnec('+86 138 0013 8000')).toBeNull();
  });

  it('kind from person_type, the primary phone first, every phone as written, no IIN', () => {
    const { payload, issues } = counterpartyPayload({ clientId: 42, name: '  ИП  Иванов  ', personType: 'legal' }, [
      { number: '8 702 111 22 33', isPrimary: false, type: 'mobile' },
      { number: '+7 701 555 44 33', isPrimary: true, type: null },
      { number: '8 702 111 22 33', isPrimary: false, type: 'mobile' },
    ]);
    expect(issues).toEqual([]);
    expect(payload).toEqual({ erpKey: 'client:42', name: 'ИП Иванов', kind: 'legal', phone: '+77015554433', phones: ['8 702 111 22 33', '+7 701 555 44 33'] });
    expect(payload).not.toHaveProperty('iin');
  });

  it('without a primary phone — the first mobile; without phones — none at all', () => {
    expect(counterpartyPayload({ clientId: 1, name: 'А', personType: 'individual' }, [
      { number: '8 727 222 33 44', isPrimary: false, type: 'work' }, { number: '8 705 000 11 22', isPrimary: false, type: 'mobile' },
    ]).payload.phone).toBe('+77050001122');
    const bare = counterpartyPayload({ clientId: 1, name: 'А', personType: 'individual' }, []).payload;
    expect(bare).not.toHaveProperty('phone');
    expect(bare).not.toHaveProperty('phones');
  });

  it('issues: empty or long name, unknown kind, too many phones', () => {
    const codes = (name: string, personType: string | null, phones = 0) => counterpartyPayload({ clientId: 1, name, personType },
      Array.from({ length: phones }, (_, i) => ({ number: `8701000${String(i).padStart(4, '0')}`, isPrimary: false, type: null }))).issues.map((issue) => issue.code);
    expect(codes('   ', 'individual')).toEqual(['NAME_EMPTY']);
    expect(codes('я'.repeat(101), 'individual')).toEqual(['NAME_TOO_LONG']);
    expect(codes('А', null)).toEqual(['KIND_UNKNOWN']);
    expect(codes('А', 'individual', 21)).toEqual(['TOO_MANY_PHONES']);
  });
});

describe('result of counterparty.ensure', () => {
  it('a document of the schema with our key is a success; anything else needs a person', () => {
    expect(counterpartyDocument({ type: 'counterparty', erpKey: 'client:42', ref: REF.toUpperCase(), code: '00-1', contractRef: CONTRACT }, 'client:42'))
      .toEqual({ ref: REF, code: '00-1', contractRef: CONTRACT });
    expect(counterpartyDocument({ type: 'counterparty', erpKey: 'client:43', ref: REF, code: '1', contractRef: CONTRACT }, 'client:42')).toBeNull();
    // the empty ref of 1C is no object
    expect(counterpartyDocument({ type: 'counterparty', erpKey: 'client:42', ref: '00000000-0000-0000-0000-000000000000', code: '1', contractRef: CONTRACT }, 'client:42')).toBeNull();
    expect(decideCounterpartyAttempt('succeeded', success({ type: 'counterparty', erpKey: 'client:42', ref: REF, code: '1', contractRef: CONTRACT }), 'client:42', 'h'))
      .toEqual({ kind: 'succeeded', ref: REF, code: '1', via: 'created' });
    expect(decideCounterpartyAttempt('succeeded', success({ type: 'counterparty', erpKey: 'client:42' }), 'client:42', 'h'))
      .toEqual({ kind: 'needs_reconciliation', code: 'RESULT_DOCUMENT_INVALID', ref: null });
  });

  it('DUPLICATE_ERP_KEY: accepted only with the approved hash', () => {
    expect(decideCounterpartyAttempt('business_error', businessError('DUPLICATE_ERP_KEY', { ref: REF, payloadHash: 'h' }), 'client:42', 'h'))
      .toEqual({ kind: 'succeeded', ref: REF, code: null, via: 'duplicate_key' });
    expect(decideCounterpartyAttempt('business_error', businessError('DUPLICATE_ERP_KEY', { ref: REF, payloadHash: 'other' }), 'client:42', 'h'))
      .toEqual({ kind: 'needs_reconciliation', code: 'DUPLICATE_ERP_KEY', ref: REF });
    expect(decideCounterpartyAttempt('business_error', businessError('DUPLICATE_ERP_KEY', { ref: REF }), 'client:42', 'h').kind).toBe('needs_reconciliation');
  });

  it('COUNTERPARTY_EXISTS is final with the candidates; outcomeUnknown is unknown; other refusals are final', () => {
    expect(decideCounterpartyAttempt('business_error', businessError('COUNTERPARTY_EXISTS', { refs: [{ ref: REF, matchedBy: 'phone' }, { ref: 'bad' }] }), 'client:42', 'h'))
      .toEqual({ kind: 'failed_final', code: 'COUNTERPARTY_EXISTS', candidates: [{ ref: REF, matchedBy: 'phone' }] });
    expect(decideCounterpartyAttempt('business_error', businessError('X', { outcomeUnknown: true }), 'client:42', 'h').kind).toBe('outcome_unknown');
    expect(decideCounterpartyAttempt('business_error', businessError('DEFAULTS_INCOMPLETE'), 'client:42', 'h'))
      .toEqual({ kind: 'failed_final', code: 'DEFAULTS_INCOMPLETE', candidates: [] });
  });

  it('ends without an answer of 1C wait for a retry; a dead letter that says outcomeUnknown is unknown', () => {
    for (const status of ['expired', 'cancelled', 'expired_undelivered'] as const) {
      expect(decideCounterpartyAttempt(status, null, 'client:42', 'h').kind).toBe('retryable');
    }
    // the six codes of the agent that mean «1C was not called» (to-erp/0244); the same reading for both commands
    const commands = [
      (status: 'dead_letter' | 'business_error', body: string) => decideCounterpartyAttempt(status, body, 'client:42', 'h'),
      (status: 'dead_letter' | 'business_error', body: string) => decideNomenclatureAttempt(status, body, 'film:7', 'h'),
    ];
    for (const decide of commands) {
      for (const code of ['INVALID_COMMAND_ID', 'UNSUPPORTED_COMMAND_TYPE', 'UNSUPPORTED_PAYLOAD_VERSION', 'INVALID_PAYLOAD', 'PAYLOAD_TOO_LARGE', 'PAYLOAD_HASH_MISMATCH']) {
        expect(decide('dead_letter', JSON.stringify({ status: 'dead_letter', error: { code } }))).toEqual({ kind: 'retryable', code });
        // even such a code is not trusted when the agent says the outcome is unknown
        expect(decide('dead_letter', JSON.stringify({ status: 'dead_letter', error: { code, details: { outcomeUnknown: true } } })).kind).toBe('outcome_unknown');
        // the same code from 1C itself comes as a business error: a final refusal, never «not called»
        expect(decide('business_error', JSON.stringify({ status: 'business_error', error: { code } }))).toEqual({ kind: 'failed_final', code, candidates: [] });
      }
      // the other dead letters of the agent, and the names that never existed in it, need a person
      for (const code of ['UNKNOWN_RESULT_LIMIT', 'COMMAND_PAYLOAD_CONFLICT', 'ADMINISTRATIVE_EXECUTION_UNKNOWN', 'COMMAND_EXPIRED',
        'PAYLOAD_VERSION_UNSUPPORTED', 'COMMAND_TYPE_UNSUPPORTED', 'SCHEMA_VALIDATION_FAILED']) {
        expect(decide('dead_letter', JSON.stringify({ status: 'dead_letter', error: { code } }))).toEqual({ kind: 'outcome_unknown', code });
      }
    }
    // an unnamed or unknown dead letter is not proof of «no effect»
    expect(decideCounterpartyAttempt('dead_letter', JSON.stringify({ status: 'dead_letter' }), 'client:42', 'h').kind).toBe('outcome_unknown');
    expect(decideCounterpartyAttempt('dead_letter', JSON.stringify({ status: 'dead_letter', error: { code: 'SOMETHING_ELSE' } }), 'client:42', 'h').kind).toBe('outcome_unknown');
    expect(decideCounterpartyAttempt('dead_letter', JSON.stringify({ status: 'dead_letter', error: { code: 'ADMINISTRATIVE_EXECUTION_UNKNOWN', details: { outcomeUnknown: true } } }), 'client:42', 'h').kind)
      .toBe('outcome_unknown');
  });
});

describe('nomenclature.create (film)', () => {
  const document = { type: 'nomenclature', erpKey: 'film:7', ref: REF, code: 'НФ-1', unit: 'пог. м' };

  it('payload: the name as people see it, extra spaces collapsed; empty and long names are issues', () => {
    expect(filmPayload({ filmId: 7, name: ' Лен  светлый ' })).toEqual({ payload: { erpKey: 'film:7', kind: 'film', name: 'Лен светлый' }, issues: [] });
    expect(filmPayload({ filmId: 7, name: '  ' }).issues.map((issue) => issue.code)).toEqual(['NAME_EMPTY']);
    expect(filmPayload({ filmId: 7, name: 'я'.repeat(101) }).issues.map((issue) => issue.code)).toEqual(['NAME_TOO_LONG']);
  });

  it('result: own document, NAME_EXISTS with its nomenclature, the shared rules for keys and unknown outcomes', () => {
    expect(decideNomenclatureAttempt('succeeded', success(document), 'film:7', 'h')).toEqual({ kind: 'succeeded', ref: REF, code: 'НФ-1', via: 'created' });
    for (const wrong of [{ ...document, unit: 'шт' }, { ...document, erpKey: 'film:8' }, { ...document, type: 'counterparty' }]) {
      expect(decideNomenclatureAttempt('succeeded', success(wrong), 'film:7', 'h').kind).toBe('needs_reconciliation');
    }
    expect(decideNomenclatureAttempt('business_error', businessError('NAME_EXISTS', { ref: REF }), 'film:7', 'h'))
      .toEqual({ kind: 'failed_final', code: 'NAME_EXISTS', candidates: [{ ref: REF, matchedBy: 'name' }] });
    expect(decideNomenclatureAttempt('business_error', businessError('DUPLICATE_ERP_KEY', { ref: REF, payloadHash: 'h' }), 'film:7', 'h').kind).toBe('succeeded');
    expect(decideNomenclatureAttempt('business_error', businessError('DUPLICATE_ERP_KEY', { ref: REF, payloadHash: 'x' }), 'film:7', 'h').kind).toBe('needs_reconciliation');
    expect(decideNomenclatureAttempt('dead_letter', null, 'film:7', 'h').kind).toBe('outcome_unknown');
  });
});
