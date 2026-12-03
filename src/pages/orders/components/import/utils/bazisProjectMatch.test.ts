import { describe, expect, it } from 'vitest';
import {
  findCardByNumber,
  matchEmployeeByShortName,
  productSummary,
  resolveBazisProject,
  uniqueProjectNumbers,
} from './bazisProjectMatch';

const employees = [
  { id: 1, name: 'нд' },
  { id: 2, name: 'Сарбас Данабек' },
  { id: 4, name: 'Макашев Данияр' },
  { id: 7, name: 'Тапен Жамит' },
];

describe('PDF Bazis import: project, designer and product matching', () => {
  it('collects the project numbers and products of the rows', () => {
    const rows = [
      { basisProject: '1762', basisProduct: 'моика' },
      { basisProject: ' 1762 ', basisProduct: 'кухня' },
      { basisProject: null, basisProduct: '' },
    ];
    expect(uniqueProjectNumbers(rows)).toEqual(['1762']);
    expect(productSummary(rows)).toEqual({ products: ['моика', 'кухня'], missing: 1 });
  });

  it('matches «Тапен Ж.К» to the employee by surname and first initial, only when unique', () => {
    expect(matchEmployeeByShortName('Тапен Ж.К', employees)).toBe(7);
    expect(matchEmployeeByShortName('тапен', employees)).toBe(7);
    expect(matchEmployeeByShortName('Тапен А.Б', employees)).toBeNull();
    expect(matchEmployeeByShortName('Иванов И.И', employees)).toBeNull();
    expect(matchEmployeeByShortName('', employees)).toBeNull();
    expect(matchEmployeeByShortName('Сарбас Д.', [...employees, { id: 9, name: 'Сарбас Дана' }])).toBeNull();
  });

  it('finds the card whose name is the number', () => {
    const cards = [
      { id: 10, name: '1762 ', clientId: 5, designEngineerId: 7, designEngineer: 'Тапен Жамит' },
      { id: 11, name: '17620', clientId: 5, designEngineerId: null, designEngineer: null },
    ];
    expect(findCardByNumber(cards, '1762')?.id).toBe(10);
    expect(findCardByNumber(cards, '1763')).toBeNull();
  });

  it('links a card of the same client, warns about another client, creates a missing one', () => {
    const card = { id: 10, name: '1762', clientId: 5, designEngineerId: 7, designEngineer: 'Тапен Жамит' };
    expect(resolveBazisProject({ number: '1762', cards: [card], orderClientId: 5, linkedCardIds: [] }).action).toBe('link');
    expect(resolveBazisProject({ number: '1762', cards: [card], orderClientId: 6, linkedCardIds: [] }).action).toBe('otherClient');
    expect(resolveBazisProject({ number: '1762', cards: [card], orderClientId: 5, linkedCardIds: [10] }).action).toBe('linked');
    expect(resolveBazisProject({ number: '1762', cards: [], orderClientId: 5, linkedCardIds: [] })).toEqual({ number: '1762', action: 'create', card: null });
  });

  it('with repeated numbers prefers the card of the order client', () => {
    const other = { id: 20, name: '1546', clientId: 9, designEngineerId: null, designEngineer: null };
    const own = { id: 21, name: '1546', clientId: 5, designEngineerId: null, designEngineer: null };
    const resolution = resolveBazisProject({ number: '1546', cards: [other, own], orderClientId: 5, linkedCardIds: [] });
    expect(resolution).toMatchObject({ action: 'link', card: { id: 21 } });
  });
});

import { pendingAfterFailure, planBazisActions, projectNumberOf, runBazisActions, withPendingCreates, type BazisCardCandidate, type BazisPlanItem } from './bazisProjectMatch';

const card = (id: number, name: string, clientId: number | null): BazisCardCandidate =>
  ({ id, name, clientId, designEngineerId: 7, designEngineer: 'Тапен Жамит' });

