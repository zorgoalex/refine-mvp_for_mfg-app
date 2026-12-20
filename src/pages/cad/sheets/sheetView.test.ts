import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const studio = readFileSync(join(__dirname, 'studio.js'), 'utf8');
const view = studio.slice(studio.indexOf('function chosenJobPart('), studio.indexOf('function goCad('));

const checks = studio.slice(studio.indexOf('function checkedForCut('), studio.indexOf('function reveal('));
const extend = studio.slice(studio.indexOf('function extendClick('), studio.indexOf('function selectPart('));
const marks = studio.slice(studio.indexOf('function setMarks('), studio.indexOf('function groupHeader('));
const clear = studio.slice(studio.indexOf('function clearPick('), studio.indexOf('function batchConfig('));

const release = studio.slice(studio.indexOf('canvas.onpointerup ='), studio.indexOf('function cancelMove('));
const row = studio.slice(studio.indexOf('function jobOrder('), studio.indexOf('function changeSelection('));
const selection = studio.slice(studio.indexOf('const selectionFor ='), studio.indexOf('const selectedGroups ='));

function field() {
  const page = { kind: 'sheet', items: [{ i: 0 }, { i: 1 }] };
  const book = { pages: [page], parts: [{}, {}] };
  const fields: Record<string, object> = { dlg: { open: false } };
  const db = { o: 0, docs: [{}, {}, {}] };
  const state = {
    workbench: true, viewEnabled: true, input: { readOnly: false }, listMode: false,
    db, orderCount: 2, book, pg: page, tab: 0, pick: 1, dock: 1, view: 2,
    pan: [21, 14], activePick: true, clickedPick: true, solo: false, large: false, drag: null,
    dragCard: null, pending: null, marked: new Set([1]), listSelection: new Set(['0:1:0']),
    canvas: {}, checkJob: vi.fn(),
    explicitMarks: null as Set<number> | null, jobPick: null as string | null, clickTime: 0, lastI: -1,
    expandIds: (ids: number[]) => ids,
    listRefs: [{ j: 0, p: page, n: 0 }], previousCAD: null, focusSheet: null, a: book.parts,
    deskOptions: null, document: { hasFocus: () => false, body: { classList: {
      add: vi.fn(), remove: vi.fn(), contains: () => false,
    } } },
    $: (id: string) => fields[id], real: (p: unknown) => p === page, activeBook: () => book,
    selectContext: vi.fn(), sync: vi.fn(), all: () => [0, 1], localKey: (i: number) => db.o + ':1:' + i,
    instance: (j: number, i: number) => j + ':1:' + i,
    sourceOf: (key: string) => Number(key.split(':')[0]),
    persist: vi.fn(), setOrder: (j: number) => { db.o = j; },
    cfg: vi.fn(), params: vi.fn(), clearTransfer: vi.fn(), hideMenu: vi.fn(), toast: vi.fn(),
    render: vi.fn(), reveal: vi.fn(), rememberPanel: vi.fn(), go: vi.fn(),
  };
  const api = runInNewContext(checks + extend + marks + clear + view + row + selection + release +
    ';({request: requestView, extendClick, clearPick, editChecks, checkedIds, toggleView, jobOrder, jobSelect, selectionFor, release:canvas.onpointerup})', state);
  return { fields, state, ...api };
}

it('restores the selected part, empty selection, inspector and viewport without re-opening or saving a sheet', () => {
  const { state, request } = field();
  for (let i = 1; i <= 10; i++) {
    request('toggle');
    expect(state.listMode).toBe(i % 2 === 1);
  }
  expect(state).toMatchObject({ pick: 1, dock: 1, view: 2, pan: [21, 14], clickedPick: true });
  expect([...state.marked]).toEqual([1]);
  expect([...state.listSelection]).toEqual(['0:1:0']);
  state.activePick = false;
  state.marked.clear();
  request('jobs');
  request('cad');
  expect(state.activePick).toBe(false);
  expect(state.marked.size).toBe(0);
  expect(state.go).not.toHaveBeenCalled();
  expect(state.rememberPanel).not.toHaveBeenCalled();
});

it('applies actual Jobs checkbox changes on return', () => {
  const { state, request } = field();
  request('jobs');
  state.listSelection.clear();
  request('cad');
  expect(state.marked.size).toBe(0);
});

