import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, it, vi, expect } from 'vitest';
import CadSheets from './CadSheets';
import { createTransfer } from '../orderEntry';

const entry = vi.hoisted(() => ({ key: '', revision: 1, tier: 'desktop', variant: 'workbench', refetch: vi.fn(), warning: vi.fn() }));
vi.mock('../../../ui-variant/UiVariantProvider', () => ({ useOptionalUiVariant: () => ({ variant: entry.variant }) }));
vi.mock('../../../hooks/useDeviceTier', () => ({ useDeviceTier: () => entry.tier }));
vi.mock('../../../workspace/workspaceStateNamespace', () => ({ getWorkspaceStateNamespace: () => 'test' }));
vi.mock('../../../components/workspace/KeepAliveContext', () => ({
  useKeepAlive: () => ({ isActive: true, activationRevision: entry.revision }),
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useNavigationType: () => 'PUSH',
  useLocation: () => ({ pathname: '/cad/orders/12', state: { cadTransfer: entry.key } }),
}));
const api = vi.hoisted(() => ({ setDirty: vi.fn(), sheetPrepare: vi.fn(), sheetPreview: vi.fn(), sheetSave: vi.fn() }));
vi.mock('../../../stores/tabStore', () => ({ useTabStore: { getState: () => api } }));
vi.mock('../../../api/cadApi', () => ({ cadApi: api }));
vi.mock('../../../api/ordersApi', () => ({ ordersApi: {} }));
vi.mock('../../../api/authSession', () => {
  const user = { id: 1, permissions: ['cad.edit', 'cut.view', 'cad.view', 'orders.view'] };
  return { authSession: { getUser: () => user, getSessionGeneration: () => 1, subscribe: () => () => {} } };
});
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ refetch: entry.refetch }) }));
vi.mock('antd', () => ({
  message: { warning: entry.warning },
  Alert: 'aside',
  Button: 'button',
  Checkbox: 'input',
  Spin: 'section',
  Input: 'input',
  Modal: 'dialog',
  Space: 'div',
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

it('opens an order directly, skips plain fronts and preserves the session across workspace switches', async () => {
  vi.stubGlobal('document', { body: {} });
  const details = ['модерн', 'неоклассика', 'Неизвестный рисунок'].map((milling, id) => ({
    id: id + 1,
    milling,
    recipe: null,
  }));
  api.sheetPrepare.mockResolvedValue({
    source: { orders: [{ id: 12, name: 'Тест', details }], profiles: [] },
    sourceHash: 'abc',
  });
  let resolve!: (value: object) => void;
  api.sheetPreview.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    })
  );
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  let root!: ReactTestRenderer;
  const projects = vi.fn();
  const render = (active: boolean, blocked = false) => (
    <CadSheets
      active={active}
      blocked={blocked}
      onProjects={projects}
      initial={12}
      tabKey="/cad/orders/12"
      direct
      onClose={() => undefined}
    />
  );
  await act(async () => {
    root = create(render(false));
  });
  expect(api.sheetPrepare).not.toHaveBeenCalled();
  await act(async () => {
    root.update(render(true));
  });
  expect(api.sheetPrepare).toHaveBeenCalledWith([12]);
  expect(api.sheetPreview).toHaveBeenCalledWith({ orderIds: [12], sourceHash: 'abc', detailIds: [2] });
  await act(async () => {
    root.update(render(false));
  });
  await act(async () => {
    root.update(render(true));
  });
  expect(api.sheetPreview).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolve({});
  });
  const frame = root.root.findByType('iframe');
  const port = { onmessage: null as null | ((event: object) => void), close: vi.fn(), postMessage: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal(
    'MessageChannel',
    class {
      port1 = port;
      port2 = {};
    }
  );
  act(() => frame.props.onLoad({ currentTarget: { contentWindow: { postMessage: vi.fn() } } }));
  const draft = (n: number) => port.onmessage?.({ data: { type: 'draft', state: { format: 1, docs: [], n } } });
  act(() => {
    port.onmessage?.({ data: { type: 'ready' } });
    draft(1);
  });
  const show = (jobs: boolean, index: number) =>
    act(() => {
      port.onmessage?.({ data: { type: 'display', jobs, index } });
    });
  const viewButtons = () => root.root.findByProps({ className: 'cad-view-switch' }).findAllByType('button');
  expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ workbench: true, viewEnabled: true }));
  expect(viewButtons()[0].props.disabled).toBe(true);
  show(true, 1);
  expect(viewButtons()[0].props.disabled).toBe(true);
  expect(root.root.findAllByProps({ className: 'cad-directory' })).toHaveLength(0);
  show(true, 0);
  expect(viewButtons()[1].props['aria-pressed']).toBe(true);
  expect(viewButtons()[0].props.disabled).toBe(false);
  expect(root.root.findAllByProps({ className: 'cad-directory' })).toHaveLength(1);
  show(false, 0);
  expect(viewButtons()[0].props['aria-pressed']).toBe(true);
  entry.tier = 'phone';
  act(() => root.update(render(true)));
  expect(root.root.findAllByProps({ className: 'cad-view-switch' })).toHaveLength(0);
  expect(port.postMessage).toHaveBeenCalledWith({ type: 'sheetViewAccess', workbench: false, enabled: true });
  entry.tier = 'desktop';
  entry.variant = 'evolution';
  act(() => root.update(render(true)));
  expect(root.root.findAllByProps({ className: 'cad-view-switch' })).toHaveLength(0);
  entry.variant = 'workbench';
  act(() => root.update(render(true)));
  expect(viewButtons()[0].props['aria-pressed']).toBe(true);
  expect(root.root.findByType('iframe')).toBe(frame);
  expect(api.setDirty).not.toHaveBeenCalled();
  act(() => {
    draft(2);
  });
  expect(api.setDirty).toHaveBeenLastCalledWith('/cad/orders/12', true);
  await act(async () => {
    root.update(render(false));
  });
  await act(async () => {
    root.update(render(true));
  });
  expect(root.root.findByType('iframe')).toBe(frame);
  expect(api.setDirty).toHaveBeenCalledTimes(1);
  act(() => {
    draft(1);
  });
  expect(api.setDirty).toHaveBeenLastCalledWith('/cad/orders/12', false);
  expect(api.sheetPrepare).toHaveBeenCalledTimes(2);
  expect(api.sheetSave).not.toHaveBeenCalled();
  act(() => {
    draft(3);
  });
  vi.stubGlobal('crypto', { randomUUID: () => 'retry-me' });
  api.sheetSave.mockRejectedValueOnce(new Error('interrupted'));
  const saveButton = () => root.root.findAllByType('button').find((b) => b.props.type === 'primary')!;
  await act(async () => {
    saveButton().props.onClick();
  });
  expect(api.sheetSave).toHaveBeenCalledTimes(1);
  expect(saveButton().children).toContain('Повторить сохранение');
  await act(async () => {
    root.update(render(true, true));
  });
  expect(root.root.findByProps({ className: 'cad-sheet-host' }).props.hidden).toBe(true);
  expect(saveButton().props.disabled).toBe(true);
  const action = root.root.findByProps({ message: 'Доступ к раскрою приостановлен' }).props.action;
  const retry = create(action);
  act(() => retry.root.findByType('button').props.onClick());
  expect(entry.refetch).toHaveBeenCalledOnce();
  retry.unmount();
  await act(async () => {
    saveButton().props.onClick();
  });
  expect(api.sheetSave).toHaveBeenCalledTimes(1);
  expect(api.setDirty).toHaveBeenLastCalledWith('/cad/orders/12', true);
  api.sheetPrepare.mockResolvedValueOnce({ sourceHash: 'changed' });
  entry.tier = 'phone';
  entry.revision++;
  entry.key = createTransfer({ owner: 'test', orderId: 12, mode: 'jobs', rows: [{ id: 1, n: 1, pos: 1, w: 300, h: 400, stock: 1 }] });
  await act(async () => {
    root.update(render(true));
  });
  expect(root.root.findByType('iframe')).toBe(frame);
  expect(root.root.findByProps({ className: 'cad-sheet-host' }).props.hidden).toBe(false);
  expect(root.root.findByProps({ role: 'status' }).children[0]).toContain('прежний состав');
  expect(saveButton().children).toContain('Повторить сохранение');
  expect(saveButton().props.disabled).toBe(false);
  expect(frame.props.style.pointerEvents).toBe('none');
  entry.tier = 'desktop';
  act(() => root.update(render(true)));
  expect(frame.props.style.pointerEvents).toBe('none');
  entry.tier = 'phone';
  act(() => root.update(render(true)));
  expect(frame.props.style.pointerEvents).toBe('none');
  entry.tier = 'desktop';
  act(() => root.update(render(true)));
  expect(entry.warning).toHaveBeenCalledOnce();
  expect(port.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'orderSelection' }));
  act(() => {
    root.root
      .findAllByType('button')
      .find((b) => b.children.includes('К проектам'))!
      .props.onClick();
  });
  expect(projects).toHaveBeenCalledTimes(1);
  expect(root.root.findByType('iframe')).toBe(frame);
  api.sheetSave.mockRejectedValueOnce(new Error('interrupted'));
  await act(async () => {
    saveButton().props.onClick();
  });
  expect(api.sheetSave.mock.calls[1]).toEqual(api.sheetSave.mock.calls[0]);
  const delayed = port.onmessage;
  act(() => root.unmount());
  expect(port.close).toHaveBeenCalledOnce();
  expect(port.onmessage).toBeNull();
  delayed?.({ data: { type: 'display', jobs: true, index: 0 } });
});

