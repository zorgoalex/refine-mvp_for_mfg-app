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
    listRefs: [{ j: 0, p: page, n: 0, keys: ['0:1:0', '0:1:1'] }], previousCAD: null, focusSheet: null, a: book.parts,
    sheetPage: (p?: typeof page) => p?.kind === 'sheet' || p?.kind === 'alt',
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

it('keeps unapplied coordinates on their original piece through click, click, dblclick', () => {
  const { fields, state } = field();
  const pieces = [{ i: 0, x: 800, y: 100 }, { i: 1, x: 100, y: 100 }];
  const focusPart = vi.fn();
  Object.assign(state, {
    usedAnywhere: () => true, onPage: (i: number) => pieces[i], focusPart,
    validSide: () => true, pagePositions: (ids: number[]) => ids.map(i => pieces[i]),
    limits: (os: typeof pieces) => os[0], roundMM: Math.round,
    moveOnSheet: (os: typeof pieces, i: number) => { pieces[i] = os[0]; },
  });
  const input = (value: string) => ({ value, defaultValue: '100', validity: { valid: true } });
  fields.mx = input('400');
  fields.my = input('100');
  const { rowPick, jump, moveXY } = runInNewContext(
    studio.slice(studio.indexOf('function rowPick('), studio.indexOf('function statusLine(')) +
    studio.slice(studio.indexOf('function shiftPieces('), studio.indexOf('function relative(')) +
    studio.slice(studio.indexOf('function moveXY('), studio.indexOf('Object.assign(paths', studio.indexOf('function moveXY('))) +
    ';({ rowPick, jump, moveXY })', state);
  rowPick(0, {});
  rowPick(0, {});
  jump(0);
  expect(state.pick).toBe(1);
  expect(focusPart).not.toHaveBeenCalled();
  moveXY();
  expect(pieces.map(p => p.x)).toEqual([800, 400]);
  fields.mx = input('100');
  jump(0);
  expect(focusPart).toHaveBeenCalledOnce();
});

it.each([
  ['set', 16, 11], ['sheet', 16, 11], ['sheet', 17, 11], ['sheet', 18, 11], ['sheet', 18, 19], ['sheet', 18, 20],
] as const)('keeps the number clear of both stripes on %s at %i × %i px', (where, u, h) => {
  const marks = studio.slice(studio.indexOf('let bazisMarks ='), studio.indexOf('function bazisTip('));
  const draw = studio.slice(studio.indexOf('let label = labels ? id(p)'), studio.indexOf('if (active || marked.has(i) || invalid)'));
  const secondPass = studio.slice(studio.indexOf('function outsideLabels('), studio.indexOf('function sheetViewport('));
  const overlap = studio.slice(studio.indexOf('function intersects('), studio.indexOf('function sheetCount('));
  const html = runInNewContext(marks + secondPass + overlap +
    'bazisMarks[9] = "used"; let html = ""; const outside = [];\n' + draw +
    ';html + outsideLabels(outside, [partBox], 320, 220)', {
    workbench: true, warning: '', p: { detailId: 9, milling: 'Модерн', w: 233, h: 184 }, x: 0, y: 0, u, h,
    labels: true, dims: true, small: false, used: false, active: false, angle: false, id: () => '4',
    clamp: (x: number, min: number, max: number) => Math.min(max, Math.max(min, x)),
    svgTxt: (_x: number, y: number, text: string) => '<text y="' + y + '">' + text + '</text>',
    placements: new Map([[0, [{}, {}]]]), localKey: (i: number) => i, i: 0, where, pg: null,
  });
  expect(html).toContain('data-mark="used"');
  expect(html).toContain('class="repeatMark"');
  expect(html.replace(/\s+/g, ' ')).toContain(`y="${h - 3}" width="${u}" height="3"`);
  expect(html).toMatch(/y="0"\s+width="14" height="3"/);
  if (where === 'set') expect(html).toContain('<text y="21">4</text>');
  else if (h === 11) expect(html).not.toContain('<text');
  else expect(html).toMatch(/<svg class="printlabel".*?>[\s\S]*?>4<\/text><\/svg>/);
});

