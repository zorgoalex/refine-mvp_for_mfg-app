import React, { Suspense, useLayoutEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const board = vi.hoisted(() => {
  let loaded = () => {};
  const loading = new Promise<void>((resolve) => { loaded = resolve; });
  return { loading, loaded };
});

vi.mock('../../pages/orderStatusBoard', async () => {
  await board.loading;
  return { MdfWorkBoardPage: ({ active }: { active: boolean }) => <main>{active ? 'active board' : 'hidden board'}</main> };
});
vi.mock('../../utils/mdfBoardPrewarm', () => ({
  isMdfBoardSnapshotReady: () => true,
  MDF_BOARD_SNAPSHOT_READY_EVENT: 'mdf-board-snapshot-ready',
}));
vi.mock('../../utils/siderMenuItems', () => ({ MDF_BOARD_PREFETCH_EVENT: 'mdf-board-prefetch' }));

import { PersistentMdfBoardHost } from './PersistentMdfBoardHost';

describe('PersistentMdfBoardHost', () => {
  let renderer: ReactTestRenderer;
  let mountWhenIdle: () => void;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      cancelIdleCallback: vi.fn(),
      requestIdleCallback: (callback: () => void) => { mountWhenIdle = callback; return 1; },
    });
  });

  afterEach(async () => {
    await act(async () => renderer.unmount());
    vi.unstubAllGlobals();
  });

  it('keeps the current screen shown while the hidden board is loading', async () => {
    const hidden = vi.fn();
    const Screen = () => {
      useLayoutEffect(() => hidden, []); // React runs the clean-up also when a boundary hides the screen
      return <p>screen</p>;
    };
    await act(async () => {
      renderer = create(
        <MemoryRouter initialEntries={['/orders']}>
          <Suspense fallback="route loading">
            <Screen />
            <PersistentMdfBoardHost fallback="board loading" />
          </Suspense>
        </MemoryRouter>,
      );
    });
    await act(async () => mountWhenIdle());
    const shown = () => JSON.stringify(renderer.toJSON());
    expect(shown()).toContain('board loading');
    expect(shown()).not.toContain('route loading');
    expect(hidden).not.toHaveBeenCalled();

    await act(async () => { board.loaded(); await vi.dynamicImportSettled(); });
    expect(shown()).toContain('hidden board');
    expect(hidden).not.toHaveBeenCalled();
  });
});
