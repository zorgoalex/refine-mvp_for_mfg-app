import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { useCadSidebar } from '../../../ui-evolution/shell/cadViewport';
import { useSheetViewport } from './useSheetViewport';

const actor = vi.hoisted(() => ({ id: '11', visible: true, narrow: true, modal: false }));
vi.mock('../../../hooks/useMediaQuery', () => ({ useMediaQuery: () => actor.narrow }));
vi.mock('../../../api/authSession', () => ({ authSession: { getUser: () => actor } }));
vi.mock('../../../query/authCacheNamespace', () => ({
  getAuthCacheNamespace: () => actor.id,
  useAuthCacheNamespace: () => actor.id,
}));
vi.mock('./SheetViewSwitch', () => ({ available: () => actor.visible, hostAvailable: () => !actor.modal }));

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(actor, { id: '11', visible: true, narrow: true, modal: false });
});

it('limits manual overrides to the active CAD tab and ignores a late release from another tab', () => {
  const save = vi.fn();
  let sidebar!: ReturnType<typeof useCadSidebar>;
  function Probe({ enabled = true, preference = false }) {
    sidebar = useCadSidebar(enabled, preference, save);
    return null;
  }
  let root!: ReactTestRenderer;
  act(() => { root = create(<Probe />); });
  expect(sidebar.collapsed).toBe(false);
  let releaseA!: () => void, releaseB!: () => void;
  act(() => { releaseA = sidebar.register(); });
  expect(sidebar.collapsed).toBe(true);
  act(() => sidebar.collapse(false));
  expect(sidebar.collapsed).toBe(false);
  act(() => { releaseB = sidebar.register(); releaseA(); });
  expect(sidebar.collapsed).toBe(true);
  actor.narrow = false;
  act(() => root.update(<Probe />));
  expect(sidebar.collapsed).toBe(false);
  act(() => sidebar.collapse(true));
  expect(sidebar.collapsed).toBe(true);
  act(() => releaseB());
  expect(sidebar.collapsed).toBe(false);
  expect(save).not.toHaveBeenCalled();
  act(() => root.update(<Probe enabled={false} preference />));
  expect(sidebar.collapsed).toBe(true);
  sidebar.collapse(false);
  expect(save).toHaveBeenCalledWith(false);
  act(() => root.unmount());
});

it('accepts only current, visible panel updates and persists only bounded dimensions for the owner', () => {
  const store = new Map<string, string>();
  const setItem = vi.fn((key: string, value: string) => store.set(key, value));
  const getItem = vi.fn((key: string) => store.get(key));
  vi.stubGlobal('localStorage', { getItem, setItem });
  vi.stubGlobal('window', new EventTarget());
  const postMessage = vi.fn();
  const channel = Object.assign(new EventTarget(), { postMessage }) as unknown as MessagePort;
  const port = { current: channel };
  const frame = { current: null };
  const token = () => postMessage.mock.calls.at(-1)![0].token;
  const send = (data: object) => {
    act(() => { channel.dispatchEvent(new MessageEvent('message', { data: { token: token(), ...data } })); });
  };
  let viewport!: ReturnType<typeof useSheetViewport>;
  function Probe({ active = true, enabled = true, owner = '11' }) {
    viewport = useSheetViewport({ frame, port, channel, owner, enabled, active, activationRevision: 1 });
    return null;
  }
  let root!: ReactTestRenderer;
  store.set('cad-sheet-panels:1:11', '{"width":-1,"split":45}');
  act(() => { root = create(<Probe />); });
  const first = token();
  const empty = { width: null, split: null };
  expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ sizes: empty }));
  const valid = { type: 'panelSizes', sizes: { width: 410, split: 45, note: 'ignored' } };
  send({ ...valid, sizes: { width: 560.5, split: 25 } });
  send({ ...valid, sizes: { width: 350, split: '40' } });
  send({ ...valid, sizes: { width: null, split: 90 } });
  send({ ...valid, sizes: { width: null } });
  actor.visible = false;
  send(valid);
  actor.visible = true;
  actor.id = '12';
  send(valid);
  actor.id = '11';
  act(() => root.update(<Probe enabled={false} />));
  send(valid);
  act(() => root.update(<Probe />));
  send({ ...valid, token: first });
  expect(setItem).not.toHaveBeenCalled();
  send(valid);
  expect(setItem).toHaveBeenCalledWith('cad-sheet-panels:1:11', '{"width":410,"split":45}');
  act(() => viewport.toggle());
  expect(viewport.expanded).toBe(true);
  send({ type: 'exitExpanded', token: first });
  expect(viewport.expanded).toBe(true);
  send({ type: 'exitExpanded' });
  expect(viewport.expanded).toBe(false);
  actor.visible = false;
  act(() => root.update(<Probe enabled={false} />));
  act(() => viewport.toggle());
  const escape = () => act(() => { window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' })); });
  actor.modal = true;
  escape();
  expect(viewport.expanded).toBe(true);
  actor.modal = false;
  escape();
  expect(viewport.expanded).toBe(false);
  actor.visible = true;
  act(() => viewport.toggle());
  act(() => root.update(<Probe active={false} />));
  send(valid);
  expect(viewport.expanded).toBe(false);
  expect(setItem).toHaveBeenCalledOnce();
  actor.id = '12';
  act(() => root.update(<Probe owner="12" />));
  expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ sizes: empty }));
  getItem.mockImplementationOnce(() => { throw Error('unavailable'); });
  act(() => viewport.toggle());
  expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ sizes: empty }));
  setItem.mockImplementationOnce(() => { throw Error('unavailable'); });
  send(valid);
  expect(setItem).toHaveBeenLastCalledWith('cad-sheet-panels:1:12', '{"width":410,"split":45}');
  act(() => root.unmount());
});
