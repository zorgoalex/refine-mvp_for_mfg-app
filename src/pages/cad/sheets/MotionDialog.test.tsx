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
    const fillText = vi.fn(),
      strokeRect = vi.fn();
    const ctx = new Proxy(
      {},
      {
        get: (_, key) =>
          key === 'strokeRect'
            ? strokeRect
            : key === 'fillText'
            ? fillText
            : key === 'measureText'
            ? () => ({ width: 30 })
            : vi.fn(),
      }
    );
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
      const preview = {
        ...data,
        sheetLabel: 'Раскрой 2',
        parts: [{ ...data.parts[0], label: '02.2' }],
        issues: available
          ? [
              { code: 'corners' as const, warning: true, part: 0, index: null, other: null },
              { code: 'zones' as const, warning: true, part: 0, index: 0, other: null },
            ]
          : [{ code: 'post' as const, warning: false, part: 0, index: null, other: null }],
      };
      act(() => test.update(<MotionDialog value={preview} onClose={() => {}} />));
      expect(fillText).toHaveBeenLastCalledWith('02.2', 0, 0, 30);
      const issues = test.root.findByProps({ className: 'mo-list' }).findAllByType('button');
      expect(issues[0].findByType('b').children.join('')).toBe(available ? '02.2' : 'Лист · Раскрой 2');
      act(() => issues[0].props.onClick());
      expect(JSON.stringify(test.toJSON())).not.toContain('Проход ');
      const button = (text: string) => test.root.findAllByType('button').find((b) => b.children[0] === text)!;
      expect(button('Пуск').props.disabled).toBe(!available);
      if (available) {
        act(() => issues[1].props.onClick());
        expect(JSON.stringify(test.toJSON())).toContain('Проход ');
        act(() => issues[0].props.onClick());
        act(() => button('G-код · LNC').props.onClick());
        expect(test.root.findByProps({ className: 'mo-current' })).toBeDefined();
        act(() => button('Проверки · ').props.onClick());
        const pair = {
          ...preview,
          parts: [...preview.parts, { x: 120, y: 30, w: 12, h: 150, label: '02.1' }],
          tools: [...data.tools, { ...data.tools[0], slot: 2 }],
          passes: [...data.passes, { ...data.passes[0], part: 1, slot: 2 }],
          issues: [{ code: 'zones' as const, warning: true, part: 1, other: 0, index: 1 }],
        };
        act(() => test.update(<MotionDialog value={pair} onClose={() => {}} />));
        strokeRect.mockClear();
        const issue = test.root.findByProps({ className: 'mo-list' }).findByType('button');
        expect(issue.findByType('b').children.join('')).toBe('02.1 ↔ 02.2 · T2');
        act(() => issue.props.onClick());
        expect(test.root.findByProps({ 'aria-label': 'Номер прохода' }).props.value).toBe(2);
        // Sheet frame, two base rectangles, then a second outline for each member.
        expect(strokeRect.mock.calls).toEqual([
          [0, 0, 200, 400],
          [10, 10, 100, 200],
          [120, 30, 12, 150],
          [10, 10, 100, 200],
          [120, 30, 12, 150],
        ]);
      } else {
        expect(blocked()).toBe(true);
      }
    } finally {
      act(() => test?.unmount());
      vi.unstubAllGlobals();
    }
  }
);