describe('PDF Bazis import: plan and run before the details are inserted', () => {
  it('reads the project number from «1762» and the old report format «№ 1762 / моика»', () => {
    expect(projectNumberOf('1762')).toBe('1762');
    expect(projectNumberOf('№ 1762 / моика')).toBe('1762');
    expect(projectNumberOf('№1762/кухня')).toBe('1762');
    expect(projectNumberOf('К.00.01')).toBeNull();
    expect(projectNumberOf('')).toBeNull();
  });

  it('a linked card whose client differs from the order client is not «linked» any more', () => {
    const resolution = resolveBazisProject({ number: '1762', cards: [card(10, '1762', 5)], orderClientId: 6, linkedCardIds: [10] });
    expect(resolution.action).toBe('otherClient');
  });

  const base = {
    resolutions: [
      { number: '1762', action: 'create' as const, card: null },
      { number: '1779', action: 'link' as const, card: card(11, '1779', 5) },
    ],
    skipped: new Set<string>(),
    hasClient: true,
    lookupReady: true,
    canCreate: true,
    canLink: true,
    newOrder: false,
    designEngineerId: 7,
    unsavedClientChange: false,
  };

  it('plans link and create; blocks while the lookup is not ready, without a designer, after an unsaved client change', () => {
    expect(planBazisActions(base)).toEqual({
      items: [{ number: '1762', action: 'create', card: null }, { number: '1779', action: 'link', card: base.resolutions[1].card }],
      blockers: [],
    });
    expect(planBazisActions({ ...base, lookupReady: false }).blockers).toHaveLength(1);
    expect(planBazisActions({ ...base, designEngineerId: null }).blockers).toEqual(['Выберите конструктора нового Базис-проекта или снимите отметку «Создать»']);
    expect(planBazisActions({ ...base, unsavedClientChange: true }).blockers).toHaveLength(1);
    // unticked numbers and «create» without the right are left out; nothing to do — nothing blocks
    expect(planBazisActions({ ...base, skipped: new Set(['1762', '1779']), lookupReady: false }).blockers).toEqual([]);
    expect(planBazisActions({ ...base, canCreate: false, designEngineerId: null }).items.map((item) => item.action)).toEqual(['link']);
    expect(planBazisActions({ ...base, hasClient: false })).toEqual({ items: [], blockers: [] });
    // without doweling.update nothing is linked; a saved order still gets a create (the command links it itself),
    // a new order does not (its link would be saved by the order save, which requires the right)
    expect(planBazisActions({ ...base, canLink: false }).items.map((item) => item.action)).toEqual(['create']);
    expect(planBazisActions({ ...base, canLink: false, newOrder: true }).items).toEqual([]);
  });

  const fakes = (overrides: Partial<Parameters<typeof runBazisActions>[1]> = {}) => {
    const calls: string[] = [];
    const deps: Parameters<typeof runBazisActions>[1] = {
      orderClientId: 5,
      revalidate: async () => { calls.push('lookup'); return []; },
      hasPendingCreate: () => false,
      assertOwner: () => undefined,
      canLink: true,
      create: async (number) => { calls.push(`create ${number}`); return { id: 99, name: number, clientId: 5, linkId: 3 }; },
      link: (linked) => calls.push(`link ${linked.id}`),
      linked: (created) => calls.push(`linked ${created.id}`),
      ...overrides,
    };
    return { calls, deps };
  };
  const items: BazisPlanItem[] = [{ number: '1779', action: 'link', card: card(11, '1779', 5) }, { number: '1762', action: 'create', card: null }];

  it('links, then creates after a fresh lookup', async () => {
    const { calls, deps } = fakes();
    const result = await runBazisActions(items, deps);
    expect(calls).toEqual(['link 11', 'lookup', 'create 1762', 'linked 99']);
    expect(result).toEqual({ done: ['связан Базис-проект «1779»', 'создан Базис-проект «1762»'], failed: null });
  });

  it('a card that appeared meanwhile is linked instead of created; another client stops the run', async () => {
    const appeared = fakes({ revalidate: async () => [card(12, '1762', 5)] });
    await runBazisActions(items, appeared.deps);
    expect(appeared.calls).toEqual(['link 11', 'link 12']);
    const foreign = fakes({ revalidate: async () => [card(12, '1762', 8)] });
    const result = await runBazisActions(items, foreign.deps);
    expect(foreign.calls).toEqual(['link 11']);
    expect(result.failed?.number).toBe('1762');
  });

  it('a failed lookup or create stops before anything else (the details are not inserted, retry is possible)', async () => {
    const lookup = fakes({ revalidate: async () => 'error' });
    expect((await runBazisActions(items, lookup.deps)).failed?.number).toBe('1762');
    expect(lookup.calls).toEqual(['link 11']);
  });

  it('a create without an answer is replayed by the same command, even when the lookup already shows the card', async () => {
    // the plan resolved «1762» to the card the lost create made — linking it would lose the link id
    const replayItems: BazisPlanItem[] = [{ number: '1762', action: 'link', card: card(99, '1762', 5) }];
    const { calls, deps } = fakes({ hasPendingCreate: (number) => number === '1762' });
    expect(await runBazisActions(replayItems, deps)).toEqual({ done: ['создан Базис-проект «1762»'], failed: null });
    expect(calls).toEqual(['create 1762', 'linked 99']);
  });

  it('a session change stops the run before the next command and before the form is touched', async () => {
    let owner = true;
    const lost = fakes({
      revalidate: async () => { owner = false; return []; },
      assertOwner: () => { if (!owner) throw new Error('ownership lost'); },
    });
    await expect(runBazisActions(items, lost.deps)).rejects.toThrow('ownership lost');
    expect(lost.calls).toEqual(['link 11']);
    owner = true;
    const afterCreate = fakes({
      create: async (number) => { owner = false; return { id: 99, name: number, clientId: 5 }; },
      assertOwner: () => { if (!owner) throw new Error('ownership lost'); },
    });
    await expect(runBazisActions(items, afterCreate.deps)).rejects.toThrow('ownership lost');
    expect(afterCreate.calls).toEqual(['link 11', 'lookup']);
    const lostCreate = fakes({ create: async () => { throw new Error('Сеть недоступна'); } });
    expect(await runBazisActions(items, lostCreate.deps)).toEqual({
      done: ['связан Базис-проект «1779»'],
      failed: { number: '1762', message: 'Сеть недоступна' },
    });
  });

  it('a card that appeared meanwhile is not linked without the right to link — the run stops first', async () => {
    const { calls, deps } = fakes({ canLink: false, revalidate: async () => [card(12, '1762', 5)] });
    const result = await runBazisActions([{ number: '1762', action: 'create', card: null }], deps);
    expect(calls).toEqual([]);
    expect(result.failed?.number).toBe('1762');
  });

  it('creates without an answer run first even when the number was unticked or its action changed', async () => {
    const plan = planBazisActions({ ...base, skipped: new Set(['1762']), canLink: false });
    // the unticked number is not in the plan any more…
    expect(plan.items.some((item) => item.number === '1762')).toBe(false);
    const items = withPendingCreates(['1762'], plan.items);
    expect(items[0]).toEqual({ number: '1762', action: 'create', card: null });
    const { calls, deps } = fakes({ hasPendingCreate: (number) => number === '1762', canLink: false });
    expect((await runBazisActions(items, deps)).failed).toBeNull();
    expect(calls).toEqual(['create 1762', 'linked 99']);
    // a number both pending and planned is executed once
    expect(withPendingCreates(['1779'], [{ number: '1779', action: 'link', card: card(11, '1779', 5) }])).toEqual([
      { number: '1779', action: 'create', card: null },
    ]);
  });

  it('a pending create is forgotten only after a definitive answer to its only attempt', () => {
    const first = { key: 'k' };
    // rejected first attempt (e.g. a stale designer) → forgotten: the next import rebuilds it or the number can be unticked
    expect(pendingAfterFailure(first, true)).toBeNull();
    // lost answer → kept, now uncertain
    const lost = pendingAfterFailure(first, false);
    expect(lost).toEqual({ key: 'k', uncertain: true });
    // a rejected replay (e.g. the right was revoked meanwhile) proves nothing about the first attempt → still kept
    expect(pendingAfterFailure(lost!, true)).toEqual({ key: 'k', uncertain: true });
  });

  it('lost answer → rejected replay → later successful replay links with the link id of the original command', async () => {
    let pending: { key: string; uncertain?: boolean } | null = { key: 'k' };
    const attempt = async (outcome: 'lost' | 'rejected' | 'ok') => {
      const { calls, deps } = fakes({
        hasPendingCreate: () => pending !== null,
        create: async (number) => {
          calls.push(`create ${number}`);
          if (outcome === 'ok') { pending = null; return { id: 99, name: number, clientId: 5, linkId: 3 }; }
          pending = pendingAfterFailure(pending!, outcome === 'rejected');
          throw new Error(outcome);
        },
        // the lookup would show the card made by the first attempt — it must not be used
        revalidate: async () => [card(99, '1762', 5)],
        link: (linked) => calls.push(`link-without-id ${linked.id}`),
      });
      const result = await runBazisActions(withPendingCreates(pending ? ['1762'] : [], [{ number: '1762', action: 'link', card: card(99, '1762', 5) }]), deps);
      return { calls, result };
    };
    expect((await attempt('lost')).result.failed?.message).toBe('lost');
    expect((await attempt('rejected')).result.failed?.message).toBe('rejected');
    expect(pending).toEqual({ key: 'k', uncertain: true });
    const done = await attempt('ok');
    expect(done.calls).toEqual(['create 1762', 'linked 99']);
    expect(done.result.failed).toBeNull();
  });
});
