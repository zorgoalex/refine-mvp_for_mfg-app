import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const studio = readFileSync(join(__dirname, 'studio.js'), 'utf8');
const handler = studio.slice(studio.indexOf('function applyOrderSelection('), studio.indexOf('function resetChoice('));

function editor() {
  const state = {
    input: { orderEntry: true }, orderCount: 1, db: { o: 0 }, doc: { v: 2 }, book: { parts: [{}, {}, {}] },
    pending: null, drag: null, dragCard: null, large: false, listMode: true, millFilters: { jobs: 'modern' },
    document: { body: { classList: { contains: () => false } } },
    $: () => ({ open: false, querySelector: () => null }),
    localKey: (i: number) => '0:2:' + i, listSelection: new Set<string>(), marked: new Set([2]),
    expandIds: () => [0, 1], toast: vi.fn(), checkJob: vi.fn(), render: vi.fn(), reveal: vi.fn(),
    toggleView(jobs: boolean) {
      if (!jobs) state.marked = new Set();
      state.listMode = jobs;
    },
    go() { state.marked.clear(); },
    selectPart() { state.marked = new Set([0, 1]); },
  };
  return { state, apply: runInNewContext(handler + ';applyOrderSelection', state) };
}

it('does not split a CAD group or resurrect CAD marks cleared in Jobs', () => {
  const { state, apply } = editor();
  apply({ mode: 'jobs', ids: [0], variant: 2 });
  expect(state.checkJob).not.toHaveBeenCalled();
  expect(state.millFilters.jobs).toBe('modern');
  apply({ mode: 'jobs', ids: [0, 1], variant: 2 });
  expect(state.checkJob).toHaveBeenCalledWith([0, 1], true);
  expect(state.millFilters.jobs).toBe('');
});

it('does not carry a focused group into the next F6 selection', () => {
  const { state, apply } = editor();
  apply({ mode: 'focus', ids: [1], variant: 2 });
  expect(state.listMode).toBe(false);
  expect([...state.marked]).toEqual([]);
  state.marked.add(2);
  apply({ mode: 'focus', ids: [1], variant: 2 });
  expect([...state.marked]).toEqual([2]);
  expect(state.listSelection.size).toBe(0);
});

it('reveals only the focused part and its collapsed group without writing the fold flag', () => {
  const helpers = studio.slice(studio.indexOf('function focusedOrderPart('), studio.indexOf('function clearOrderFocus('));
  const scope = { orderFocus: 1, pick: 1, activePick: true, listMode: false, tab: -1, memberIds: () => [0, 1] };
  const { focusedOrderPart, groupFolded } = runInNewContext(helpers + ';({focusedOrderPart, groupFolded})', scope);
  const group = { fold: true };
  expect(focusedOrderPart(1)).toBe(true);
  expect(focusedOrderPart(0)).toBe(false);
  expect(groupFolded(group)).toBe(false);
  expect(group.fold).toBe(true);
  scope.listMode = true;
  expect(groupFolded(group)).toBe(true);
});

it('collapses a temporarily expanded group on the first click', () => {
  const group = { id: 1, fold: true };
  const code = studio.slice(studio.indexOf('function foldGroup('), studio.indexOf('function chooseGroup('));
  const click = runInNewContext(code + ';foldGroup', { groupsOf: () => [group], tree: vi.fn(), persist: vi.fn() });
  click(1, false);
  expect(group.fold).toBe(true);
  click(1, true);
  expect(group.fold).toBe(false);
});