it('switches the number between an inline label and its leader on a late Bazis response', () => {
  const marks = studio.slice(studio.indexOf('let bazisMarks ='), studio.indexOf('function tree('));
  const draw = studio.slice(studio.indexOf('let label = labels ? id(p)'), studio.indexOf('if (active || marked.has(i) || invalid)'));
  const secondPass = studio.slice(studio.indexOf('function outsideLabels('), studio.indexOf('function sheetViewport('));
  const overlap = studio.slice(studio.indexOf('function intersects('), studio.indexOf('function sheetCount('));
  const leader = { dataset: { br: '9', mark: 'pending' }, classList: { contains: (c: string) => c === 'partCallout' } };
  const { html, updateBazis } = runInNewContext(marks + secondPass + overlap +
    'bazisMarks[9] = "pending"; let html = ""; const outside = [];\n' + draw +
    ';({html:html + outsideLabels(outside, [partBox], 320, 220), updateBazis})', {
    workbench: true, warning: '', p: { detailId: 9, milling: 'Модерн', w: 400, h: 140 }, x: 80, y: 80, u: 40, h: 14,
    labels: true, dims: true, active: true, angle: false, id: () => '2.3', pick: 0,
    clamp: (x: number, min: number, max: number) => Math.min(max, Math.max(min, x)),
    svgTxt: (_x: number, _y: number, text: string) => '<text>' + text + '</text>',
    placements: new Map(), localKey: (i: number) => i, i: 0, where: 'sheet', pg: null,
    document: { querySelectorAll: (s: string) => s.includes('.partCallout[data-br]') ? [leader] : [] },
  });
  expect(html).toContain('class="brFallback"');
  expect(html).toContain('class="partCallout" data-br="9" data-mark="pending"');
  updateBazis({ 9: 'none' });
  expect(leader.dataset.mark).toBe('none');
  updateBazis({ 9: 'used' });
  expect(leader.dataset.mark).toBe('used');
});

it.each([true, false])('keeps labels inside adjacent rows in either paint order with dimensions %s', dims => {
  const marks = studio.slice(studio.indexOf('let bazisMarks ='), studio.indexOf('function bazisTip('));
  const draw = studio.slice(studio.indexOf('let label = labels ? id(p)'), studio.indexOf('if (active || marked.has(i) || invalid)'));
  const render = runInNewContext(marks + `
    bazisMarks[9] = "used";
    (function(i, y, h) {
      const p = { detailId: 9, milling: "Модерн", w: 180, h: h * 10, pos: i };
      let html = "";
      ${draw}
      return html;
    })`, {
    workbench: true, warning: '', x: 10, u: 18, where: 'sheet', pg: { kind: 'sheet' }, labels: true, dims, angle: false,
    active: false, outside: [],
    placements: new Map([[4, [{}, {}]], [5, [{}, {}]]]), localKey: (i: number) => i,
    clamp: (x: number, min: number, max: number) => Math.min(max, Math.max(min, x)),
    svgTxt: (_x: number, y: number, text: string) => '<text y="' + y + '">' + text + '</text>',
    id: (p: { pos: number }) => String(p.pos),
  });
  const upper = [4, 10, 12], lower = [5, 23, 18];
  for (const order of [[upper, lower], [lower, upper]]) {
    const sheet = order.map(args => render(...args)).join('');
    expect(sheet).not.toContain('>4</text>');
    expect(sheet).toContain('>5</text>');
    expect(sheet).toContain('y="27" width="18" height="10" overflow="hidden"');
  }
  const narrow = render(4, 10, 50);
  expect(narrow).toContain('>4</text>');
  expect(narrow).toContain('y="14" width="18" height="42" overflow="hidden"');
  expect(narrow).not.toContain('rotate(90)');
  expect(narrow).toMatch(/y="57"\s+width="18" height="3"/);
  expect(render(4, 10, 72)).toContain('rotate(90)');
  const freeOfBadges = render(6, 10, 12);
  expect(freeOfBadges).toContain('class="brFallback"');
  expect(freeOfBadges).toContain('>6</text>');
  expect(render(4, 10, 12)).not.toContain('class="brFallback"');
});

