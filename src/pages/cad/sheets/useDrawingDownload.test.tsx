import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import type { SheetProject } from '@shared/cad-sheets';
import { useDrawingDownload } from './useDrawingDownload';

const { sheetDrawing, getUser, subscribe } = vi.hoisted(() => ({
  sheetDrawing: vi.fn(),
  getUser: vi.fn(),
  subscribe: vi.fn(),
}));
vi.mock('../../../api/cadApi', () => ({ cadApi: { sheetDrawing } }));
vi.mock('../../../api/authSession', () => ({ authSession: { getUser, subscribe } }));

it('uses only parent source data, gates duplicate clicks and drops a late file on permission loss', async () => {
  const postMessage = vi.fn();
  const port = { current: { postMessage } as unknown as MessagePort };
  const data = { sourceHash: 'a'.repeat(64), source: { orders: [{ id: 12 }] } } as unknown as SheetProject;
  const options = { format: 'tools', target: { key: -1 } };
  let listener!: () => void;
  subscribe.mockImplementation((fn) => {
    listener = fn;
    return () => {};
  });
  getUser.mockReturnValue({ id: 2, permissions: ['cad.view', 'cad.edit', 'orders.view', 'cut.view', 'cad.export'] });
  let hook!: ReturnType<typeof useDrawingDownload>;
  function Probe() {
    hook = useDrawingDownload(data, true, port);
    return null;
  }
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<Probe />);
  });
  hook.ready.current = true;
  let finish!: (file: unknown) => void;
  sheetDrawing.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const pending = hook.download(options);
  await hook.download(options);
  expect(sheetDrawing).toHaveBeenCalledOnce();
  expect(sheetDrawing).toHaveBeenCalledWith({ ...options, orderIds: [12], sourceHash: data.sourceHash });
  getUser.mockReturnValue({ id: 2, permissions: [] });
  act(() => listener());
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'drawingAccess', allowed: false });
  finish({ text: '', name: 'draft.dxf' });
  await pending;
  await hook.download(options);
  expect(sheetDrawing).toHaveBeenCalledOnce();
  expect(postMessage).toHaveBeenCalledTimes(2);
  act(() => renderer.unmount());
});

it('keeps the first channel message for the snapshot even if motion is enabled before ready', async () => {
  const postMessage = vi.fn();
  const port = { current: { postMessage } as unknown as MessagePort };
  const data = { sourceHash: 'a'.repeat(64), source: { orders: [{ id: 12 }] } } as unknown as SheetProject;
  getUser.mockReturnValue({ id: 2, permissions: ['cad.view', 'cad.edit', 'orders.view', 'cut.view', 'cad.export'] });
  let hook!: ReturnType<typeof useDrawingDownload>;
  function Probe({ available }: { available: boolean }) {
    hook = useDrawingDownload(data, true, port, available);
    return null;
  }
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<Probe available={false} />);
  });
  act(() => renderer.update(<Probe available />));
  expect(hook.capability.current).toBe(true);
  expect(postMessage).not.toHaveBeenCalled();
  hook.ready.current = true;
  act(() => renderer.update(<Probe available={false} />));
  expect(postMessage).toHaveBeenLastCalledWith({ type: 'motionAccess', allowed: false });
  act(() => renderer.update(<Probe available />));
  let finish!: (file: unknown) => void;
  sheetDrawing.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  let request!: Promise<void>;
  act(() => {
    request = hook.download({
      format: 'motion',
      target: { w: 100, h: 200, items: [{ key: 1, x: 10, y: 15, r: false }] },
    });
  });
  expect(hook.motion).toBe('pending');
  act(() => renderer.update(<Probe available={false} />));
  expect(hook.motion).toBeUndefined();
  expect(sheetDrawing.mock.calls.at(-1)?.[1].aborted).toBe(true);
  act(() => renderer.update(<Probe available />));
  act(() => hook.closeMotion());
  await act(async () => {
    finish({ name: 'sheet-motion.json', text: '{}' });
    await request;
  });
  expect(hook.motion).toBeUndefined();
  sheetDrawing.mockResolvedValueOnce({ name: 'sheet-motion.json', text: '{"t":16}' });
  await act(async () => {
    await hook.download({ format: 'motion', target: { w: 100, h: 200, items: [{ key: 1, x: 10, y: 15, r: false }] } });
  });
  expect(hook.motion).toEqual({ t: 16 });
  act(() => renderer.update(<Probe available={false} />));
  act(() => renderer.update(<Probe available />));
  expect(hook.motion).toBeUndefined();
  sheetDrawing.mockResolvedValueOnce({ name: 'sheet-motion.json', text: '{"t":16}' });
  await act(async () => {
    await hook.download({ format: 'motion', target: { w: 100, h: 200, items: [{ key: 1, x: 10, y: 15, r: false }] } });
  });
  expect(hook.motion).toEqual({ t: 16 });
  getUser.mockReturnValue({ id: 2, permissions: [] });
  act(() => renderer.update(<Probe available />));
  expect(hook.motion).toBeUndefined();
  act(() => renderer.unmount());
});

it('keeps the NewLine projection local and discards a late response after a shell change', async () => {
  const port = { current: { postMessage: vi.fn() } as unknown as MessagePort };
  const data = {
    sourceHash: 'b'.repeat(64),
    source: { orders: [{ id: 12, details: [{ id: 8, w: 70, h: 90, t: 16, n: 1 }] }] },
  } as unknown as SheetProject;
  const options = { format: 'motion', target: { w: 100, h: 200, items: [{ key: 8, x: 10, y: 30, r: false }] } };
  const result = {
    w: 100,
    h: 200,
    t: 16,
    passes: [],
    issues: [],
    parts: [{ x: 10, y: 80, w: 70, h: 90, label: 'на листе №1' }],
  };
  const file = { name: 'sheet-motion.json', text: JSON.stringify(result) };
  getUser.mockReturnValue({ id: 2, permissions: ['cad.view', 'cad.edit', 'orders.view', 'cut.view', 'cad.export'] });
  let hook!: ReturnType<typeof useDrawingDownload>;
  function Probe({ newLine }: { newLine: boolean }) {
    hook = useDrawingDownload(data, true, port, true, newLine);
    return null;
  }
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<Probe newLine />);
  });
  const snapshot = { context: { uid: -1 } };
  sheetDrawing.mockResolvedValueOnce(file);
  await act(async () => {
    await hook.download(options, snapshot);
  });
  expect(sheetDrawing).toHaveBeenLastCalledWith(
    { ...options, orderIds: [12], sourceHash: data.sourceHash },
    expect.any(AbortSignal)
  );
  expect(hook.motion).toMatchObject({ sheetLabel: '—', parts: [{ label: '—' }] });
  act(() => hook.closeMotion());
  let finish!: (file: unknown) => void;
  sheetDrawing.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  let request!: Promise<void>;
  act(() => {
    request = hook.download(options, snapshot);
  });
  act(() => renderer.update(<Probe newLine={false} />));
  await act(async () => {
    finish(file);
    await request;
  });
  expect(hook.motion).toBeUndefined();
  sheetDrawing.mockResolvedValueOnce(file);
  await act(async () => {
    await hook.download(options, snapshot);
  });
  expect(hook.motion).toEqual(result);
  act(() => renderer.unmount());
});
