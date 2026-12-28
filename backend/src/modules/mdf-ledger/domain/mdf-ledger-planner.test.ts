import { describe, expect, it } from 'vitest';
import { planMdfReservations, type MdfPlannerBath } from './mdf-ledger-planner';
import type { MdfDetailTotals, MdfReservation } from './mdf-ledger-types';

/** `items`: detail, quantity, owner order open. `day` of December decides the age. */
const bath = (bathId: number, day: number, items: Array<[number, number, boolean?]>, fields: Partial<MdfPlannerBath> = {}): MdfPlannerBath => ({
  bathId, createdAt: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z`, complete: true, frozen: false, noRefill: false, laminated: false,
  items: items.map(([detailId, quantity, open = true]) => ({ detailId, quantity, open })), ...fields,
});
const holds = (bathId: number, detailId: number, qty: number): MdfReservation => ({ bathId, detailId, qty });
const plan = (cut: Record<number, number | MdfDetailTotals>, baths: MdfPlannerBath[], reservations: MdfReservation[] = []) => planMdfReservations({
  totals: new Map(Object.entries(cut).map(([d, v]) => [Number(d), typeof v === 'number' ? { cut: v, laminated: 0 } : v])), reservations, baths,
});

describe('planMdfReservations: free pieces', () => {
  it('the oldest bath is served first and one piece never serves two baths', () => {
    expect(plan({ 1: 5 }, [bath(2, 2, [[1, 5]]), bath(1, 1, [[1, 5]])]).reservations).toEqual([holds(1, 1, 5)]);
    const both = plan({ 1: 2 }, [bath(1, 1, [[1, 1]]), bath(2, 2, [[1, 1]])]);
    expect(both.reservations).toEqual([holds(1, 1, 1), holds(2, 1, 1)]);
    expect([both.baths.get(1)!.ready, both.baths.get(2)!.ready]).toEqual([true, true]);
  });

  it('a partial set reserves nothing and shows its progress', () => {
    const result = plan({ 1: 2, 2: 2 }, [bath(1, 1, [[1, 2], [2, 3]])]);
    expect(result.reservations).toEqual([]);
    expect(result.baths.get(1)).toEqual({ ready: false, cut: 4, required: 5 });
    expect(plan({ 1: 1 }, [bath(1, 1, [[1, 1], [2, 1]])]).baths.get(1)).toEqual({ ready: false, cut: 1, required: 2 });
  });

  it('a bath skipped for a partial set does not block a younger one', () => {
    expect(plan({ 1: 1 }, [bath(1, 1, [[1, 1], [2, 1]]), bath(2, 2, [[1, 1]])]).reservations).toEqual([holds(2, 1, 1)]);
  });

  it('laminated pieces are not free', () => {
    expect(plan({ 1: { cut: 5, laminated: 3 } }, [bath(1, 1, [[1, 3]]), bath(2, 2, [[1, 2]])]).reservations).toEqual([holds(2, 1, 2)]);
  });

  it('the order of the input does not matter; equal moments go by the number of the bath', () => {
    const baths = [bath(10, 1, [[1, 1]]), bath(9, 1, [[1, 1]]), bath(3, 2, [[1, 1]])];
    expect(plan({ 1: 1 }, baths).reservations).toEqual([holds(9, 1, 1)]);
    expect(plan({ 1: 1 }, [...baths].reverse()).reservations).toEqual([holds(9, 1, 1)]);
  });
});

describe('planMdfReservations: a held set', () => {
  it('follows a changed need: shrinks with it, and is released whole when the growth is not there', () => {
    expect(plan({ 1: 5 }, [bath(1, 1, [[1, 3]])], [holds(1, 1, 5)]).reservations).toEqual([holds(1, 1, 3)]);
    expect(plan({ 1: 5 }, [bath(1, 1, [[1, 6]])], [holds(1, 1, 5)]).reservations).toEqual([]);
    expect(plan({ 1: 6 }, [bath(1, 1, [[1, 6]])], [holds(1, 1, 5)]).reservations).toEqual([holds(1, 1, 6)]);
  });

  it('a younger bath keeps its set; an older one takes only what is given back', () => {
    const older = bath(1, 1, [[1, 2]]);
    expect(plan({ 1: 10 }, [older, bath(2, 2, [[1, 10]])], [holds(2, 1, 10)]).reservations).toEqual([holds(2, 1, 10)]);
    expect(plan({ 1: 10 }, [older, bath(2, 2, [[1, 8]])], [holds(2, 1, 10)]).reservations).toEqual([holds(1, 1, 2), holds(2, 1, 8)]);
  });

  it('a detail that left the bath goes to the next one, and the second run changes nothing', () => {
    const baths = [bath(1, 1, [[2, 1]]), bath(2, 2, [[1, 1]])];
    const first = plan({ 1: 1, 2: 1 }, baths, [holds(1, 1, 1), holds(1, 2, 1)]);
    expect(first.reservations).toEqual([holds(1, 2, 1), holds(2, 1, 1)]);
    expect(plan({ 1: 1, 2: 1 }, baths, first.reservations)).toEqual(first);
  });

  it('a set released whole gives its other pieces to older baths first', () => {
    // C lost a piece of detail 3 to its grown need, so detail 2 is free again: A takes it with 1, B stays without.
    const baths = [bath(1, 1, [[1, 1], [2, 1]]), bath(2, 2, [[1, 1]]), bath(3, 3, [[2, 1], [3, 2]])];
    expect(plan({ 1: 1, 2: 1, 3: 1 }, baths, [holds(3, 2, 1), holds(3, 3, 1)]).reservations).toEqual([holds(1, 1, 1), holds(1, 2, 1)]);
  });

  it('a laminated or vanished bath gives its set back', () => {
    expect(plan({ 1: 2 }, [bath(1, 1, [[1, 2]], { laminated: true })], [holds(1, 1, 2)]).reservations).toEqual([]);
    expect(plan({ 1: 2 }, [], [holds(1, 1, 2)]).reservations).toEqual([]);
  });

  it('a bath moved back by hand holds nothing until it is moved again', () => {
    const back = plan({ 1: 5 }, [bath(1, 1, [[1, 2]], { noRefill: true })], [holds(1, 1, 2)]);
    expect(back.reservations).toEqual([]);
    expect(back.baths.get(1)).toEqual({ ready: false, cut: 2, required: 2 });
    expect(plan({ 1: 5 }, [bath(1, 1, [[1, 2]])], back.reservations).reservations).toEqual([holds(1, 1, 2)]);
  });

  it('an incomplete composition keeps what it holds while there is enough, and is never ready', () => {
    const result = plan({ 1: 5 }, [bath(1, 1, [[1, 1]], { complete: false }), bath(2, 2, [[1, 4]])], [holds(1, 1, 2)]);
    expect(result.reservations).toEqual([holds(1, 1, 2)]);
    expect(result.baths.get(1)).toEqual({ ready: false, cut: 0, required: 0 });
  });
});

describe('planMdfReservations: less was cut than is held', () => {
  const older = bath(1, 1, [[1, 6]]), younger = bath(2, 2, [[1, 4]]);
  const held = [holds(1, 1, 6), holds(2, 1, 4)];

  it('the youngest bath gives its whole set back', () => {
    const result = plan({ 1: 7 }, [older, younger], held);
    expect(result).toMatchObject({ reservations: [holds(1, 1, 6)], short: [] });
    expect(result.baths.get(2)).toEqual({ ready: false, cut: 1, required: 4 });
  });

  it('a frozen bath is skipped, the next older one gives back', () => {
    expect(plan({ 1: 7 }, [older, { ...younger, frozen: true }], held)).toMatchObject({ reservations: [holds(2, 1, 4)], short: [] });
  });

  it('a bath of unknown composition gives its whole set back like any other', () => {
    const unknown = bath(2, 2, [[1, 4]], { complete: false });
    expect(plan({ 1: 7, 2: 5 }, [older, unknown], [...held, holds(2, 2, 1)])).toMatchObject({ reservations: [holds(1, 1, 6)], short: [] });
  });

  it('only frozen baths hold the pieces: nothing changes, the shortage is reported', () => {
    expect(plan({ 1: 3 }, [{ ...younger, frozen: true }], [holds(2, 1, 4)]))
      .toMatchObject({ reservations: [holds(2, 1, 4)], short: [{ detailId: 1, missing: 1 }] });
  });
});

describe('planMdfReservations: an issued co-owner', () => {
  it('its pieces are not needed; a bath of issued orders only is not ready', () => {
    const result = plan({ 1: 2 }, [bath(1, 1, [[1, 2], [2, 3, false]]), bath(2, 2, [[2, 3, false]])]);
    expect(result.reservations).toEqual([holds(1, 1, 2)]);
    expect(result.baths.get(1)).toEqual({ ready: true, cut: 2, required: 2 });
    expect(result.baths.get(2)).toEqual({ ready: false, cut: 0, required: 0 });
  });

  it('reopened without free pieces: the whole set is released', () => {
    expect(plan({ 1: 2 }, [bath(1, 1, [[1, 2], [2, 3]])], [holds(1, 1, 2)]).reservations).toEqual([]);
  });
});

describe('planMdfReservations: invariants on random data (fixed seed)', () => {
  it('reservations never exceed free pieces and a bath holds all or nothing', () => {
    let state = 20261224;
    const random = (n: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 16) % n; };
    let reserved = 0, shortages = 0;
    for (let scenario = 0; scenario < 200; scenario += 1) {
      const totals = new Map<number, MdfDetailTotals>();
      let baths = [1, 2, 3, 4, 5].map((id) => bath(id, 1 + random(5), [[1 + random(4), 1 + random(4)], [1 + random(4), 1 + random(4)]]));
      let reservations: MdfReservation[] = [];
      for (let step = 0; step < 4; step += 1) {
        for (const detailId of [1, 2, 3, 4]) if (step === 0 || random(2)) totals.set(detailId, { cut: random(16), laminated: random(3) });
        if (step > 0) {
          baths = baths.map((b) => ({ ...b, frozen: random(4) === 0, complete: random(6) > 0, noRefill: random(8) === 0, laminated: random(10) === 0,
            // The need of a held bath does not change here: a frozen set is compared with its own reservation.
            items: b.frozen || random(3) ? b.items : [...b.items.slice(1), { detailId: 1 + random(4), quantity: 1 + random(4), open: random(4) > 0 }] }));
        }
        const before = reservations;
        const result = planMdfReservations({ totals, reservations: before, baths });
        const at = `scenario ${scenario}, step ${step}`;
        const missing = new Map(result.short.map((s) => [s.detailId, s.missing]));
        for (const detailId of [1, 2, 3, 4]) {
          const held = result.reservations.filter((r) => r.detailId === detailId);
          const total = totals.get(detailId)!;
          const above = held.reduce((sum, r) => sum + r.qty, 0) - Math.max(0, total.cut - total.laminated);
          expect(Math.max(0, above), at).toBe(missing.get(detailId) ?? 0);
          // Only a frozen bath may hold above the supply.
          if (above > 0) expect(held.every((r) => baths.find((b) => b.bathId === r.bathId)!.frozen), at).toBe(true);
        }
        for (const b of baths) {
          const own = result.reservations.filter((r) => r.bathId === b.bathId);
          if (b.laminated || b.noRefill) { expect(own, at).toEqual([]); continue; }
          if (b.frozen) { expect(own, at).toEqual(before.filter((r) => r.bathId === b.bathId)); continue; }
          if (!b.complete) {
            // Keeps what it holds, or gives all of it back.
            expect(own.length ? own : before.filter((r) => r.bathId === b.bathId), at).toEqual(before.filter((r) => r.bathId === b.bathId));
            expect(result.baths.get(b.bathId)!.ready, at).toBe(false);
            continue;
          }
          const need = new Map<number, number>();
          for (const i of b.items) if (i.open) need.set(i.detailId, (need.get(i.detailId) ?? 0) + i.quantity);
          const whole = [...need].sort(([a], [c]) => a - c).map(([detailId, qty]) => holds(b.bathId, detailId, qty));
          expect(own.length ? own : whole, at).toEqual(whole);
          expect(result.baths.get(b.bathId)!.ready, at).toBe(own.length > 0);
        }
        expect(planMdfReservations({ totals, reservations: result.reservations, baths }), at).toEqual(result);
        reserved += result.reservations.length;
        shortages += result.short.length;
        reservations = result.reservations;
      }
    }
    expect(reserved).toBeGreaterThan(500);
    expect(shortages).toBeGreaterThan(10);
  });
});