it('blocks the second click and dblclick if another source instance moved under the pointer', () => {
  const { state } = field();
  const guard = runInNewContext(studio.slice(studio.indexOf('let firstRowKey;'),
    studio.indexOf("$('tree').addEventListener('click'")) + ';guardRowClick', state);
  const click = (detail: number, row: number) => {
    const stopPropagation = vi.fn();
    guard({ detail, target: { closest: () => ({ dataset: { row } }) }, preventDefault: vi.fn(), stopPropagation });
    return stopPropagation;
  };
  expect(click(1, 1)).not.toHaveBeenCalled();
  expect(click(2, 0)).toHaveBeenCalled();
  expect(click(2, 0)).toHaveBeenCalled();
  state.db.o = 2;
  expect(click(2, 1)).toHaveBeenCalled();
  expect(click(1, 1)).not.toHaveBeenCalled();
  expect(click(2, 1)).not.toHaveBeenCalled();
});

it('draws group labels only in clear space above NewLine parts, keeping the dashed outline', () => {
  const group = { id: 2, parts: [{ i: 0 }, { i: 1 }] };
  const draw = (width: number, adjacent = false) => runInNewContext(
    studio.slice(studio.indexOf('function intersects('), studio.indexOf('function sheetCount(')) +
    studio.slice(studio.indexOf('function limits('), studio.indexOf('function shiftPieces(')) +
    studio.slice(studio.indexOf('function groupBoxes('), studio.indexOf('function floatSelection(')) +
    ';({ svg: extras(), hit: hitGroup })', {
      workbench: true, drag: null, groupsOf: () => [group], groupAt: (i: number) => i < 2 ? group : null,
      pointer: (point: number[]) => point,
      solo: false, ro: false, marked: new Set(), activePick: false, onPage: () => true, boxPos: { y: 0 },
      svgTxt: (_x: number, _y: number, label: string) => label,
      cache: [
        { i: 0, x: 10, y: 30, w: 16, h: 11 },
        { i: 1, x: 27, y: 30, w: width, h: 11 },
        { i: 2, x: 10, y: adjacent ? 16 : 0, w: 16, h: 11 },
      ],
    });
  const narrow = draw(16), open = draw(75), crowded = draw(75, true);
  expect(narrow.svg).toContain('class="gFrame"');
  expect(narrow.svg.match(/<rect /g)).toHaveLength(1);
  expect(open.svg).toContain('y="15" width="67" height="13"');
  expect(open.svg).toContain('Группа 2');
  expect(crowded.svg.match(/<rect /g)).toHaveLength(1);
  expect(narrow.hit([22, 21])).toBeUndefined();
  expect(crowded.hit([22, 21])).toBeUndefined();
  expect(open.hit([78, 21])).toBeUndefined();
  expect(open.hit([22, 21])).toBe(0);

  const { state, release } = field();
  state.listSelection = new Set(['0:1:2']);
  state.marked = state.explicitMarks = new Set([2]);
  const selectPart = vi.fn();
  Object.assign(state, {
    hitGroup: () => open.hit([22, 21]), pointer: () => [22, 21], mode: 'pick', groupAt: () => group, selectPart,
    expandIds: () => [0, 1], cache: [], pagePositions: () => [], canvas: { setPointerCapture: vi.fn() },
    showAllSheets: false, groupsOf: () => [group],
  });
  Object.assign(state.db, { presets: [], docs: [{ v: 1, vs: [{}, { ...state.book, cfg: {} }] }] });
  const { press, draft } = runInNewContext(
    studio.slice(studio.indexOf('function draft('), studio.indexOf('function originalFromOrder(')) +
    studio.slice(studio.indexOf('canvas.onpointerdown ='), studio.indexOf('canvas.onpointermove =')) +
    ';({ press: canvas.onpointerdown, draft })', state);
  const before = draft().checked;
  const event = { isPrimary: true, button: 0, target: { closest: () => null }, preventDefault: vi.fn() };
  press(event);
  release(event);
  expect(selectPart).toHaveBeenCalledWith(0, true);
  expect([...state.listSelection]).toEqual(['0:1:2']);
  expect(draft().checked).toEqual(before);
  expect(state.rememberPanel).not.toHaveBeenCalled();
});

