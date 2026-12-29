import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/apiError';
import { counterpartyName, linkedNomenclatureText, onecWriteErrorMessage, onecWriteExistsText, onecWriteStateText, onecWriteWillCreate } from './onecWriteModel';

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
    expect(onecWriteStateText({ state: 'succeeded', resultCode: null, attemptStatus: 'finished', objectCode: '00-77' })).toBe('Создано в 1С, код 00-77');
    expect(onecWriteStateText({ state: 'in_flight', resultCode: null, attemptStatus: 'queued', objectCode: null })).toBe('Отправлено в 1С, ждём ответа');
    expect(onecWriteStateText({ state: 'needs_reconciliation', resultCode: 'EARLIER_ATTEMPT_UNPROVEN', attemptStatus: 'finished', objectCode: null }))
      .toBe('Нужна проверка в 1С: неизвестно, чем закончилась предыдущая попытка');
  });

  it('after «already there» of 1C no retry is promised, and its refusal is explained', () => {
    const ended = { state: 'in_flight' as const, resultCode: null, attemptStatus: 'finished' as const, objectCode: null };
    expect(onecWriteStateText(ended)).toBe('Попытка не дошла до 1С — можно повторить');
    expect(onecWriteStateText({ ...ended, existsRefused: true })).toBe('Попытка не дошла до 1С');
    for (const type of ['client', 'film'] as const) {
      expect(onecWriteErrorMessage(new ApiError({ code: 'ONEC_WRITE_EXISTS_REFUSED', message: 'm', status: 409 } as never), type)).toContain('повторить нельзя');
    }
  });

  it('a linked film names its 1C nomenclature by name and code, never by the key', () => {
    const REF_KEY = '0a1b2c3d-4e5f-4061-8a7b-9c0d1e2f3a4b';
    expect(linkedNomenclatureText({ name: 'Плёнка Альфа', code: 'НФ-001' }, REF_KEY)).toBe('Связана с номенклатурой 1С: «Плёнка Альфа», код НФ-001');
    expect(linkedNomenclatureText({ name: 'Плёнка Альфа', code: null }, REF_KEY)).toBe('Связана с номенклатурой 1С: «Плёнка Альфа»');
    expect(linkedNomenclatureText({ name: REF_KEY, code: 'НФ-001' }, REF_KEY)).toBe('Связана с номенклатурой 1С: код НФ-001');
    expect(linkedNomenclatureText({ name: '—', code: null }, REF_KEY)).toBe('Связана с номенклатурой 1С');
    expect(linkedNomenclatureText(null, REF_KEY)).toBe('Связана с номенклатурой 1С');
    // 1C answered with its key in place of the code (any case, another object's key too): it is not shown either
    expect(linkedNomenclatureText({ name: 'Плёнка Альфа', code: REF_KEY.toUpperCase() }, REF_KEY)).toBe('Связана с номенклатурой 1С: «Плёнка Альфа»');
    expect(linkedNomenclatureText({ name: 'Плёнка Альфа', code: '11111111-2222-4333-8444-555555555555' }, REF_KEY)).toBe('Связана с номенклатурой 1С: «Плёнка Альфа»');
    expect(linkedNomenclatureText({ name: REF_KEY, code: REF_KEY }, REF_KEY)).toBe('Связана с номенклатурой 1С');
    expect(linkedNomenclatureText({ name: `Плёнка (${REF_KEY})`, code: `НФ ${REF_KEY.toUpperCase()}` }, REF_KEY)).toBe('Связана с номенклатурой 1С: «Плёнка», код НФ');
    expect(linkedNomenclatureText({ name: `Film_${REF_KEY}x`, code: `A1${REF_KEY}9Z` }, REF_KEY)).toBe('Связана с номенклатурой 1С: «Filmx», код A19Z');
    // punctuation of a real code is not touched
    expect(linkedNomenclatureText({ name: 'Плёнка (мат.) -', code: 'AL-7-' }, REF_KEY)).toBe('Связана с номенклатурой 1С: «Плёнка (мат.) -», код AL-7-');
  });

  it('«свяжите» is offered only while a found object is free', () => {
    expect(onecWriteExistsText('film', [{ linkedFilmName: 'Другая' }, { linkedFilmName: null }])).toContain('свяжите плёнку с ней');
    expect(onecWriteExistsText('film', [{ linkedFilmName: 'Другая' }])).toContain('две одинаковые плёнки');
    expect(onecWriteExistsText('client', [{ linkedClientName: 'Другой' }])).toContain('два одинаковых клиента');
  });

  it('every kind has its own words for the same refusal; an unknown one is general', () => {
    const refusal = (code: string) => new ApiError({ code, message: 'm', status: 409 } as never);
    expect(onecWriteErrorMessage(refusal('ONEC_WRITE_CANDIDATES_FOUND'), 'client')).toContain('контрагент');
    expect(onecWriteErrorMessage(refusal('ONEC_WRITE_CANDIDATES_FOUND'), 'film')).toContain('номенклатура');
    expect(onecWriteErrorMessage(refusal('ONEC_WRITE_CHANGED'), 'film')).toContain('изменилось');
    expect(onecWriteErrorMessage(refusal('SOMETHING'), 'film')).toBe('Не удалось выполнить запись в 1С.');
  });

  it('what will be created names the object, never the ERP key', () => {
    const film = onecWriteWillCreate({ payload: { erpKey: 'film:7', name: 'Лен светлый', kind: 'film' } });
    expect(film).toBe('Будет создана номенклатура «Лен светлый» в группе плёнок, единица — пог. м.');
    expect(onecWriteWillCreate({ payload: { erpKey: 'client:4', name: 'Тест', kind: 'legal', phones: ['8 701'] } })).toBe('Будет создан контрагент «Тест» (юрлицо), телефоны: 8 701.');
  });
});
