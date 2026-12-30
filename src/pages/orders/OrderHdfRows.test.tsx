import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authSession } from '../../api/authSession';
import type { OrderDetail, OrderHdfDetail } from '../../types/orders';
import { OrderCutColumn } from './OrderCutColumn';
import { buildOrderHdfRows } from './hdfDetailRows';
import { HdfCell, HdfChildRow, OrderHdfRows } from './OrderHdfRows';

vi.mock('@ant-design/icons', () => ({ PlusOutlined: () => null, MinusOutlined: () => null }));
vi.mock('../../api/profileApi', () => ({ currentPreferencesUserId: () => authSession.getUser()?.id }));

function actor(id: string) {
  authSession.setUser({ id, username: 'Тест', role: 'manager', permissions: [] });
}

const detail = { detail_id: 7, temp_id: 91, detail_number: 1, milling_type_id: 1 } as OrderDetail;
const part = {
  order_hdf_detail_id: 7, source_order_detail_id: 7, status: 'ok', quantity: 1, hdf_height_mm: 100, hdf_width_mm: 200,
  bazis_cut_sets: [{ bazisCutSetId: 9821, name: 'Тест набор' }],
  cut_job: { cutJobId: 9517, resultNo: 1, name: 'Тест ЧПУ', cutNumber: '9517' },
} as OrderHdfDetail;

function card(orderId: number, edit = false, allowed = true, showCnc = true) {
  const key = edit ? 91 : 7;
  const columns = (allowed && showCnc ? ['cut_job', 'bazis_cut_sets'] : ['bazis_cut_sets']).map((name) => ({ key: name }));
  return (
    <StaticRouter location="/">
      <OrderHdfRows rows={buildOrderHdfRows([detail], [part], [], edit)} orderId={orderId}
        columns={columns} selectionWidth={0} canLinkBazis={allowed}>
        <HdfCell rowKey={key} />
        <HdfChildRow rowKey={key} />
      </OrderHdfRows>
    </StaticRouter>
  );
}

describe('remembered ХДФ rows', () => {
  let renderer: ReactTestRenderer;
  const stored = new Map<string, string>();
  beforeEach(() => {
    actor('2');
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
  });
  afterEach(async () => {
    await act(async () => renderer?.unmount());
    stored.clear();
    vi.unstubAllGlobals();
    authSession.clear();
  });
  const click = async () => act(async () => {
    renderer.root.findAllByType('button')[0].props.onClick({ stopPropagation: vi.fn() });
  });
  const states = () => renderer.root.findAllByType('button').map((button) => button.props['aria-expanded']);

  it('synchronizes mounted view and edit by saved detail, scoped to user and order', async () => {
    await act(async () => { renderer = create(<>{card(1)}{card(1, true)}{card(2)}</>); });
    expect(states()).toEqual([false, false, false]);
    await click();
    expect(states()).toEqual([true, true, false]);
    expect([...stored.values()]).toEqual(['[7]']);
    await act(async () => actor('3'));
    expect(states()).toEqual([false, false, false]);
    await act(async () => actor('2'));
    expect(states()).toEqual([true, true, false]);
    await click();
    expect(states()).toEqual([false, false, false]);
    expect(stored.size).toBe(0);
  });

  it('keeps unsaved expansion in memory across the temporary filter even with storage disabled', async () => {
    vi.stubGlobal('localStorage', undefined);
    const draft = { ...detail, detail_id: undefined, temp_id: 51 };
    const rows = buildOrderHdfRows([draft], [], [{ id: 1, hdfEnabled: true }], true);
    const view = (only: boolean) => (
      <OrderHdfRows rows={rows} orderId={1} only={only} columns={[]} selectionWidth={0} canLinkBazis={false}>
        <HdfCell rowKey={51} />
      </OrderHdfRows>
    );
    await act(async () => { renderer = create(view(false)); });
    await click();
    expect(states()).toEqual([true]);
    await act(async () => renderer.update(view(true)));
    expect(states()).toEqual([true]);
    await click();
    expect(states()).toEqual([false]);
    await act(async () => renderer.update(view(false)));
    expect(states()).toEqual([true]);
  });

  it('waits for placements and only falls back to the basket link on an old server or failed read', async () => {
    const tree = (state: 'pending' | 'empty' | 'legacy' | 'failed') => (
      <OrderCutColumn.Provider value={{
        available: true, expanded: false, toggle: vi.fn(), latest: undefined, rows: undefined, visiblePlacements: undefined,
        hdfJobs: state === 'empty' ? new Map() : undefined, isError: state === 'failed', awaitingDistribution: state === 'pending',
      }}>
        {card(1)}
      </OrderCutColumn.Provider>
    );
    const hrefs = () => renderer.root.findAllByType('a').map((link) => link.props.href);
    await act(async () => { renderer = create(tree('pending')); });
    await click();
    expect(hrefs()).toEqual(['/bazis-cut/9821']);
    expect(JSON.stringify(renderer.toJSON())).toContain('Загрузка…');
    await act(async () => renderer.update(tree('empty')));
    expect(hrefs()).toEqual(['/bazis-cut/9821']);
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Загрузка…');
    await act(async () => renderer.update(tree('legacy')));
    expect(hrefs()).toEqual(['/cut?job=9517&result=1', '/bazis-cut/9821']);
    await act(async () => renderer.update(tree('failed')));
    expect(hrefs()).toEqual(['/cut?job=9517&result=1', '/bazis-cut/9821']);
    expect(JSON.stringify(renderer.toJSON())).toContain('Нет данных');
  });

  it('recovers from bad storage, shows both independent links on older servers and respects cut visibility', async () => {
    stored.set('order-details:hdf:2:1', 'broken');
    await act(async () => { renderer = create(card(1)); });
    expect(states()).toEqual([false]);
    await click();
    expect(renderer.root.findAllByType('a').map((link) => link.props.href)).toEqual(['/cut?job=9517&result=1', '/bazis-cut/9821']);
    // This older response used the internal ID as its number. Do not expose it or the file name.
    expect(renderer.root.findAllByType('a')[0].children).toEqual(['—']);
    await act(async () => renderer.update(card(1, false, true, false)));
    expect(renderer.root.findAllByType('a').map((link) => link.props.href)).toEqual(['/bazis-cut/9821']);
    await act(async () => renderer.update(card(1, false, false)));
    expect(renderer.root.findAllByType('a')).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Тест набор');
    vi.stubGlobal('localStorage', undefined);
    await click();
    expect(states()).toEqual([false]);
    await click();
    expect(states()).toEqual([true]);
  });
});