it.each([0, 2])('guards row clicks and maps an off-page placement to its local index in book %i', j => {
  const { fields, state } = field();
  const i = j === 0 ? 0 : 1;
  const ref = { j, n: 1, p: { items: [{ i }] }, keys: ['0:1:0'] };
  Object.assign(state, { onPage: () => false, usedAnywhere: () => true, assignments: () => [ref] });
  const click = runInNewContext(studio.slice(studio.indexOf('function rowPick('), studio.indexOf('function statusLine(')) +
    studio.slice(studio.indexOf('function openSheet('), studio.indexOf('function rememberPanel(')) + ';rowPick', state);
  state.pending = { w: 2300 };
  click(0, {});
  expect(state.go).not.toHaveBeenCalled();
  state.pending = null;
  fields.my = { value: '170', defaultValue: '11' };
  click(0, {});
  expect(state.pick).toBe(1);
  expect([...state.marked]).toEqual([1]);
  expect(state.go).not.toHaveBeenCalled();
  expect(state.selectContext).not.toHaveBeenCalled();
  delete fields.my;
  click(0, {});
  if (j === 2) {
    expect(state.selectContext).toHaveBeenCalledWith(2);
    expect(state.go).toHaveBeenCalledWith(1, i);
  } else {
    expect(state.go).toHaveBeenCalledWith(1, i, true);
  }
});

it('returns a free Jobs choice to its own order after repacking another order', () => {
  const { state, request, jobSelect, selectionFor } = field();
  request('jobs');
  state.previousCAD = null;
  state.listRefs[0].j = 1;
  state.listRefs[0].keys = ['1:1:0', '1:1:1'];
  state.focusSheet = state.listRefs[0].p;
  state.go.mockImplementation(() => state.marked.clear());
  jobSelect(0, true);
  request('cad');
  expect(state.selectContext).toHaveBeenLastCalledWith(0);
  expect(state.go).toHaveBeenLastCalledWith(-1, 0);
  expect(selectionFor(0)).toEqual([0]);
});

it('dismisses the repeat popup without deleting explicit checks or writing a draft', () => {
  const { fields, state } = field();
  fields.popup = { hidden: false, querySelector: () => ({}) };
  state.marked = state.explicitMarks = new Set([0, 1]);
  state.listSelection.add('0:1:1');
  let handler!: (e: object) => void;
  Object.assign(state.document, { addEventListener: (_: string, fn: typeof handler) => { handler = fn; } });
  Object.assign(state, { sheetExpanded: false, panelDrag: null });
  const start = studio.indexOf("document.addEventListener('keydown', (e) =>");
  runInNewContext(studio.slice(start, studio.indexOf('const compact =', start)), state);
  const preventDefault = vi.fn();
  handler({ key: 'Escape', code: 'Escape', preventDefault, target: { matches: () => false, closest: () => null } });
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(state.hideMenu).toHaveBeenCalledOnce();
  expect([...state.listSelection]).toEqual(['0:1:0', '0:1:1']);
  expect(state.rememberPanel).not.toHaveBeenCalled();
  expect(state.persist).not.toHaveBeenCalled();
});

it('keeps unsent sheet options and coordinates before following a repeat from CAD', () => {
  const { fields, state } = field();
  const open = runInNewContext(studio.slice(studio.indexOf('function openSheet('),
    studio.indexOf('function jumpToAssigned(')) + ';openSheet', state);
  state.pending = { w: 2300 };
  open(2, 1, 0);
  expect(state.go).not.toHaveBeenCalled();
  state.pending = null;
  fields.mx = { value: '173', defaultValue: '11' };
  open(2, 1, 0);
  expect(state.go).not.toHaveBeenCalled();
  expect(state.selectContext).not.toHaveBeenCalled();
  fields.mx = { value: '11', defaultValue: '11' };
  open(2, 1, 0);
  expect(state.selectContext).toHaveBeenCalledWith(2);
  expect(state.go).toHaveBeenCalledWith(1, 0);
});