it('ignores invalid and locked requests as well as unapplied edits, dialogs and transfers', () => {
  const { fields, state, request } = field();
  for (const bad of [false, null, 1, 'other', ['jobs']]) request(bad);
  for (const flag of ['viewEnabled', 'workbench'] as const) {
    state[flag] = false;
    request('jobs');
    state[flag] = true;
  }
  for (const flag of ['drag', 'dragCard', 'pending'] as const) {
    Object.assign(state, { [flag]: {} });
    request('toggle');
    state[flag] = null;
  }
  fields.dlg = { open: true };
  request('toggle');
  fields.dlg = { open: false };
  fields.mx = { defaultValue: '10', value: '12' };
  request('jobs');
  expect(state.render).not.toHaveBeenCalled();
  fields.mx = { defaultValue: '10', value: '10' };
  request('jobs');
  expect(state.listMode).toBe(true);
});

it.each([false, true])('includes the anchor in a Ctrl or Shift extension (add=%s) before F6', (add) => {
  const { state, request, extendClick } = field();
  state.marked.clear();
  state.listSelection.clear();
  extendClick(0, add);
  request('jobs');
  expect([...state.listSelection].sort()).toEqual(['0:1:0', '0:1:1']);
  expect([...state.marked].sort()).toEqual([0, 1]);
});

it('rejects the whole extension at the selection limit', () => {
  const { state, extendClick } = field();
  state.marked.clear();
  state.listSelection = new Set(Array.from({ length: 999 }, (_, i) => '1:1:' + i));
  extendClick(0, true);
  expect(state.marked.size).toBe(0);
  expect(state.listSelection.size).toBe(999);
  expect(state.rememberPanel).not.toHaveBeenCalled();
});

it('keeps checked instances when dismissing a group inspection and replaces only the local checks by marquee', () => {
  const { state, clearPick, editChecks, checkedIds } = field();
  state.listSelection = new Set(['0:1:0', '0:1:1', '1:2:0']);
  state.marked = new Set([0, 1]);
  clearPick();
  expect(checkedIds()).toEqual([0, 1]);
  expect(state.rememberPanel).not.toHaveBeenCalled();
  editChecks(state.all(), [1]);
  expect([...state.listSelection].sort()).toEqual(['0:1:1', '1:2:0']);
});

it('prefers the instance chosen on the miniature to the original active part', () => {
  const { state, request } = field();
  request('jobs');
  state.jobPick = '0:1:0';
  request('cad');
  expect(state.pick).toBe(0);
  expect(state.activePick).toBe(true);
});

it.each(['add', 'flip'])('ignores a modified blank pointer release without a marquee (%s)', (modifier) => {
  const { state, release } = field();
  state.marked.clear();
  Object.assign(state, { drag: { action: 'select', [modifier]: true, moved: false } });
  release({});
  expect([...state.listSelection]).toEqual(['0:1:0']);
  expect(state.rememberPanel).not.toHaveBeenCalled();
});

it('does not expand the Delete target when opening one checked part via its Jobs link', () => {
  const { state, request, toggleView, selectionFor } = field();
  state.go.mockImplementation(() => state.marked.clear());
  request('jobs');
  state.listSelection.add('0:1:1');
  toggleView(false, { j: 0, n: 0, i: 0 });
  expect(state.go).toHaveBeenCalledWith(0, 0);
  expect(selectionFor(0)).toEqual([0]);
  expect(state.listSelection.size).toBe(2);
});

it('uses the clicked Jobs checkbox as the active part, without selecting every check for deletion', () => {
  const { state, request, jobSelect, selectionFor } = field();
  state.listSelection.clear();
  request('jobs');
  jobSelect(0, true);
  state.listSelection.add('0:1:0');
  request('cad');
  expect(state.pick).toBe(0);
  expect(state.marked.size).toBe(0);
  expect(selectionFor(state.pick)).toEqual([0]);
});

it('keeps focus on the chosen instance when returning to another order or to a blank sheet', () => {
  const { state, request, jobOrder, jobSelect } = field();
  request('jobs');
  jobOrder(1);
  jobSelect(1, true);
  request('cad');
  expect(state.go).toHaveBeenLastCalledWith(-1, 1);
  request('jobs');
  state.listRefs[0].p.items.length = 0;
  state.previousCAD = null;
  jobSelect(1, true);
  request('cad');
  expect(state.go).toHaveBeenLastCalledWith(0, 1);
});

