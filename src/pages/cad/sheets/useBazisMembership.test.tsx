import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SheetProject } from '@shared/cad-sheets';
import { getAuthCacheNamespace } from '../../../query/authCacheNamespace';
import { useBazisMembership } from './useBazisMembership';

const api = vi.hoisted(() => ({
  orderMemberships: vi.fn(), sheetPrepare: vi.fn(),
  flags: { bazisCut: true }, listeners: new Set<() => void>(),
  user: { id: 11, permissions: ['cad.edit', 'cad.view', 'orders.view', 'cut.view'], policyScopes: { orders: 'all' } },
  generation: 1,
}));
vi.mock('../../../api/bazisCutApi', () => ({ bazisCutApi: api }));
vi.mock('../../../api/cadApi', () => ({ cadApi: api }));
vi.mock('../../../config/featureFlags', () => ({ featureFlags: api.flags }));
vi.mock('../../../api/authSession', () => ({
  authSession: {
    getUser: () => api.user, getSessionGeneration: () => api.generation,
    subscribe(fn: () => void) { api.listeners.add(fn); return () => api.listeners.delete(fn); },
  },
}));

const order = (id: number, milling: string) => ({
  id, details: [{ id: id * 10, pos: 1, n: 2, milling }, { id: id * 10 + 1, pos: 2, n: 1, milling: 'Рамка' }],
});
const project = (...orders: ReturnType<typeof order>[]) =>
  ({ source: { orders }, sourceHash: 'first' } as unknown as SheetProject);
const response = (orderId: number) => ({
  orderId, details: [{ detailId: orderId * 10, bazisCutSets: [{ bazisCutSetId: 7, name: 'Тест' }] }],
});

type Options = Parameters<typeof useBazisMembership>[0];
function Probe(props: Options) {
  useBazisMembership(props);
  return null;
}
const postMessage = vi.fn();
const last = () => postMessage.mock.calls.at(-1)?.[0].marks;
let root: ReactTestRenderer | undefined;
let options: Options;
async function render(next: Partial<Options> = {}) {
  options = { ...options, ...next };
  await act(async () => {
    if (root) root.update(<Probe {...options} />);
    else root = create(<Probe {...options} />);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  api.user.policyScopes.orders = 'all';
  api.flags.bazisCut = true;
  api.orderMemberships.mockImplementation(async id => response(id));
  api.sheetPrepare.mockResolvedValue({ sourceHash: 'first' });
  options = {
    enabled: true, owner: getAuthCacheNamespace('cad'), source: 'project', activationRevision: 1, openedAt: 1,
    data: project(order(1, ' МОДЕРН ')), channel: { postMessage } as unknown as MessagePort,
  };
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
});

it('matches only source Modern rows, isolates a 404 and sends no names or set ids', async () => {
  api.orderMemberships.mockRejectedValueOnce({ status: 404 });
  await render({ data: project(order(1, 'модерн'), order(2, 'Modern'), order(3, 'Рамка')) });
  expect(api.orderMemberships.mock.calls.map(([id]) => id)).toEqual([1, 2]);
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'bazisMembership', marks: { 10: 'unknown', 20: 'used' } });
});

it('distinguishes no membership from missing rows, malformed lists and a different order', async () => {
  api.orderMemberships.mockResolvedValueOnce({ orderId: 1, details: [{ detailId: 10, bazisCutSets: [] }] })
    .mockResolvedValueOnce({ orderId: 2, details: [] })
    .mockResolvedValueOnce({ orderId: 3, details: [{ detailId: 30, bazisCutSets: [{}] }] })
    .mockResolvedValueOnce({ ...response(4), orderId: 1 });
  await render({ data: project(...[1, 2, 3, 4].map(id => order(id, 'Modern'))) });
  expect(last()).toEqual({ 10: 'none', 20: 'unknown', 30: 'unknown', 40: 'unknown' });
});

it('checks the same detail against the new source on project reactivation', async () => {
  await render();
  expect(last()).toEqual({ 10: 'used' });
  await render({ enabled: false });
  expect(last()).toEqual({});
  api.sheetPrepare.mockResolvedValueOnce({ sourceHash: 'changed' });
  await render({ enabled: true, activationRevision: 2 });
  expect(last()).toEqual({ 10: 'unknown' });
  api.sheetPrepare.mockRejectedValueOnce(new Error());
  await render({ activationRevision: 3 });
  expect(last()).toEqual({ 10: 'unknown' });
  expect(api.orderMemberships).toHaveBeenCalledOnce();
  await render({ activationRevision: 4 });
  expect(last()).toEqual({ 10: 'used' });
  expect(api.orderMemberships).toHaveBeenCalledTimes(2);
});

it('waits on direct re-entry after access suspension even without a new tab revision', async () => {
  await render({ source: 'verified' });
  await render({ enabled: false });
  await render({ enabled: true, source: 'checking' });
  expect(last()).toEqual({ 10: 'pending' });
  await render({ source: 'invalid' });
  expect(last()).toEqual({ 10: 'unknown' });
  expect(api.orderMemberships).toHaveBeenCalledOnce();
  expect(api.sheetPrepare).not.toHaveBeenCalled();
});

it('aborts in-flight reads and drops the queue on a scope change under the same user', async () => {
  let finish!: (value: object) => void;
  const delayed = new Promise(resolve => { finish = resolve; });
  api.orderMemberships.mockReturnValue(delayed);
  await render({ data: project(...[1, 2, 3, 4].map(id => order(id, 'Модерн'))) });
  expect(api.orderMemberships).toHaveBeenCalledTimes(3);
  await act(async () => {
    api.user.policyScopes.orders = 'assigned';
    api.generation++;
    api.listeners.forEach(fn => fn());
    finish(response(1));
  });
  expect(api.orderMemberships.mock.calls.every(([, signal]) => signal.aborted)).toBe(true);
  expect(api.orderMemberships).toHaveBeenCalledTimes(3);
  expect(last()).toEqual({});
  expect(postMessage).toHaveBeenCalledTimes(2);
});

it('ignores a late reply on a replaced port, skips inactive and disabled views and stale data', async () => {
  api.flags.bazisCut = false;
  await render();
  api.flags.bazisCut = true;
  await render({ enabled: false });
  expect(postMessage).not.toHaveBeenCalled();
  await render({ enabled: true, data: { ...options.data, stale: true } });
  expect(last()).toEqual({ 10: 'unknown' });
  expect(api.orderMemberships).not.toHaveBeenCalled();
  let resolve!: (value: object) => void;
  api.orderMemberships.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await render({ data: project(order(1, 'Модерн')) });
  const next = vi.fn();
  await render({ channel: { postMessage: next } as unknown as MessagePort });
  await act(async () => resolve(response(1)));
  expect(last()).toEqual({});
  expect(next).toHaveBeenLastCalledWith({ type: 'bazisMembership', marks: { 10: 'used' } });
});