it('loads assigned drawings first and continues past an unavailable batch of examples', async () => {
  vi.stubGlobal('document', { body: {} });
  const details = Array.from({ length: 22 }, (_, i) => ({
    id: i + 1,
    milling: 'Выборка',
    recipe: i === 21 ? { code: 'pocket_border', version: '1.1.0', parameters: {} } : null,
  }));
  api.sheetPrepare.mockResolvedValue({
    source: { orders: [{ id: 12, name: 'Тест', details }], profiles: [] },
    sourceHash: 'abc',
  });
  api.sheetPreview
    .mockReset()
    .mockResolvedValueOnce({ 22: [] })
    .mockRejectedValueOnce({ status: 502 })
    .mockResolvedValueOnce({ 21: [] });
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<CadSheets active initial={12} direct tabKey="/cad/orders/12" onClose={() => undefined} />);
  });
  expect(api.sheetPreview.mock.calls.map(([r]) => r.detailIds)).toEqual([
    [22],
    Array.from({ length: 20 }, (_, i) => i + 1),
    [21],
  ]);
  expect(root.root.findByType('iframe')).toBeTruthy();
  act(() => root.unmount());
});

it.each([
  { status: 500 },
  { status: 502, code: 'CAD_PREVIEW_UNAVAILABLE' },
  { status: 429 },
  { status: 502, code: 'PREVIEW_BUSY' },
  { status: 502, code: 'CAD_PREVIEW_RATE_LIMITED' },
  {},
])('stops both queues on a service-wide failure %j', async (err) => {
  vi.stubGlobal('document', { body: {} });
  const details = [
    { id: 1, milling: 'Модерн', recipe: { code: 'contour_only', version: '1.0.0', parameters: {} } },
    { id: 2, milling: 'Выборка', recipe: null },
  ];
  api.sheetPrepare.mockResolvedValue({
    source: { orders: [{ id: 12, name: 'Тест', details }], profiles: [] },
    sourceHash: 'abc',
  });
  api.sheetPreview.mockReset().mockRejectedValue(err);
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<CadSheets active initial={12} direct tabKey="/cad/orders/12" onClose={() => undefined} />);
  });
  expect(api.sheetPreview).toHaveBeenCalledTimes(1);
  expect(root.root.findByType('iframe')).toBeTruthy();
  act(() => root.unmount());
});