it.each([0, 2])('opens the actual sheet in book %i when F6 would hide the explicit Jobs choice', (j) => {
  const { state, request, jobSelect } = field();
  state.pg.items.pop();
  state.listRefs[0].keys.pop();
  const i = j === 0 ? 1 : 0;
  state.listRefs.push({ j, n: 1, p: { kind: 'sheet', items: [{ i }] }, keys: ['0:1:1'] });
  request('jobs');
  jobSelect(1, true);
  request('cad');
  expect(state.selectContext).toHaveBeenLastCalledWith(j);
  expect(state.go).toHaveBeenLastCalledWith(1, i);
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
  // The blank sheet belongs to the order just selected, not to the previous order.
  state.listRefs[0].j = 1;
  state.listRefs[0].p.items.length = 0;
  state.listRefs[0].keys.length = 0;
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

it.each([false, true])('clears a focused search on the first Esc and exits on the second, jobs %s', listMode => {
  const { fields, state } = field();
  const postMessage = vi.fn(), cancelMove = vi.fn();
  fields.popup = { hidden: true };
  const search = { type: 'search', value: 'Модерн', dispatchEvent: vi.fn(), matches: () => false };
  Object.assign(state.document, { hasFocus: () => true, activeElement: search });
  Object.assign(state, {
    port: { postMessage }, spin: null, wide: false, panelDrag: null, listMode, jobOptionsOpen: false,
    sheetExpanded: true, viewportToken: 7, cancelMove, drag: { moved: true }, Event,
  });
  const escape = runInNewContext(studio.slice(studio.indexOf('function escapeViewport('),
    studio.indexOf('if (input.externalOrderList) {', studio.indexOf('function escapeViewport('))) + ';escapeViewport', state);
  escape();
  expect(cancelMove).toHaveBeenCalledOnce();
  expect(search.value).toBe('Модерн');
  state.drag = null;
  escape();
  expect(search.value).toBe('');
  expect(search.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'input', bubbles: true }));
  expect(postMessage).not.toHaveBeenCalled();
  escape();
  expect(postMessage).toHaveBeenCalledWith({ type: 'exitExpanded', token: 7 });
});

it('cancels the ongoing gesture before requesting exit and leaves temporary focus and Jobs marks intact', () => {
  const { fields, state } = field();
  const postMessage = vi.fn();
  const cancelMove = vi.fn();
  fields.popup = { hidden: true };
  state.explicitMarks = state.marked;
  Object.assign(state, {
    port: { postMessage }, spin: null, wide: false, panelDrag: null, orderFocus: 1,
    sheetExpanded: true, viewportToken: 7, cancelMove, drag: { marquee: true }, viewEnabled: false,
  });
  const escape = runInNewContext(studio.slice(studio.indexOf('function escapeViewport('),
    studio.indexOf('if (input.externalOrderList) {', studio.indexOf('function escapeViewport('))) + ';escapeViewport', state);
  escape();
  expect(cancelMove).toHaveBeenCalledOnce();
  Object.assign(state, { drag: null, dragCard: { rows: true } });
  escape();
  expect(state.clearTransfer).toHaveBeenCalledOnce();
  expect(state.dragCard).toBeNull();
  escape();
  expect(postMessage).not.toHaveBeenCalled();
  Object.assign(state, { pending: { w: 2300 }, viewEnabled: true });
  escape();
  expect(state.toast).toHaveBeenCalledOnce();
  expect(postMessage).not.toHaveBeenCalled();
  state.pending = null;
  escape();
  expect(postMessage).toHaveBeenCalledWith({ type: 'exitExpanded', token: 7 });
  expect(state).toMatchObject({ orderFocus: 1, pick: 1, activePick: true, view: 2, pan: [21, 14] });
  expect([...state.listSelection]).toEqual(['0:1:0']);
  expect(state.explicitMarks).toBe(state.marked);
  expect([...state.marked]).toEqual([1]);
  expect(state.persist).not.toHaveBeenCalled();
});
