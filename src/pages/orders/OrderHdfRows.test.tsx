import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authSession } from '../../api/authSession';
import type { OrderDetail, OrderHdfDetail } from '../../types/orders';
import { buildOrderHdfRows } from './hdfDetailRows';
import { HdfCell, HdfChildRow, OrderHdfRows } from './OrderHdfRows';

vi.mock('@ant-design/icons', () => ({ PlusOutlined: () => null, MinusOutlined: () => null }));
vi.mock('../../api/profileApi', () => ({ currentPreferencesUserId: () => authSession.getUser()?.id }));

function actor(id: string) {
  authSession.setUser({ id, username: 'Тест', role: 'manager', permissions: [] });
}

const detail = { detail_id: 7, temp_id: 91, detail_number: 1, milling_type_id: 1 } as OrderDetail;
const part = {
  source_order_detail_id: 7, status: 'ok', quantity: 1, hdf_height_mm: 100, hdf_width_mm: 200,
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

  it('recovers from bad storage, respects cut visibility and prioritizes a ready CNC job', async () => {
    stored.set('order-details:hdf:2:1', 'broken');
    await act(async () => { renderer = create(card(1)); });
    expect(states()).toEqual([false]);
    await click();
    expect(renderer.root.findAllByType('a').map((link) => link.props.href)).toEqual(['/cut?job=9517&result=1']);
    expect(renderer.root.findByType('a').children).toEqual(['Тест ЧПУ']);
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
