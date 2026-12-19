import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { it, expect, vi } from 'vitest';
import type { SheetMotion } from '@shared/cad-motion';
import MotionDialog from './MotionDialog';

vi.mock('antd', () => ({ Modal: ({ children }: { children: React.ReactNode }) => children, Spin: () => null }));
it.each([false, true])(
  'keeps the file disabled until a complete preview is acknowledged, available=%s',
  (available) => {
    const data: SheetMotion = {
      material: 'МДФ',
      w: 200,
      h: 400,
      t: 16,
      safeZ: 10,
      parts: [{ x: 10, y: 10, w: 100, h: 200, label: 'Деталь' }],
      tools: [
        { slot: 8, length: 17, cam_diameter_mm: 4, physical_diameter_mm: 4, rpm: 18000, feed: 4000, plunge: 500 },
      ],
      passes: available
        ? [
            {
              points: [
                [8, 10],
                [8, 220],
              ],
              estimated: false,
              kind: 'outline',
              radius: 2,
              slot: 8,
              part: 0,
              depth: 16,
              line: 1,
            },
          ]
        : [],
      issues: available ? [] : [{ part: 0, index: null, other: null, warning: false, code: 'recipe' }],
      text: available ? 'G1 Z-16.0000 F500\r\n' : null,
    };
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    const ctx = new Proxy({}, { get: () => vi.fn() });
    let test!: ReactTestRenderer;
    try {
      act(() => {
        test = create(<MotionDialog value={data} onClose={() => {}} />, {
          createNodeMock: () => ({ getContext: () => ctx, parentElement: {} }),
        });
      });
      const footer = test.root.findByProps({ className: 'mo-foot' });
      const blocked = () => footer.findByType('button').props.disabled;
      expect(blocked()).toBe(true);
      const input = footer.findByType('input');
      expect(input.props.disabled).toBe(!available);
      if (available) {
        act(() => input.props.onChange({ target: { checked: true } }));
        expect(blocked()).toBe(false);
      } else {
        act(() => test.root.findByProps({ className: 'block' }).props.onClick());
        expect(blocked()).toBe(true);
      }
    } finally {
      act(() => test?.unmount());
      vi.unstubAllGlobals();
    }
  }
);