it.each([false, true])('restores only CAD manipulation targets in a refreshed copy (explicit=%s)', (explicit) => {
  const { state, selectionFor, clearPick } = field();
  const postMessage = vi.fn();
  const report = studio.slice(studio.indexOf('function reportView('), studio.indexOf('function render('));
  const restore = studio.slice(studio.indexOf('const restoredSelection ='), studio.indexOf('new ResizeObserver(() => draw()).observe(canvas)'));
  Object.assign(state, { port: { postMessage }, doc: { v: 1 }, input: { externalOrderList: true } });
  state.listSelection.add('0:1:1');
  state.marked = explicit ? new Set([0, 1]) : new Set();
  if (explicit) state.explicitMarks = state.marked;
  runInNewContext(report + ';reportView()', state);
  const { selection } = postMessage.mock.calls[0][0];
  expect(selection.ids).toEqual([0, 1]);
  Object.assign(state.input, { cadSelection: selection });
  state.marked = new Set();
  state.explicitMarks = null;
  runInNewContext(restore, state);
  expect(selectionFor(1)).toEqual(explicit ? [0, 1] : [1]);
  clearPick();
  expect(state.listSelection.size).toBe(explicit ? 0 : 2);
});

it('returns from a shared subset to the source order for a part outside that subset', () => {
  const { state, request, jobSelect } = field();
  const source = { parts: [{}, {}, {}], pages: [] };
  const shared = state.book;
  const keys = ['0:1:0', '1:1:0'];
  state.db.o = 2;
  shared.parts = keys.map((key) => ({ source: key }));
  state.activeBook = (j: number) => j === 2 ? shared : source;
  state.instance = (j: number, i: number) => j === 2 ? keys[i] : j + ':1:' + i;
  state.localKey = (i: number) => state.instance(state.db.o, i);
  state.selectContext.mockImplementation((j: number) => {
    state.db.o = j;
    state.book = state.activeBook(j);
  });
  state.listRefs[0].j = 2;
  state.pick = 0;
  request('jobs');
  jobSelect(2, true);
  request('cad');
  expect(state.db.o).toBe(0);
  expect(state.go).toHaveBeenLastCalledWith(-1, 2);
});

it('reports an explicit marquee selection on the first render, before a copy can be opened', () => {
  const { state, release } = field();
  const update = studio.slice(studio.indexOf('function updateSelected('), studio.indexOf('function saveSelection('));
  runInNewContext(update, state);
  Object.assign(state, { drag: { action: 'select', moved: true } });
  state.marked = new Set([0, 1]);
  state.render.mockImplementation(() => expect(state.explicitMarks).toBe(state.marked));
  release({});
  expect(state.render).toHaveBeenCalledOnce();
});

it.each([false, true])('follows the dragged instance onto a new shared sheet after a Jobs pick (copy=%s)', (copy) => {
  const { state, request, jobSelect } = field();
  const src = { ...state.listRefs[0], b: state.book };
  const page = { items: [{ i: 0 }] };
  const dst = { j: 1, n: 0, p: page, b: { pages: [page], parts: [{}] }, keys: ['1:1:0'] };
  const shared = { pages: [], parts: [] as string[], serial: 0 };
  Object.assign(state, {
    listRefs: [src, dst], sets: [{}, {}, {}], amount: vi.fn(), focusCard: vi.fn(),
    sameWorkingPart: () => false, addToSheet: (_p: unknown, items: unknown[]) => ({ items }),
    capacity: () => true, room: () => true, record: vi.fn(), transferredPart: (key: string) => key,
    sharedDoc: (parts: string[]) => { shared.parts = parts; return { vs: { 1: shared } }; },
    registerGroup: () => 2, activeBook: (j: number) => j === 2 ? shared : src.b,
    instance: (j: number, i: number) => j === 2 ? shared.parts[i] : j + ':1:' + i,
  });
  state.selectContext.mockImplementation((j: number) => { state.db.o = j; });
  const move = studio.slice(studio.indexOf('function attached('), studio.indexOf('function ghost('));
  const moveInList = runInNewContext(move + ';moveInList', state);
  request('jobs');
  jobSelect(0, true);
  moveInList(0, 1, 1, copy);
  expect(shared.parts).toEqual(['1:1:0', '0:1:1']);
  request('cad');
  expect(state.db.o).toBe(2);
  expect(state.go).toHaveBeenLastCalledWith(0, 1);
});
