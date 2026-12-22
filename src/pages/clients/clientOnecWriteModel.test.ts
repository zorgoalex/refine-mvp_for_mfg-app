import { describe, expect, it } from 'vitest';
import { counterpartyName, onecWriteStateText } from './clientOnecWriteModel';

const REF = '0a1b2c3d-4e5f-4061-8a7b-9c0d1e2f3a4b';

describe('ERP → 1C write: what people see', () => {
  it('a counterparty without a name is «—», never its 1C key (any case)', () => {
    expect(counterpartyName('ТОО Тест', REF)).toBe('ТОО Тест');
    expect(counterpartyName(REF, REF)).toBe('—');
    expect(counterpartyName(REF.toUpperCase(), REF)).toBe('—');
    expect(counterpartyName('  ', REF)).toBe('—');
    expect(counterpartyName(null, REF)).toBe('—');
  });

  it('states in words, the 1C code of a created counterparty, no ids', () => {
    expect(onecWriteStateText({ state: 'succeeded', resultCode: null, attemptStatus: 'finished', counterpartyCode: '00-77' })).toBe('Создан в 1С, код 00-77');
    expect(onecWriteStateText({ state: 'in_flight', resultCode: null, attemptStatus: 'queued', counterpartyCode: null })).toBe('Отправлено в 1С, ждём ответа');
    expect(onecWriteStateText({ state: 'needs_reconciliation', resultCode: 'EARLIER_ATTEMPT_UNPROVEN', attemptStatus: 'finished', counterpartyCode: null }))
      .toBe('Нужна проверка в 1С: неизвестно, чем закончилась предыдущая попытка');
  });
});
