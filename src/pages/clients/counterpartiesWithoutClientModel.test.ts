import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/apiError';
import type { CreationCandidate } from '../../api/partyContactsApi';
import {
  canCreateFromCounterparty, canCreateInBulk, creationLoadProblem, creationOutcome, creationReasons, draftName, isClientName, linkOutcome, requestRefusal, rowWarnings, runCreation,
} from './counterpartiesWithoutClientModel';

const row = (extra: Partial<CreationCandidate> = {}): CreationCandidate => ({
  refKey1c: 'a', name: 'Тест Заказчик', code: null, bin: null, phones: [], personType: 'individual', sawOrders: 1, lastOrderDate: null, group: 'new',
  twinInOnec: false, keyInTwoBases: false, ordersLoading: false, madeByErp: false, sentByErp: false, numberInName: false, heldByOnecWrite: false, autoEligible: true, clients: [], hiddenMatch: false, decisionVersion: 'v', ...extra,
});

describe('контрагенты 1С без клиента', () => {
  it('окно — только при всех правах', () => {
    expect(canCreateFromCounterparty(() => true)).toBe(true);
    for (const missing of ['clients.create', 'clients.onec_data.view', 'bazis_saw_orders.view']) expect(canCreateFromCounterparty((permission) => permission !== missing)).toBe(false);
  });

  it('причины словами; похожее имя рядом с равным не повторяется', () => {
    expect(creationReasons(['similar', 'phone', 'name'])).toBe('совпадает имя, совпадает телефон');
    expect(creationReasons(['similar'])).toBe('похожее имя');
    expect(creationReasons(['erp_sent'])).not.toContain('создан из ERP');
    expect(creationReasons(['erp_sent', 'erp_key'])).toBe('контрагент создан из ERP');
    expect(rowWarnings(row({ sentByErp: true })).join()).not.toContain('был создан');
  });

  it('массово — только без совпадений, с именем и без запрета', () => {
    expect(canCreateInBulk(row(), true)).toBe(true);
    expect(canCreateInBulk(row(), false)).toBe(false); // неполные данные 1С: «без совпадений» ещё не значит, что клиента нет
    for (const extra of [{ group: 'similar' }, { name: null }, { name: 'щ'.repeat(251) }, { name: 'Айдын\tАдилов' }, { ordersLoading: true }, { numberInName: true }, { heldByOnecWrite: true }, { hiddenMatch: true }, { keyInTwoBases: true }] as Partial<CreationCandidate>[]) expect(canCreateInBulk(row(extra), true)).toBe(false);
    expect(rowWarnings(row({ hiddenMatch: true, twinInOnec: true }))).toHaveLength(2);
    expect(draftName(' Айдын\t\nАдилов ')).toBe('Айдын Адилов');
    expect(isClientName(draftName('Айдын\tАдилов'))).toBe(true);
  });

  it('после потерянного ответа ничего не отправляется дальше и не повторяется', async () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map((refKey1c) => ({ refKey1c }));
    const send = vi.fn()
      .mockResolvedValueOnce({ results: [{ refKey1c: 'a', status: 'created', clientId: 1, clientName: 'А' }, { refKey1c: 'b', status: 'name_taken', clientId: null, clientName: null }] })
      .mockRejectedValueOnce(new Error('network'));
    const run = await runCreation(items, send, 2, () => undefined);
    expect(send).toHaveBeenCalledTimes(2);
    expect(run).toMatchObject({ unanswered: ['c', 'd'], notSent: ['e'] });
    const outcome = creationOutcome(run, new Map([['b', 'Бета']]));
    expect(outcome.type).toBe('warning');
    expect(outcome.headline).toContain('Создано клиентов: 1');
    expect(outcome.lines[0]).toContain('Бета — клиент с таким именем уже есть');
    expect(outcome.lines).toHaveLength(4);
    expect(outcome.lines[1]).toContain('сервер мог ещё не закончить');
    expect(outcome.lines.join()).not.toContain('клиент не создан');
  });

  it('отказ сервера до записи — не «ответ не получен»', async () => {
    const failure = (status: number) => Object.assign(Object.create(ApiError.prototype) as ApiError, { status });
    const items = ['a', 'b', 'c'].map((refKey1c) => ({ refKey1c }));
    const run = await runCreation(items, vi.fn().mockRejectedValue(failure(403)), 2, () => undefined);
    expect(run).toMatchObject({ unanswered: [], notSent: ['a', 'b', 'c'] });
    expect(creationOutcome(run, new Map()).lines).toEqual(['Не создано: 3 — недостаточно прав']);
    expect(linkOutcome(null, 'А', 'Б', requestRefusal(failure(401))).headline).toBe('«А» не привязан: вход в ERP истёк — войдите заново');
    for (const status of [0, 408, 500, 502, 504]) expect(requestRefusal(failure(status))).toBeNull();
    expect(requestRefusal(new Error('network'))).toBeNull();
  });

  it('привязка и сервер без окна', () => {
    expect(linkOutcome({ refKey1c: 'a', status: 'linked', clientId: 1, clientName: 'Б' }, 'А', 'Б').type).toBe('success');
    expect(linkOutcome({ refKey1c: 'a', status: 'client_linked', clientId: null, clientName: null }, 'А', 'Б').headline).toContain('другому контрагенту');
    expect(linkOutcome(null, 'А', 'Б').headline).toContain('ответ не получен');
    expect(linkOutcome(null, 'А', 'Б').headline).not.toContain('не привязан');
    expect(creationLoadProblem(new Error('x')).unavailable).toBe(false);
  });

  it('404 — окна на сервере ещё нет', () => {
    const missing = Object.assign(Object.create(ApiError.prototype) as ApiError, { status: 404 });
    expect(creationLoadProblem(missing).unavailable).toBe(true);
  });
});
