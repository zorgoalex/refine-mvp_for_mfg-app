'use strict';
const paths = {
  layers: 'M3 7l9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5',
  tool: 'M8 3h8v9l2 2v3a6 6 0 0 1-12 0v-3l2-2zM8 11h8M8 16l7-3m-6 7 8-4',
  link: 'M9 15l6-6M10 6l2-2a5 5 0 0 1 8 8l-3 3m-3 3-2 2a5 5 0 0 1-8-8l3-3',
  gear: 'M4 5h16M4 12h16M4 19h16M9 3v4M16 10v4M7 17v4',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6',
  plus: 'M4 12h16M12 4v16',
  minus: 'M4 12h16',
  x: 'M5 5l14 14M19 5L5 19',
  save: 'M4 3h12l4 4v14H4zM8 3v6h7V3M8 20v-7h8v7',
  history: 'M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v5l4 2',
  ok: 'M4 12l5 5 11-11',
  check: 'M21 12a9 9 0 1 1-9-9q2 0 4 1M8 11l4 4 9-10',
  ruler: 'M3 15L15 3l6 6L9 21zM7 11l3 3M11 7l2 2M15 3l3 3',
  fit: 'M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6',
  undo: 'M9 5l-6 6 6 6M3 11h12a6 6 0 0 1 6 6v2',
  redo: 'M15 5l6 6-6 6M21 11H9a6 6 0 0 0-6 6v2',
  wood: 'M3 4h18v16H3zM8 4q-3 5 0 16M14 4q3 10-1 16M18 4q-2 4 0 16',
  pen: 'M4 16L17 3l4 4-13 13-5 1zM14 6l4 4',
  dup: 'M9 9h12v12H9zM5 15H3V3h12v2',
  grid: 'M4 4h16v16H4zM4 12h16M12 4v16',
  up: 'M5 15l7-7 7 7',
  down: 'M5 9l7 7 7-7',
  trash: 'M3 6h18M10 3h4M6 6l1 15h10l1-15M10 10v7m4-7v7',
  eye: 'M2 12Q12 -3 22 12 12 27 2 12M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
};
function ic(k) {
  return `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`;
}

Object.assign(paths, {
  right: 'M9 5l7 7-7 7',
  left: 'M15 5l-7 7 7 7',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  paper: 'M5 3h10l4 4v14H5zM14 3v6h5M9 13h6M9 17h5',
  alert: 'M10 4 2 19q-1 2 2 2h16q3 0 2-2L14 4q-2-3-4 0ZM12 10v4m0 3v.2',
  cursor: 'M4 3l16 10-7 1-4 7z',
  hand: 'M7 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7q0 7-6 7h-1q-3 0-5-3l-4-7q0-3 4 0Z',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  switcher: 'M4 8h16l-4-4M20 16H4l4 4',
  list: 'M8 5h13M8 12h13M8 19h13M3 5h1m-1 7h1m-1 7h1',
});
const $ = (id) => document.getElementById(id),
  copy = (x) => JSON.parse(JSON.stringify(x)),
  esc = (x) => String(x).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'),
  clamp = (n, a, b) => Math.max(a, Math.min(n, b)),
  nn = (n) => String(n).padStart(2, '0');
document.querySelectorAll('[data-ic]').forEach((x) => (x.innerHTML = ic(x.dataset.ic)));
const btn = (k, label, fn, active = false, disabled = false) =>
  `<button class="icon ${active ? 'sel' : ''}" title="${label}" aria-label="${label}" onclick="${fn}" ${
    disabled ? 'disabled' : ''
  }>${ic(k)}</button>`;
const recipes = [
  ['Модерн', 'Без фрезеровки'],
  ['Неоклассика', 'Выборка', 55, 35, 85],
  ['Витрина', 'Четыре проёма', 50, 40, 65],
  ['Мелкая лапша', 'Вертикальные пазы'],
  ['Квадро', 'Двойная рамка', 44, 25, 60],
  ['Крупная лапша', 'Вертикальные пазы'],
  ['По эскизу', 'Нужно уточнить'],
  ['Из заказа', 'По данным ERP'],
];
function recipe(k) {
  return { k, m: recipes[k][2] || 0 };
}
function posLabel(p, parts, encode = esc) {
  const number = positionNumber(p) + (p.n > 1 ? '.' + p.i : '');
  if (!p.source || !workbench) return number;
  const [j, v, i] = p.source.split(':');
  const collision = (parts ?? book.parts).some(q =>
    q.source && q.source !== p.source && q.source.startsWith(j + ':') && q.source.endsWith(':' + i));
  if (!collision) return number;
  const variants = db.docs[j].vs;
  const title = variants[v]?.title;
  if (!title) return number + ' · —';
  const repeated = variants.some((b, n) => n && n !== +v && b.title === title);
  return number + ' · ' + (repeated ? 'Вариант ' + v + ' · ' : '') + encode(title);
}
function positionNumber(p) {
  return workbench ? String(p.pos) : nn(p.pos);
}
const id = (p, parts) => (p.origin ? p.origin + '/' : '') + posLabel(p, Array.isArray(parts) ? parts : undefined),
  name = (p) => (p.k === 7 ? p.milling : recipes[p.k][0]),
  size = (p) => p.w + ' × ' + p.h,
  same = (x, y) => x.k === y.k && x.m === y.m && equalFinish(x, y),
  diff = (i) => !same(a[i], original[i]),
  siblings = (p) => a.filter((x) => x.detailId === p.detailId);
// Text nodes and dialogs which escape their own title need the original characters.
function textId(p, parts) {
  if (!p.source || !workbench) return id(p, parts);
  const order = input.orders[sourceOf(p.source)];
  return order.name + '/' + posLabel(p, parts, String);
}
function drawing(p) {
  return p.k === 7 ? input.drawings?.[p.row] : undefined;
}
function drawingLabel(p) {
  const info = drawing(p);
  return info && (info.kind === 'assigned' || info.kind === 'plain' || geometryByRow[p.row]) ? esc(info.label) : '';
}
function issue(p) {
  if (p.k === 7 && drawing(p)?.kind !== 'plain' && !geometryByRow[p.row])
    return drawing(p)?.kind === 'unknown'
      ? 'Нет привязки CAD. Показаны габариты.'
      : 'Эскиз CAD недоступен. Показаны габариты.';
  if (drawing(p)?.kind === 'example') return drawingLabel(p) + '. Проверьте вариант у технолога.';
  if (p.k === 6) return 'В заказе указан эскиз. Уточните рисунок или выберите согласованный шаблон.';
  if (p.k === 2 && Math.min(p.w, p.h) < p.m * 2 + 155) return 'Мало места для проёмов. Выберите другую фрезеровку.';
  if ([1, 4].includes(p.k) && Math.min(p.w, p.h) < 2 * p.m + 52)
    return 'Недостаточно места для рамки. Уменьшите поле или смените шаблон.';
  return '';
}
const errors = () => a.filter(issue),
  changes = () => a.filter((p, i) => diff(i)),
  mark = (p) => (issue(p) ? 'alert' : diff(a.indexOf(p)) ? 'changed' : ''),
  dot = (p) =>
    `<i title="${issue(p) ? 'Уточнить' : diff(a.indexOf(p)) ? 'Изменено' : 'По заказу'}" class="dot ${mark(p)}"></i>`;
function toast(t) {
  $('msg').textContent = t;
  clearTimeout(timer);
  timer = setTimeout(() => ($('msg').textContent = ''), 2900);
}
function show(title, body, action = '') {
  let d = $('dlg');
  d.innerHTML = `<div class="dlghead"><h2 class="grow">${esc(title)}</h2>${btn(
    'x',
    'Закрыть',
    'closeDlg()'
  )}</div><div class="body">${body}</div>${
    action ? `<div class="actions"><button onclick="closeDlg()">Отмена</button>${action}</div>` : ''
  }`;
  if (!d.open) d.showModal();
  d.scrollTop = 0;
}
function closeDlg() {
  $('dlg').close();
}
function orders() {
  show(
    'Выбрать заказ',
    `<label class="field">${ic(
      'search'
    )}<input type="search" placeholder="Номер или название заказа" oninput="document.querySelectorAll('.orderitem').forEach(el=>el.hidden=!el.textContent.toLowerCase().includes(this.value.toLowerCase()))"></label><div class="stack">${sets
      .map(
        (x, i) =>
          `<div class="orderitem"><button class="recipe ${db.o === i ? 'sel' : ''}" onclick="switchOrder(${i})">${ic(
            'layers'
          )}<span class="grow">№ ${x.num} · ${x.name}<small>${x.mat}</small></span>${ic('right')}</button></div>`
      )
      .join('')}</div><small>Состав проекта фиксируется при его создании.</small>`
  );
}
function cloneDlg() {
  show(
    'Новый рабочий вариант',
    `<label class="stack">Название<input id="newname" value="Вариант ${
      doc.vs.length
    }" maxlength="25"></label><label class="stack">Скопировать из<select id="source">${doc.vs
      .map((x, i) => `<option value="${i}" ${(ro ? 0 : doc.v) === i ? 'selected' : ''}>${esc(x.title)}</option>`)
      .join(
        ''
      )}</select></label><div class="hint">Изменения затронут только новый вариант.</div><p class="flag" id="err"></p>`,
    '<button class="primary" onclick="cloneVariant()">Создать вариант</button>'
  );
  $('newname').select();
}
function defs() {
  let sage = db.o === 1,
    base = sage ? '#adc0af' : '#e9cda6',
    light = sage ? '#e4f0e2' : '#fff0d6',
    dark = sage ? '#536e60' : '#8c623f';
  return `<defs>${surfaceDefs()}<linearGradient id="oak" x2="1" y2=".23"><stop stop-color="${light}"/><stop offset=".44" stop-color="${base}"/><stop offset="1" stop-color="${
    sage ? '#94ac9a' : '#dcb889'
  }"/></linearGradient><linearGradient id="channel"><stop stop-color="${dark}"/><stop offset=".32" stop-color="${
    sage ? '#7b9783' : '#b59169'
  }"/><stop offset=".79" stop-color="${base}"/><stop offset="1" stop-color="${light}"/></linearGradient><linearGradient id="shade" x2=".28" y2="1"><stop stop-color="${dark}"/><stop offset=".45" stop-color="${
    sage ? '#8aa092' : '#b9956c'
  }"/><stop offset="1" stop-color="${light}"/></linearGradient><linearGradient id="glass" x2=".67" y2="1"><stop stop-color="#93b0bd"/><stop offset=".39" stop-color="#e7f2f4"/><stop offset=".4" stop-color="#f8ffff"/><stop offset=".52" stop-color="#f8ffff"/><stop offset=".53" stop-color="#d4e4e9"/><stop offset="1" stop-color="#aec8d2"/></linearGradient>
 <pattern id="grain" width="216" height="760" patternUnits="userSpaceOnUse">${
   sage
     ? ''
     : Array.from(
         { length: 48 },
         (_, j) =>
           `<path d="M${j * 4.5} 0 q${Math.sin(j * 0.52) * 14} 100 0 230 t0 260 t0 270" stroke="#996331" opacity="${
             0.05 + (j % 4) * 0.03
           }" stroke-width="${1 + (j % 2)}" fill="none"/>`
       ).join('')
 }</pattern>
 <pattern id="missing" width="50" height="50" patternUnits="userSpaceOnUse"><rect width="50" height="50" fill="#fff9ee"/><path d="M0 50L50 0" stroke="#e9cfa6" stroke-width="2"/></pattern></defs>`;
}
function front(p, wire = false) {
  let { w, h, k, m } = p,
    mid = tone(finish(p).color, 0.61),
    ink = wire ? '#2571b4' : mid;
  const box = (x, y, u, t, fill, stroke = 'none', sw = 1, r = 0) =>
    `<rect x="${x}" y="${y}" width="${Math.max(0, u)}" height="${Math.max(
      0,
      t
    )}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
  let html = box(0, 0, w, h, k === 6 ? 'url(#missing)' : wire ? 'white' : 'url(#oak)', k === 6 ? 'none' : ink, 3);
  if (k === 6) return html;
  if (!wire) html += box(0, 0, w, h, 'url(#grain)') + box(4, 4, w - 8, h - 8, 'none', '#ffffff80', 4);
  const frame = (d, b) => box(d, d, w - d * 2, h - d * 2, 'none', wire ? ink : 'url(#shade)', wire ? 4 : b, 9);
  if (k === 1 || k === 4) {
    html += frame(m, k === 1 ? 24 : 12);
    if (k === 1 && !wire) {
      html +=
        box(m + 11, m + 11, w - m * 2 - 22, h - m * 2 - 22, '#67421a0e', mid, 2, 4) +
        box(m + 15, m + 15, w - m * 2 - 30, h - m * 2 - 30, 'none', '#ffffff70', 4, 4);
      for (let x of [0, w])
        for (let y of [0, h])
          html += `<path d="M${x} ${y}l${x ? -m : m} ${y ? -m : m}" stroke="${mid}" opacity=".55" stroke-width="2"/>`;
    }
    if (k === 4) html += frame(m + 15, 7);
  } else if (k === 2) {
    let u = (w - 2 * m - 30) / 2,
      t = (h - 2 * m - 30) / 2;
    for (let i = 0; i < 2; i++)
      for (let j = 0; j < 2; j++) {
        let x = m + i * (u + 30),
          y = m + j * (t + 30);
        if (!wire) html += box(x - 5, y - 5, u + 10, t + 10, 'none', 'url(#shade)', 11, 7);
        html += box(x, y, u, t, wire ? 'none' : 'url(#glass)', ink, 3, 5);
      }
  } else if (k === 3 || k === 5) {
    let n = Math.max(2, Math.round((w - 36) / (k === 3 ? 19 : 36))),
      g = k === 3 ? 12 : 24;
    for (let i = 0; i <= n; i++) {
      let x = 18 + ((w - 36) * i) / n;
      html += box(x - (wire ? 1.5 : g / 2), 1, wire ? 3 : g, h - 2, wire ? ink : 'url(#channel)');
    }
  }
  return html.replace(/url\(#(oak|grain|channel|shade)\)/g, (_, n) => 'url(#' + n + token(p) + ')');
}
function thumb(p) {
  if (p.k === 7) {
    return `<svg class="thumb" aria-hidden="true" viewBox="-4 -4 ${p.w + 8} ${p.h + 8}">${front(
      p
    )}<g fill="none" stroke="#0f5495" stroke-width="${Math.min(5, Math.max(p.w, p.h) / 120)}">${scheme(
      p,
      p.w,
      p.h,
      true
    )}</g></svg>`;
  }
  let w = 440,
    h = 620;
  return `<svg class="thumb" aria-hidden="true" viewBox="-4 -4 448 628">${front({ ...p, w, h })}</svg>`;
}
function catalog() {
  if (ro) return;
  let p = a[pick];
  show(
    'Фрезеровка · деталь ' + textId(p),
    `<p class="hint">Эскиз для сравнения. Эти примеры не меняют фрезеровку в заказе и не передаются в производство.</p><div class="catalog">${recipes
      .slice(0, 6)
      .map(([title, type], k) => {
        let b = { ...p, ...recipe(k) },
          bad = issue(b);
        return `<button class="choice ${p.k === k ? 'sel' : ''}" onclick="assign(${k})" ${bad ? 'disabled' : ''} title="${
          bad || type
        }">${thumb(b)}<strong>${title}</strong><small>${bad ? 'Малая высота' : type}</small></button>`;
      })
      .join('')}</div><div class="note">Выбор применяется к экземпляру ${id(
      p
    )}. Для других деталей этой позиции есть отдельная команда. Настройки инструмента задаёт технолог.</div>`
  );
}
function assign(k) {
  closeDlg();
  change(() => Object.assign(a[pick], recipe(k)));
  dock = 0;
  inspector();
}
function resetOne(i) {
  change(() => (a[i] = copy(original[i])));
}
function allDlg() {
  let p = a[pick],
    rest = siblings(p).filter((x) => !same(x, p));
  show(
    'Применить ко всей позиции ' + positionNumber(p) + '?',
    `<div class="recipe row">${thumb(p)}<div><b>${name(p)}</b><small>${size(p)} мм${
      p.m ? ' · поле ' + p.m + ' мм' : ''
    }</small></div></div><p>Изменятся экземпляры ${rest
      .map(id)
      .join(', ')}. Их фрезеровка, толщина и отделка будут заменены параметрами детали ${id(
      p
    )}.</p><p class="hint">Вариант «${esc(v.title)}». Исходный заказ сохранится без изменений.</p>`,
    '<button class="primary" onclick="applyAll()">Применить</button>'
  );
}
function applyAll() {
  let p = a[pick];
  closeDlg();
  change(() => siblings(p).forEach((x) => Object.assign(x, { k: p.k, m: p.m, surface: copy(finish(p)) }))) &&
    toast('Обновлена позиция ' + positionNumber(p));
}
function setMargin(val) {
  let p = a[pick],
    r = recipes[p.k];
  if (!Number.isInteger(val) || val < r[3] || val > r[4]) {
    toast('Поле от ' + r[3] + ' до ' + r[4] + ' мм, целое число');
    inspector();
    return;
  }
  change(() => (p.m = val));
}
function preview(val) {
  $('margin').value = val;
  draw(+val);
}
function details(p) {
  return name(p) + (p.m ? ' · ' + p.m + ' мм' : '') + ' · ' + finish(p).t + ' мм · ' + filmLabel(p);
}
const clearanceCache = new WeakMap();
const riskInk = { edge:'#ad5800', stock:'#c61720', zones:'#7136ae' };
const cutMm = v => (Math.ceil(v*100-1e-7)/100).toLocaleString('ru-RU')+' мм';
function clearanceText(e,parts,preview=false) {
  function tool(c) {
    if (c.quality==='area') return 'граница выборки';
    return (c.slot?'T'+nn(c.slot):'фреза')+' · сечение Ø'+cutMm(c.radius*2)+' · глубина '+cutMm(c.depth);
  }
  const who='№ '+id(parts[e.i],parts)+' · '+tool(e.cut);
  if (e.kind==='edge') {
    const over=e.side+' на '+cutMm(e.amount);
    if (preview) return who+'. Выход за деталь '+over+'. Оставьте место для прохода при раскладке.';
    return who+'. Выход за лист '+over+'. Возможен контакт с оснасткой. Проверьте крепления и допустимость вылета. Если выход не предусмотрен, увеличьте отступ от края или измените раскладку.';
  }
  const target='№ '+id(parts[e.j],parts);
  const detail=e.kind==='stock' ? 'Затронута заготовка '+target : 'Пересечение проходов с '+target+' ('+tool(e.other)+')';
  const advice=e.grouped?'Проверьте положение группы. Для изменения внутреннего зазора разгруппируйте детали.':e.target==null?'Измените раскладку или разнесите детали по листам.':
    'Попробуйте сдвинуть № '+id(parts[e.target],parts)+' '+e.dir+' на '+cutMm(e.move+0.01)+' или разнести детали по листам.';
  return who+'. '+detail+'. '+advice+' Проверьте остальные зазоры.';
}

function sheetClearance(page,parts,items=page.items) {
  const key=JSON.stringify([input.workbench,page.w,page.h,page.g,page.b,page.right,page.top,page.bottom,items.map(o=>{
    const p=parts[o.i];
    return [o.i,o.x,o.y,o.w,o.h,o.r,o.gid,p.k,p.row,p.h,p.thickness,finish(p).t];
  })]);
  const cached=clearanceCache.get(page);
  if (cached?.key===key && cached.parts===parts) return cached;
  const r=cutterClearance(page,items,parts,input.drawings,geometryByRow);
  const tips=new Map();
  function tip(i,text) {
    if (!tips.has(i)) tips.set(i,[]);
    if (tips.get(i).length<8) tips.get(i).push(text);
  }
  const events=[...r.events.values()].sort((a,b)=>Number(b.kind==='stock')-Number(a.kind==='stock'));
  for (const e of events) {
    e.text=clearanceText(e,parts);
    tip(e.i,e.text);
    if (e.j!=null) tip(e.j,e.text);
  }
  for (const [i,text] of r.missing) tip(i,'Не проверено. '+text);
  const summary='Фрезы · '+events.length+(r.limited||r.missing.size?' · неполная проверка':r.areas.size||r.estimates.size?' · оценка':'');
  const data={...r,events,tips,key,parts,summary};
  if (items===page.items) clearanceCache.set(page,data);
  return data;
}

function clearanceTip(r,i) {
  return r?.tips.has(i)?'&#10;'+r.tips.get(i).join('&#10;'):'';
}

function clearanceMarkers(r,size) {
  return r.events.map(e=>{
    const k=e.kind==='zones'?1.45:e.kind==='edge'?1.9:1;
    return `<g pointer-events="none" data-clearance="${e.kind}" transform="translate(${e.x} ${e.y})" stroke="${riskInk[e.kind]}" fill="none">
      <circle r="${size*k}" vector-effect="non-scaling-stroke" stroke-width="1.8"/>
      ${e.kind==='stock'?`<path d="M-${size} 0H${size} M0 -${size}V${size}" vector-effect="non-scaling-stroke" stroke-width="1.5"/>`:''}</g>`;
  }).join('');
}
function clearanceInfo(preview=false) {
  if (!preview && (!sheetPage(pg)||!pg.items.length)) return '';
  const p=a[pick];
  const r=preview
    ? cutterClearance(p,[{i:pick,x:0,y:0,w:p.w,h:p.h}],a,input.drawings,geometryByRow)
    : sheetClearance(pg,a);
  const events=preview?[...r.events.values()]:r.events;
  if (preview && !events.length && !r.missing.size && !r.limited && !r.areas.size && !r.estimates.size) return '';
  const go=i=>preview?'':`<button class="link" onclick="marked.clear();selectPart(${i},true);showDock(1)">Показать № ${id(a[i])}</button>`;
  return `<div class="block clearance"><b>${preview?'Вылет фрезы':r.summary}</b>
    ${r.limited?'<div class="flag">Проверка неполная. Превышен лимит расчёта или вывода. Проверьте детали на отдельных листах.</div>':''}
    ${r.areas.size?'<div>Карманы и окна проверены по границе выборки. Внутренние проходы и подводы не учтены.</div>':''}
    ${r.estimates.size?'<div>Есть расчётные профили или дуги с запасом до 0,1 мм.</div>':''}
    ${events.map(e=>`<div class="risk" style="border-color:${riskInk[e.kind]}">${preview?clearanceText(e,a,true):e.text}${go(e.i)}${e.j==null?'':go(e.j)}</div>`).join('')}
    ${[...r.missing].map(([i,msg])=>`<div class="risk">№ ${id(a[i])} · Не проверено. ${msg}${go(i)}</div>`).join('')}
    ${preview?'':'<div class="hint">Проверка фрезеровок в плане. Финальный рез, подводы и крепления проверьте отдельно.</div>'}</div>`;
}

function issueList() {
  let bad = errors(),
    ed = changes();
  return `${clearanceInfo()}<div class="block"><div class="row spread"><h2>Проверка комплекта</h2><span class="${
    bad.length ? 'warn' : 'pill'
  }">${a.length - bad.length} из ${a.length}</span></div>${
    bad.length
      ? `<div class="note warn">Для чистового листа нужно устранить замечания. Черновик можно скачать сейчас.</div>`
      : '<div class="note">Замечаний по размерам и выбору рисунка нет. Можно подготовить лист согласования.</div>'
  }
 ${bad
   .map(
     (p) =>
       `<div class="issue"><b>${id(p)} · ${name(p)}</b><div class="hint">${issue(
         p
       )}</div><button class="link" onclick="selectPart(${a.indexOf(p)},true)">${ic('right')}Перейти к детали</button></div>`
   )
   .join('')}<button onclick="sheet()">${ic('paper')}Лист согласования</button></div>
 <div class="block"><h3>Отличия от оригинала · ${ed.length}</h3>${
    ed
      .map((p) => {
        let i = a.indexOf(p);
        return `<div class="issue"><b>${id(p)} · ${size(p)} мм</b><div class="hint">${details(original[i])} → ${details(
          p
        )}</div><div class="row"><button class="link" onclick="selectPart(${i},true)">Показать</button><button class="tiny" onclick="resetOne(${i})">Вернуть</button></div></div>`;
      })
      .join('') || '<small>Все детали соответствуют заказу.</small>'
  }</div><div class="block"><small>Проверены параметры черновика. Готовность к производству определяет технолог.</small></div>`;
}
function commentDlg() {
  show(
    'Комментарий · ' + textId(a[pick]),
    `<label class="stack">Текст для листа согласования<textarea id="comment" maxlength="400" placeholder="Например, уточнить рисунок по эскизу клиента">${esc(
      a[pick].note || ''
    )}</textarea></label>`,
    '<button class="primary" onclick="saveComment()">Сохранить</button>'
  );
  $('comment').focus();
}
function saveComment() {
  let text = $('comment').value.trim();
  closeDlg();
  change(() => (a[pick].note = text));
}
function table(ps, comments = false) {
  let groups = [];
  for (let p of ps) {
    let last = groups.at(-1);
    if (last && !p.origin && last[0].pos === p.pos && last[0].row === p.row && same(last[0], p) && last[0].note === p.note)
      last.push(p);
    else groups.push([p]);
  }
  return `<table class="sheet"><thead><tr><th>Поз.</th><th>Ш × В, мм</th><th>Шт.</th><th>Фрезеровка и отделка</th></tr></thead><tbody>${groups
    .map((g) => {
      let p = g[0];
      return `<tr><td>${!p.origin && g.length === p.n ? positionNumber(p) : g.map(id).join(', ')}</td><td>${size(p)}</td><td>${
        g.length
      }</td><td>${thumb(p)}${details(p)}${drawing(p)?.kind === 'assigned' ? '<br>' + drawingLabel(p) : ''}${
        issue(p) ? ' ⚠' : ''
      }</td></tr>${
        comments && (p.note || issue(p))
          ? `<tr><td colspan="4" style="overflow-wrap:anywhere;white-space:pre-wrap">${
              issue(p) ? '<b>Уточнить. </b>' + issue(p) + ' ' : ''
            }${esc(p.note || '')}</td></tr>`
          : ''
      }`;
    })
    .join('')}</tbody></table>`;
}
function orderCard() {
  show(
    'Заказ № ' + (input.orders[db.o]?.name ?? s.num) + ' · ' + s.name,
    `<div class="hint">Оригинал · ${s.mat} · ${original.length} шт.</div>${table(original)}`,
    '<button class="primary" onclick="closeDlg();go(-1)">Открыть оригинал</button>'
  );
}
function sheetBody() {
  let ed = changes(),
    n = errors().length;
  return `<div class="row spread"><h3>№ ${s.num} · ${s.name}</h3><span class="${n ? 'warn' : 'pill'}">${
    n ? 'Черновик · ' + n + ' зам.' : 'Для согласования'
  }</span></div><div class="hint">${esc(v.title)} · ${s.mat} · ${a.length} шт.</div>${table(a, true)}${
    ed.length
      ? `<h3>Отличия от заказа</h3><div class="hint">${ed
          .map((p) => id(p) + '　' + details(original[a.indexOf(p)]) + ' → ' + details(p))
          .join('<br>')}</div>`
      : ''
  }<p class="note">Размер после названия фрезеровки обозначает поле по краям. Рисунки схематичны. Демонстрационный лист не предназначен для производства.</p>`;
}
function sheet() {
  show('Лист проверки · черновик', sheetBody());
}
Object.assign(paths, {
  cube: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M8 4l9 5',
  nest: 'M2 4h20v16H2zM10 4v16M10 13h12M16 13v7',
  rotate: 'M4 10V4m0 0h6M4 4l4 4a8 8 0 1 1-3 8',
  chat: 'M3 4h18v13H9l-6 4zM7 9h10M7 13h6',
  full: 'M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6',
});
const films = [
    ['Дуб натуральный декор', '#dfbd91', 1],
    ['Дуб вотан алия', '#be8957', 1],
    ['Лесной орех', '#855843', 1],
    ['Кашемир софт алия', '#cfc0b6', 0],
    ['Белый мат', '#f6f5ef', 0],
    ['Бетон лофт светлый', '#b4b1a9', 2],
    ['Графит софт ЕМС', '#494e55', 0],
    ['Антрацит 829 SFT Гульсум', '#2b3135', 0],
    ['Софт шалфей АИФ', '#a1b7a5', 0],
    ['Олива софт алия', '#86896b', 0],
    ['Джинс серый DECOR +', '#63798d', 0],
    ['Терракот софт AS74-Алер', '#b26552', 0],
  ],
  textures = ['Матовая', 'Древесная', 'Бетон', 'Глянцевая'];
function sample(f, t) {
  return { f, t, color: films[f][1], texture: films[f][2] };
}
function finish(p) {
  return p.surface || sample(0, p.thickness);
}
function equalFinish(x, y) {
  return ['f', 't', 'texture', 'color'].every((k) => finish(x)[k] === finish(y)[k]);
}
function filmLabel(p) {
  let m = finish(p);
  if (p.film && m.f === 0 && m.color === films[0][1]) return p.film;
  return m.color === films[m.f][1] && m.texture === films[m.f][2]
    ? films[m.f][0]
    : textures[m.texture] + ' · ' + m.color.toUpperCase();
}
function tone(c, u) {
  return (
    '#' +
    [1, 3, 5]
      .map((i) =>
        clamp(Math.round(parseInt(c.slice(i, i + 2), 16) * u), 0, 255)
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
  );
}
function token(p) {
  let m = finish(p);
  return m.color.slice(1) + 'a' + m.texture;
}
function surfaceDefs() {
  return [...new Map([...original, ...a].map((p) => [token(p), p])).entries()]
    .map(([key, p]) => {
      let { color: c, texture: t } = finish(p),
        d = tone(c, 0.56),
        l = tone(c, 1.24);
      const grad = (k, colors, y) =>
        `<linearGradient id="${k + key}" x2="1" y2="${y}">${colors
          .map((z, i) => `<stop offset="${i / (colors.length - 1)}" stop-color="${z}"/>`)
          .join('')}</linearGradient>`;
      return (
        grad('oak', [tone(c, 1.1), c, tone(c, 0.94)], 0.3) +
        grad('shade', [d, tone(c, 0.8), l], 1) +
        grad('channel', [d, tone(c, 0.72), c, l], 0) +
        `<pattern id="grain${key}" width="190" height="760" patternUnits="userSpaceOnUse">${
          t === 1
            ? Array.from(
                { length: 59 },
                (_, j) =>
                  `<path d="M${j * 3.25} 0 q${Math.sin(j * 0.52) * 14} 100 0 230 t0 260 t0 270" stroke="${
                    j % 4 ? d : l
                  }" opacity="${0.05 + (j % 5) * 0.045}" stroke-width="${0.7 + (j % 3)}" fill="none"/>`
              ).join('')
            : t === 2
            ? Array.from(
                { length: 390 },
                (_, j) =>
                  `<circle cx="${(j * 77) % 190}" cy="${(j * j * 17) % 760}" r="${j % 4}" fill="${
                    j % 2 ? d : l
                  }" opacity=".24"/>`
              ).join('')
            : t === 3
            ? '<path d="M0 400L190 160v100L0 500Z" fill="#ffffff49"/>'
            : ''
        }</pattern>`
      );
    })
    .join('');
}
let rot = [-17, -30, -7],
  magnify = 1,
  large = false,
  spin = null,
  frame = 0,
  meshKey = '',
  triangles = [],
  viewObserver;
function modelPanel() {
  large = false;
  const p = a[pick],
    m = finish(p),
    dis = ro ? 'disabled' : '';
  $('props').innerHTML = `<div class="modelTop"><div class="row spread"><h3>${id(p)} · ${name(
    p
  )}</h3><small id="modelSize">${size(p)} × ${m.t} мм</small></div>
 <div id="viewport"><canvas id="model" tabindex="0" aria-label="Трёхмерная модель. Стрелки вращают, плюс и минус меняют масштаб"></canvas>
 <div class="row floating">${btn('full', 'Увеличить область 3D', 'enlarge()')}</div>
 <div class="row orbit">${btn(
   'minus',
   'Уменьшить в 3D',
   'modelZoom(.8)'
 )}<button class="ghost" id="valueZ" onclick="modelZoom(0)">100%</button>${btn(
    'plus',
    'Увеличить в 3D',
    'modelZoom(1.25)'
  )}<span class="sep"></span>${btn('rotate', 'Исходный ракурс', 'orient(-17,-30,-7)')}</div>
 <div class="triad"><svg viewBox="0 0 64 64" id="axes"></svg></div></div>
 <div class="row spread viewbuttons"><button onclick="orient(0,0,0)">Спереди</button><button onclick="orient(0,90,0)">Торец</button><button onclick="orient(0,180,0)">Сзади</button><button onclick="toggleAxes()" id="axBtn">Оси XYZ ${ic(
   'down'
 )}</button></div>
 <div id="angles" hidden>${rot
   .map(
     (r, i) =>
       `<label class="row">${
         'XYZ'[i]
       }<input type="range" min="-180" max="180" value="${r}" oninput="rot[${i}]=+this.value;redraw()"><output></output></label>`
   )
   .join('')}</div>
 <small>Тяните для вращения · Shift для поворота по Z</small>${
   issue(p) ? '<div class="note warn">Показана заготовка. ' + issue(p) + '</div>' : ''
 }</div>
 <div class="block finishes"><div class="row spread"><h3>Модель · толщина, мм</h3><input aria-label="Толщина модели" id="thick" type="number" step="1" min="8" max="80" value="${
   m.t
 }" onchange="thickness(this)" onkeydown="if(event.key==='Enter')this.blur()" ${dis}></div>
 <div class="row spread"><h3>Плёнка</h3><small>${filmLabel(p)}</small></div>
 <div class="swatches">${films
   .map(
     ([n, c, t], i) =>
       `<button aria-label="${n}" title="${n}" class="swatch tex${t} ${
         i === m.f && m.color === c && m.texture === t ? 'chosen' : ''
       }" style="background-color:${c}" onclick="setSurface(sample(${i},${m.t}))" ${dis}></button>`
   )
   .join('')}</div>
 <div class="twocol"><label>Фактура<select aria-label="Фактура" onchange="setSurface({texture:+this.value})" ${dis}>${textures
    .map((t, i) => `<option value="${i}" ${m.texture === i ? 'selected' : ''}>${t}</option>`)
    .join('')}</select></label>
 <label>Свой цвет<div class="row tint"><input aria-label="Свой цвет" type="color" value="${
   m.color
 }" oninput="redraw(this.value)" onchange="setSurface({color:this.value})" ${dis}><span id="hex">${m.color.toUpperCase()}</span></div></label></div>
 <small>3D показывает пример отделки. Рецепт CAD отображается только в 2D.${
   ro ? ' Оригинал защищён от изменений.' : ''
 }</small></div>`;
  const c = $('model');
  viewObserver?.disconnect();
  viewObserver = new ResizeObserver(() => redraw());
  viewObserver.observe(c);
  c.onpointerdown = (e) => {
    c.setPointerCapture(e.pointerId);
    spin = { x: e.clientX, y: e.clientY, a: rot.slice(), z: e.shiftKey || e.button === 2 };
  };
  c.onpointermove = (e) => {
    if (!spin) return;
    let dx = (e.clientX - spin.x) * 0.65,
      dy = (e.clientY - spin.y) * 0.65;
    rot = spin.a.map((r, i) => ((r + (spin.z ? [0, 0, dx - dy] : [dy, dx, 0])[i] + 5400) % 360) - 180);
    redraw();
  };
  c.onpointerup = c.onpointercancel = () => {
    spin = null;
    redraw();
  };
  c.oncontextmenu = (e) => e.preventDefault();
  c.onwheel = (e) => {
    e.preventDefault();
    zoomPreview();
    modelZoom(e.deltaY < 0 ? 1.12 : 0.89);
  };
  c.ondblclick = () => orient(-17, -30, -7);
  c.onkeydown = (e) => {
    if (e.ctrlKey || e.metaKey || (workbench && (e.code === 'F6' || e.key === 'F6'))) return;
    if (workbench && e.key === 'Escape' && sheetExpanded) return;
    e.stopPropagation();
    if (e.key === 'Escape' && large) enlarge();
    if (e.key === '+' || e.key === '-') modelZoom(e.key === '+' ? 1.2 : 0.83);
    if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      let i = e.shiftKey ? 2 : ['ArrowUp', 'ArrowDown'].includes(e.key) ? 0 : 1;
      rot[i] = ((rot[i] + (['ArrowUp', 'ArrowRight'].includes(e.key) ? 550 : 530)) % 360) - 180;
      redraw();
    }
  };
  redraw();
}
function enlarge() {
  large = !large;
  $('viewport').classList.toggle('big', large);
  let b = $('viewport').querySelector('.floating button');
  b.innerHTML = ic(large ? 'x' : 'full');
  b.title = large ? 'Закрыть' : 'Увеличить область 3D';
  redraw();
}
function toggleAxes() {
  $('angles').hidden = !$('angles').hidden;
  $('axBtn').classList.toggle('sel', !$('angles').hidden);
}
function thickness(el) {
  if (!el.checkValidity() || !el.value) {
    toast('Толщина от 8 до 80 мм, целое число');
    el.value = finish(a[pick]).t;
    return;
  }
  setSurface({ t: +el.value });
}
function setSurface(delta) {
  let scroll = $('props').scrollTop;
  change(() => (a[pick].surface = { ...finish(a[pick]), ...delta }));
  $('props').scrollTop = scroll;
}
function orient(...angles) {
  rot = angles;
  magnify = 1;
  redraw();
}
function modelZoom(z) {
  magnify = z ? clamp(magnify * z, 0.35, 6) : 1;
  redraw();
}
function redraw(color) {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    let c = $('model');
    if (!c || !c.clientWidth) return;
    $('valueZ').textContent = Math.round(magnify * 100) + '%';
    $('angles')
      .querySelectorAll('input')
      .forEach((el, i) => {
        el.value = Math.round(rot[i]);
        el.nextElementSibling.textContent = el.value + '°';
      });
    let p = a[pick],
      m = finish(p);
    if (color) {
      m = { ...m, color };
      $('hex').textContent = color.toUpperCase();
    }
    paintModel(c, p, m);
  });
}
// All coordinates are in millimetres. Face boundaries include stepped recesses and open windows.
function buildMesh(p, t) {
  let { w, h, k, m } = p;
  if (issue(p)) k = 0;
  const tris = [],
    z = t / 2,
    ring = (l, r, b, u, d) => [
      [l, b, d],
      [r, b, d],
      [r, u, d],
      [l, u, d],
    ],
    rect = (i, d) => ring(i, w - i, i, h - i, d);
  function quad(q, shade = 1) {
    tris.push([q[0], q[1], q[2], shade], [q[0], q[2], q[3], shade]);
  }
  function join(A, B, f = 1) {
    for (let i = 0; i < 4; i++) {
      let j = (i + 1) % 4;
      quad([A[i], A[j], B[j], B[i]], f);
    }
  }
  let back = rect(0, -z),
    front = rect(0, z - 1.6);
  if (k !== 2) quad(back, 0.94);
  if (k !== 3 && k !== 5) {
    join(back, front);
    join(front, rect(1.6, z));
    if (k === 1 || k === 4) {
      let q = rect(1.6, z);
      function step(x, y, f) {
        let next = rect(x, z - y);
        join(q, next, f);
        q = next;
      }
      if (k === 1) {
        step(m - 8, 0);
        step(m - 3, 1, 0.97);
        step(m, 5, 0.9);
        step(m + 2, 7, 0.76);
        step(m + 8, 7, 0.78);
        step(m + 12, 7, 0.9);
        quad(q, 0.95);
      } else {
        for (let b of [m, m + 15]) {
          step(b - 5, 0);
          step(b, 4, 0.72);
          step(b + 5, 0, 0.92);
        }
        quad(q);
      }
    } else if (k === 2) {
      let dx = (w - 2 * m - 30) / 2,
        dy = (h - 2 * m - 30) / 2;
      for (let i = 0; i < 2; i++)
        for (let j = 0; j < 2; j++) {
          let x = m + i * (dx + 30),
            y = m + j * (dy + 30),
            cell = (d, marg) => ring(i ? w / 2 : marg, i ? w - marg : w / 2, j ? h / 2 : marg, j ? h - marg : h / 2, d),
            hole = (d, b = 0) => ring(x - b, x + dx + b, y - b, y + dy + b, d);
          join(cell(z, 1.6), hole(z, 5));
          join(hole(z, 5), hole(z - 3), 0.92);
          join(hole(z - 3), hole(-z), 0.8);
          join(cell(-z, 0), hole(-z), 0.94);
        }
    } else quad(rect(1.6, z));
  } else {
    let n = Math.max(2, Math.round((w - 36) / (k === 3 ? 19 : 36))),
      g = k === 3 ? 6 : 12,
      profile = [
        [0, z - 1],
        [1, z],
      ];
    for (let j = 0; j <= n; j++) {
      let cx = 18 + ((w - 36) * j) / n;
      for (let i = 0; i <= 20; i++) {
        let u = i / 10 - 1;
        profile.push([cx + g * u, z - (1 - u * u) * (k === 3 ? 2.8 : 5.5)]);
      }
    }
    profile.push([w - 1, z], [w, z - 1]);
    for (let i = 1; i < profile.length; i++) {
      let [x, d] = profile[i - 1],
        [u, v] = profile[i];
      quad(
        [
          [x, 0, d],
          [u, 0, v],
          [u, h, v],
          [x, h, d],
        ],
        1 - (2 * z - d - v) * 0.025
      );
      for (let y of [0, h])
        quad([
          [x, y, -z],
          [u, y, -z],
          [u, y, v],
          [x, y, d],
        ]);
    }
    for (let x of [0, w])
      quad([
        [x, 0, -z],
        [x, h, -z],
        [x, h, z - 1],
        [x, 0, z - 1],
      ]);
  }
  return tris;
}
function paintModel(c, p, m) {
  let fast = spin || modelBusy,
    dpi = Math.min(
      fast ? 1 : Math.max(devicePixelRatio || 1, 3.8),
      Math.sqrt((fast ? 900000 : 7200000) / (c.clientWidth * c.clientHeight))
    );
  let W = Math.round(c.clientWidth * dpi),
    H = Math.round(c.clientHeight * dpi);
  if (!W || !H) return;
  let buff = document.createElement('canvas');
  buff.width = W;
  buff.height = H;
  let context = buff.getContext('2d'),
    img = context.createImageData(W, H),
    pix = img.data,
    zbuf = new Float32Array(W * H).fill(-1e6);
  let [x, y, z] = rot.map((n) => (n * Math.PI) / 180),
    cx = Math.cos(x),
    sx = Math.sin(x),
    cy = Math.cos(y),
    sy = Math.sin(y),
    cz = Math.cos(z),
    sz = Math.sin(z);
  function rotate(u, v, d) {
    let b = cx * v - sx * d,
      g = sx * v + cx * d,
      r = cy * u + sy * g;
    return [cz * r - sz * b, sz * r + cz * b, cy * g - sy * u];
  }
  let axis = [rotate(1, 0, 0), rotate(0, 1, 0), rotate(0, 0, 1)];
  $('axes').innerHTML = axis
    .map(
      ([u, v], i) =>
        `<g stroke="${['#b95d43', '#14836d', '#477ebc'][i]}" stroke-width="1.7"><path d="M32 32l${u * 19} ${
          -v * 19
        }"/><text x="${32 + u * 26}" y="${36 - v * 26}" fill="${
          ['#b95d43', '#14836d', '#477ebc'][i]
        }" font-size="10" stroke="none" text-anchor="middle" font-weight="bold">${'XYZ'[i]}</text></g>`
    )
    .join('');
  let key = [p.w, p.h, p.k, p.m, m.t].join();
  if (meshKey !== key) {
    triangles = buildMesh(p, m.t);
    meshKey = key;
  }
  const sc = 0.78 * magnify * Math.min((W - 16) / p.w, (H - 16) / p.h);
  function project(P) {
    let [u, v, d] = rotate(P[0] - p.w / 2, P[1] - p.h / 2, P[2]);
    return [W / 2 + sc * u, H * 0.47 - sc * v, d * sc];
  }
  let rgb = [1, 3, 5].map((i) => parseInt(m.color.slice(i, i + 2), 16)),
    tex = m.texture;
  if (tex === 1) grainTexture();
  for (let [A, B, C, ao] of triangles) {
    let [ax, ay, az] = project(A),
      [bx, by, bz] = project(B),
      [cx, cy, cz] = project(C);
    let dx = bx - ax,
      dy = by - ay,
      dz = bz - az,
      ex = cx - ax,
      ey = cy - ay,
      ez = cz - az;
    let det = dx * ey - dy * ex;
    if (Math.abs(det) < 0.00001) continue;
    let nx = dy * ez - dz * ey,
      ny = dz * ex - dx * ez,
      nz = det,
      f = Math.sign(det) / Math.hypot(nx, ny, nz);
    let X = nx * f,
      Y = ny * f,
      Z = nz * f;
    let keyLight = Math.max(0, -0.48 * X - 0.56 * Y + 0.68 * Z),
      fillLight = Math.max(0, 0.82 * X + 0.18 * Y + 0.54 * Z);
    let light = ao * (0.36 + 0.56 * keyLight + 0.2 * fillLight + 0.095 * Z);
    let spec = (tex === 3 ? 66 : 17) * Math.pow(Math.max(0, -0.26 * X - 0.31 * Y + 0.91 * Z), 27) * ao + 5 * (1 - Z);
    let side = Math.abs(B[0] - A[0]) + Math.abs(C[0] - A[0]) < 0.001;
    let xs = Math.max(0, Math.floor(Math.min(ax, bx, cx))),
      xe = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx))),
      ys = Math.max(0, Math.floor(Math.min(ay, by, cy))),
      ye = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let j = ys; j <= ye; j++) {
      let l = W,
        r = -1;
      if (dy && j >= Math.min(ay, by) && j <= Math.max(ay, by)) l = r = ax + (dx * (j - ay)) / dy;
      if (ey && j >= Math.min(ay, cy) && j <= Math.max(ay, cy)) {
        let x = ax + (ex * (j - ay)) / ey;
        l = Math.min(x, l);
        r = Math.max(x, r);
      }
      if (by !== cy && j >= Math.min(by, cy) && j <= Math.max(by, cy)) {
        let x = bx + ((cx - bx) * (j - by)) / (cy - by);
        l = Math.min(x, l);
        r = Math.max(x, r);
      }
      for (let i = Math.max(xs, Math.floor(l)); i <= Math.min(xe, Math.ceil(r)); i++) {
        let g = ((i - ax) * ey - (j - ay) * ex) / det,
          h = (dx * (j - ay) - dy * (i - ax)) / det;
        if (g < -0.00001 || h < -0.00001 || g + h > 1.00001) continue;
        let o = j * W + i,
          d = az + g * dz + h * ez;
        if (d <= zbuf[o]) continue;
        zbuf[o] = d;
        let u = A[0] + g * (B[0] - A[0]) + h * (C[0] - A[0]),
          v = A[1] + g * (B[1] - A[1]) + h * (C[1] - A[1]),
          grain = 0;
        if (tex === 1) {
          let depth = A[2] + g * (B[2] - A[2]) + h * (C[2] - A[2]);
          grain = wood(u * 2.35 + (side ? depth * 2 : 0), v * 0.73 + depth * 0.23);
        }
        if (tex === 2)
          grain =
            (((Math.floor(u * 1.3) * 73856093) ^ (Math.floor(v * 1.3) * 19349663)) % 17) * 0.37 +
            3 * Math.sin(u * 0.073 + Math.cos(v * 0.045));
        let shine = spec;
        if (tex === 3) shine += 52 * Math.exp(-Math.pow((i / W + (0.46 * j) / H - 0.56 - sy * 0.25) * 7, 2));
        let shade = light * (1.105 - (0.13 * j) / H - (0.06 * i) / W);
        o *= 4;
        pix[o] = (rgb[0] + grain) * shade + shine;
        pix[o + 1] = (rgb[1] + grain * 0.94) * shade + shine;
        pix[o + 2] = (rgb[2] + grain * 0.8) * shade + shine;
        pix[o + 3] = 255;
      }
    }
  }
  context.putImageData(img, 0, 0);
  let ratio = Math.min(dpi, Math.max(1.5, devicePixelRatio || 1));
  c.width = Math.round(c.clientWidth * ratio);
  c.height = Math.round(c.clientHeight * ratio);
  let ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(buff, 0, 0, c.width, c.height);
}

function box(i, r) {
  let p = a[i];
  return { w: r ? p.h : p.w, h: r ? p.w : p.h, ...material(p) };
}
function intersects(a, b, g = 0) {
  return a.x < b.x + b.w + g && b.x < a.x + a.w + g && a.y < b.y + b.h + g && b.y < a.y + a.h + g;
}

function sheetCount(l) {
  return Math.max(1, ...l.items.map((x) => x.s + 1));
}

// The snapshot contains one row per order position. Occurrences keep their
// stable index in that order. Never serialize an ERP name, dimension or path.
const input = window.studioInput,
  port = window.studioPort;
let workbench = input.workbench === true && input.externalOrderList === true;
let viewEnabled = input.viewEnabled === true;
document.body.classList.toggle('workbench', workbench);
const geometryByRow = input.geometry;
const sets = input.orders.map((order) => ({
  num: esc(order.name),
  name: order.details.length + ' поз.',
  mat: [...new Set(order.details.map((row) => esc(row.material)))].join(', '),
  t: [...new Set(order.details.map((row) => row.t))].join(' / '),
  parts: order.details.flatMap((row) =>
    Array.from({ length: row.n }, (_, i) => ({
      pos: row.pos,
      w: row.w,
      h: row.h,
      n: row.n,
      i: i + 1,
      k: 7,
      m: 0,
      detailId: row.id,
      row: input.drawingKeys?.[row.id]?.[i] ?? row.id,
      stock: row.stock,
      sheetW: row.sheetW,
      sheetH: row.sheetH,
      locked: row.locked,
      base: esc(row.material),
      thickness: row.t,
      milling: esc(/^(модерн|modern)$/iu.test(row.milling?.trim()) ? 'Модерн' : row.milling || 'Не указана'),
      film: esc(row.film),
      edge: esc(row.edge),
      surface: sample(
        Math.max(
          0,
          films.findIndex(([title]) => title === row.film)
        ),
        row.t
      ),
    }))
  ),
}));
const presetSeed = input.profiles,
  defaultStock = { w: 2070, h: 2800 };
function stockSize(p) {
  return p?.sheetW > 0 && p.sheetH > 0 ? { w: Math.min(p.sheetW, p.sheetH), h: Math.max(p.sheetW, p.sheetH) } : defaultStock;
}
function stockWarning(c, parts) {
  const other = new Set();
  for (const p of parts) {
    const size = stockSize(p);
    if (size.w !== Math.min(c.w, c.h) || size.h !== Math.max(c.w, c.h)) other.add(size.w + ' × ' + size.h);
  }
  return other.size ? ' · Выбран свой формат. В ERP — ' + [...other].join(', ') + ' мм' : '';
}
function make(s) {
  return {
    v: 1,
    vs: [
      { title: 'Оригинал', parts: s.parts },
      { title: 'Рабочий 1', parts: copy(s.parts) },
    ],
  };
}
function draft() {
  const slot = ({ i, x, y, r, gid }) => ({ i, x, y, r: !!r, ...(gid ? { gid } : {}) });
  const page = (p) => ({
    ...params(p),
    uid: p.uid,
    label: p.label,
    kind: p.kind,
    items: p.items.map(slot),
    layout: Object.values(p.layout || {}).map(slot),
    hidden: !!p.hidden,
    ...(p.parent ? { parent: p.parent } : {}),
  });
  const variant = (b) => ({
    title: b.title,
    serial: b.serial || 0,
    cfg: b.cfg || initialConfig(b.parts[0]),
    parts: b.parts.map(({ k, m, surface, note }) => ({ k, m, surface, ...(note ? { note } : {}) })),
    pages: (b.pages || []).map(page),
    groupSerial: b.groupSerial || 0,
    groups: groupsOf(b).map((g) => ({ id: g.id, fold: !!g.fold, parts: g.parts.map(slot) })),
  });
  return {
    format: 1,
    o: db.o,
    pen: db.pen,
    last: db.last,
    presets: db.presets.map((p) => p.params),
    checked: [...listSelection],
    showAll: showAllSheets,
    docs: db.docs.map((d, j) => ({
      v: d.v,
      vs: d.vs.slice(1).map(variant),
      ...(j >= orderCount ? { sources: d.vs[0].parts.map((p) => p.source) } : {}),
    })),
  };
}
function originalFromOrder(source) {
  const [order, , i] = source.split(':').map(Number);
  return { ...copy(sets[order].parts[i]), origin: sets[order].num, source };
}
function restore(state) {
  const docs = sets.map(make),
    presets = copy(presetSeed);
  if (!state) return { o: 0, docs, presets, pen: 0.35, last: input.preferred ?? 0 };
  state.presets.forEach((params, i) => (presets[i].params = params));
  state.docs.forEach((d, j) => {
    if (d.sources) {
      const parts = d.sources.map(originalFromOrder);
      const n = j - sets.length + 1;
      docs.push({
        vs: [{ title: 'Оригинал', parts }],
        summary: {
          num: 'С' + n,
          name: 'Общий раскрой · ' + [...new Set(parts.map((p) => p.origin))].join(', '),
          mat: [...new Set(parts.map((p) => p.base))].join(', '),
          t: [...new Set(parts.map((p) => p.thickness))].join(' / '),
        },
      });
    }
    const doc = docs[j];
    doc.vs.length = 1;
    doc.v = d.v;
    for (const b of d.vs) {
      const parts = b.parts.map((edit, i) => ({ ...doc.vs[0].parts[i], ...edit }));
      const slot = (o) => {
        const p = parts[o.i];
        return { ...o, s: 0, w: o.r ? p.h : p.w, h: o.r ? p.w : p.h, ...material(p) };
      };
      const pages = b.pages.map((p) => ({
        ...p,
        items: p.items.map(slot),
        layout: Object.fromEntries(p.layout.map((o) => [o.i, slot(o)])),
      }));
      doc.vs.push({ ...b, parts, pages, groups: b.groups.map((g) => ({ ...g, parts: g.parts.map(slot) })) });
    }
  });
  return { ...state, docs, presets };
}
let db = restore(input.state),
  scheduled = false;
function persist() {
  if (input.readOnly) return;
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    if (workbench && listMode && previousCAD?.book) previousCAD.updated = true;
    port.postMessage({ type: 'draft', state: draft() });
  });
}

// Temporary order-card focus is independent of checkboxes and serialized group folding.
let orderFocus = null;
function focusedOrderPart(i) {
  return orderFocus === i && i === pick && activePick && !listMode && tab === -1;
}
function groupFolded(g) {
  return g.fold && !(focusedOrderPart(pick) && memberIds(g).includes(pick));
}
function clearOrderFocus() {
  orderFocus = null;
}
document.addEventListener('pointerdown', (event) => {
  if (!event.target.closest('.panelGrip')) clearOrderFocus();
}, true);
document.addEventListener('keydown', (event) => {
  if (workbench && (event.target.closest('.panelGrip') || ((sheetExpanded || event.repeat) && event.key === 'Escape'))) return;
  if (!workbench || (event.code !== 'F6' && event.key !== 'F6')) clearOrderFocus();
}, true);
let listMode = false,
  managerFilter = 'all',
  managerQuery = '',
  orderQuery = '',
  listSelection = new Set(db.checked || []),
  showAllSheets = !!db.showAll,
  dragCard = null;
const baseConfig = { ...defaultStock, ...profileValues(0) };
function profileValues(n, profiles = db.presets) {
  let p = copy(profiles[n].params),
    m = p.trim_mm;
  return {
    profile: n,
    options: p,
    g: roundMM(p.kerf_mm + p.spacing_mm),
    b: m.left,
    right: m.right,
    top: m.top,
    bottom: m.bottom,
    turn: p.turn !== false,
    swapped: false,
  };
}
function applyProfileToSize(stock, n) {
  const values = profileValues(n);
  if (stock.swapped) {
    const { b, top, right, bottom } = values;
    Object.assign(
      values,
      { swapped: true },
      stock.w >= stock.h
        ? { b: bottom, top: b, right: top, bottom: right }
        : { b: top, top: right, right: bottom, bottom: b }
    );
  }
  return { w: stock.w, h: stock.h, ...values };
}
function defaultsFor(stock = defaultStock) {
  return applyProfileToSize(stock, db.last);
}
function initialConfig(part) {
  // A local profile edited for landscape may not fit another order's stock.
  // Keep the original ERP configuration for that untouched variant.
  const stock = stockSize(part);
  const c = defaultsFor(stock);
  return valid(c) ? c : { ...stock, ...profileValues(0, presetSeed) };
}
function optionsBar(c) {
  return `${workbench && !listMode ? '<span class="sheetOptions">' : ''}<label title="Профиль для расчёта">Профиль <select id="profile" title="${esc(
    db.presets[c.profile].name
  )}" onchange="useProfile(+this.value)">${db.presets
    .map((t, i) => opt(i, esc(t.name), i === c.profile))
    .join('')}</select></label>${btn('gear', 'Параметры профилей', 'editProfile()')}${sep}
 <label title="Ориентация листа"><select aria-label="Ориентация" id="orientation" onchange="orientSheet(this.value)">${opt(
   'v',
   'Вертикально',
   c.w <= c.h
 )}${opt('h', 'Горизонтально', c.w > c.h)}</select></label>
 ${cfgField('w', 'Ш', 'Ширина листа')}${cfgField('h', 'В', 'Высота листа')} мм ${sep}
 <span title="Пропил + интервал">Зазор ${
   c.g
 }</span> <label title="Разрешить поворот отдельных деталей"><input type="checkbox" name="turn" ${
    c.turn ? 'checked' : ''
  }  onchange="configure(this)">90°</label>
 ${btn('ok', 'Применить параметры листа', 'applyCfg()')}<span id="pending" ${pending ? '' : 'hidden'}>• Enter</span>${workbench && !listMode ? '</span>' : ''}`;
}
function editProfile(n = cfg().profile, restore = false) {
  let p = (restore ? presetSeed : db.presets)[n].params,
    t = p.trim_mm;
  const number = (k, l, v, max = 10000, min = 0, st = 'any') =>
    `<label>${l}<input name="${k}" required type="number" step="${st}" min="${min}" max="${max}" value="${v}"></label>`;
  const sel = (k, l, v, opts) =>
    `<label>${l}<select name="${k}">${Object.entries(opts)
      .map(([z, h]) => opt(z, h, z === v))
      .join('')}</select></label>`;
  show(
    'Параметры профилей раскроя',
    `<label>Профиль<select id="editPreset" onchange="editProfile(+this.value)">${db.presets
      .map((q, i) => opt(i, esc(q.name), n === i))
      .join('')}</select></label>
 <form id="presetForm" onsubmit="event.preventDefault();saveProfile(${n})">
 <div class="pfgrid">${number('kerf', 'Пропил, мм', p.kerf_mm)}${number('space', 'Интервал, мм', p.spacing_mm)}
 ${['left', 'right', 'top', 'bottom']
   .map((k, i) => number(k, 'Поле ' + ['слева', 'справа', 'сверху', 'снизу'][i] + ', мм', t[k]))
   .join('')}
 ${sel('layout', 'Режим', p.layout_mode, { guillotine: 'Гильотинный', nested: 'Вложенный', vacuum_table: 'Вакуумный стол' })}
 ${sel('goal', 'Цель', p.objective, { min_sheets: 'Меньше листов', min_waste: 'Меньше отходов' })}
 ${sel('dir', 'Вакуумный стол', p.vacuum?.direction || 'optimal', { optimal: 'Авто', width: 'Вдоль', height: 'Поперёк' })}
 <label><input name="turn" type="checkbox" ${p.turn !== false ? 'checked' : ''}> Поворот деталей на 90°</label>
 </div><details><summary>Параметры Freecut</summary><div class="pfgrid">
 ${sel('engine', 'Движок', p.engine || 'auto', { auto: 'Авто', ga: 'ГА', heuristic: 'Эвристика' })}
 ${sel('quality', 'Качество', p.ga_profile || 'balanced', { fast: 'Быстро', balanced: 'Баланс', quality: 'Качество' })}
 ${number('restarts', 'Перезапуски', p.restarts ?? 0, Number.MAX_VALUE)}${number(
      'limit',
      'Лимит, мс',
      p.time_limit_ms ?? 0,
      Number.MAX_VALUE
    )}
 ${sel('retry', 'Повтор', p.retry_strategy, { disabled: 'Отключён', smart: 'Умный' })}
 <label><input name="shift" type="checkbox" ${p.group_shift?.enabled ? 'checked' : ''}> Сдвиг групп</label>
 ${number('pass', 'Число проходов', p.group_shift?.max_passes ?? 4, 100, 1, 1)}${number(
      'minShift',
      'Мин. сдвиг, мм',
      p.group_shift?.min_shift_mm ?? 5
    )}
 </div></details></form>
 <small>Локальная копия профиля ERP. Геометрия, режим, цель и направление участвуют в расчёте. Настройки движка сохраняются для справки. Автономный расчёт может отличаться от Freecut.</small>`,
    `<button onclick="editProfile(${n},true)">Исходные значения</button><button type="button" class="primary" onclick="if($('presetForm').reportValidity())saveProfile(${n})">Сохранить и выбрать</button>`
  );
  $('presetForm').dataset.resetProfile = String(restore);
  $('presetForm').addEventListener(
    'invalid',
    (e) => {
      const details = e.target.closest('details');
      if (details) details.open = true;
    },
    true
  );
  let f = $('presetForm').elements;
  function lock() {
    f.dir.disabled = f.layout.value !== 'vacuum_table';
  }
  f.layout.onchange = lock;
  lock();
}
function saveProfile(n) {
  let f = $('presetForm').elements,
    num = (k) => +f[k].value,
    p = copy(($('presetForm').dataset.resetProfile === 'true' ? presetSeed : db.presets)[n].params);
  Object.assign(p, {
    kerf_mm: num('kerf'),
    spacing_mm: num('space'),
    trim_mm: { left: num('left'), right: num('right'), top: num('top'), bottom: num('bottom') },
    layout_mode: f.layout.value,
    objective: f.goal.value,
    turn: f.turn.checked,
    restarts: num('restarts'),
    time_limit_ms: num('limit'),
    ga_profile: f.quality.value,
    retry_strategy: f.retry.value,
    group_shift: { ...p.group_shift, enabled: f.shift.checked, max_passes: num('pass'), min_shift_mm: num('minShift') },
  });
  if (f.engine.value !== 'auto') p.engine = f.engine.value;
  else delete p.engine;
  if (p.layout_mode === 'vacuum_table') p.vacuum = { ...p.vacuum, direction: f.dir.value };
  const previous = db.presets[n].params;
  db.presets[n].params = p;
  if (!valid(applyProfileToSize(cfg(), n))) {
    db.presets[n].params = previous;
    return toast('Поля должны оставлять место на листе');
  }
  closeDlg();
  useProfile(n);
  toast('Профиль сохранён для новых расчётов');
}
function useProfile(n) {
  let c = applyProfileToSize(cfg(), n);
  if (!valid(c)) {
    bars();
    return toast('Проверьте размер и поля листа');
  }
  db.last = n;
  if (!listMode && sheetPage(pg)) pending = c;
  else {
    book.cfg = params(c);
    if (listMode) deskOptions = params(c);
    pending = null;
  }
  persist();
  bars();
  if (!listMode) inspector();
}
function orientSheet(dir) {
  let c = cfg();
  if (c.w === c.h) {
    bars();
    return;
  }
  if ((dir === 'v') === c.w <= c.h) {
    bars();
    return;
  }
  if (!valid(c)) {
    bars();
    return toast('Проверьте размеры листа');
  }
  if (!listMode && sheetPage(pg) && pg.items.length && pending) {
    bars();
    return toast('Сначала примените параметры листа');
  }
  // The page and the defaults for the next page must agree, including
  // asymmetric margins. Compute the whole rotation before writing either.
  const clockwise = dir === 'h';
  const next = {
    ...params(c),
    w: c.h,
    h: c.w,
    swapped: !c.swapped,
    ...(clockwise
      ? { b: c.bottom, top: c.b, right: c.top, bottom: c.right }
      : { b: c.top, top: c.right, right: c.bottom, bottom: c.b }),
  };
  if (!valid(next)) {
    bars();
    return toast('Проверьте размер и поля листа');
  }
  record();
  if (!listMode && sheetPage(pg)) {
    for (let o of pg.items) {
      let x = clockwise ? pg.h - o.y - o.h : o.y,
        y = clockwise ? o.x : pg.w - o.x - o.w;
      Object.assign(o, { x: roundMM(x), y: roundMM(y), w: o.h, h: o.w, r: !o.r });
    }
    Object.assign(pg, next);
  }
  book.cfg = next;
  if (listMode) deskOptions = book.cfg;
  pending = null;
  persist();
  fit();
  render();
}
function valid(c) {
  return (
    [c.w, c.h, c.b, c.right, c.top, c.bottom, c.g].every((n) => Number.isFinite(n) && n >= 0 && n <= 100000) &&
    c.w > c.b + c.right &&
    c.h > c.top + c.bottom
  );
}
function roundMM(x) {
  // Keep the arithmetic resolution finer than the 1e-5 mm fit tolerance,
  // even for a run of 1000 adjacent pieces with fractional trims/kerfs.
  return Math.round(x * 1e8) / 1e8;
}
// Stock identity is independent of colour simulation and stays with a piece
// when a transfer changes its index in the destination book.
function material(p) {
  return { stock: p.stock, locked: !!p.locked, t: finish(p).t };
}
function stockOf(o) {
  return o.stock + ':' + o.t;
}
function directions(l, o) {
  if (!l.turn) return [!!l.swapped];
  if (l.options.layout_mode !== 'vacuum_table') return o.locked ? [!!l.swapped] : [false, true];
  let d = l.options.vacuum?.direction || 'optimal';
  if (d === 'optimal') return [false, true];
  let alongX = l.w >= l.h,
    turn = (d === 'width') === alongX;
  let span = alongX ? l.h - l.top - l.bottom : l.w - l.b - l.right;
  let transverse = (turn !== !!o.r) === alongX ? o.w : o.h;
  return [transverse > span + 0.00001 ? !turn : turn];
}
function rotations(l, i) {
  let part = a[i];
  if (!part.parts) return directions(l, part);
  return [false, true].filter((turn) => part.parts.every((o) => directions(l, o).includes(turn !== !!o.r)));
}
function legal(o, list, l) {
  return (
    o.x >= l.b - 0.00001 &&
    o.y >= l.top - 0.00001 &&
    o.x + o.w <= l.w - l.right + 0.00001 &&
    o.y + o.h <= l.h - l.bottom + 0.00001 &&
    !list.some((b) => o.i !== b.i && (stockOf(o) !== stockOf(b) || intersects(o, b, l.g - 0.00001)))
  );
}
function cfg() {
  if (!listMode && sheetPage(pg)) return { ...params(pg), ...pending };
  if (listMode && deskOptions) return { ...deskOptions, ...pending };
  return {
    ...(book.cfg.profile === db.last && JSON.stringify(book.cfg.options) === JSON.stringify(db.presets[db.last].params)
      ? book.cfg
      : defaultsFor(book.cfg)),
    ...pending,
  };
}
function forNew() {
  if (listMode || !sheetPage(pg)) return cfg();
  let c = cfg();
  return c.profile === db.last && JSON.stringify(c.options) === JSON.stringify(db.presets[db.last].params)
    ? c
    : { ...defaultsFor(c), ...(pending || {}) };
}
function applyCfg() {
  let c = cfg();
  if (!valid(c)) return toast('Проверьте размеры и отступы');
  if (!listMode && sheetPage(pg) && pg.items.some((o) => !legal(o, pg.items, c) || !rotations(c, o.i).includes(o.r)))
    return batch('this');
  record();
  book.cfg = params(c);
  if (listMode) deskOptions = params(c);
  if (!listMode && sheetPage(pg)) Object.assign(pg, params(c));
  pending = null;
  persist();
  fit();
  render();
}
function arrange(data) {
  const pools = new Map();
  for (let i of data.ids) {
    let key = stockOf(material(a[i]));
    if (!pools.has(key)) pools.set(key, []);
    pools.get(key).push(i);
  }
  if (pools.size <= 1) return singleStock(data);
  let out = { ...data, items: [], oversize: [], used: 0, sheetTotal: 0 };
  for (let ids of pools.values()) {
    let r = singleStock({ ...data, ids });
    out.items.push(...r.items.map((o) => ({ ...o, s: o.s + out.sheetTotal })));
    out.oversize.push(...r.oversize);
    out.used += r.used;
    out.sheetTotal += r.sheetTotal;
  }
  return out;
}
function singleStock(data) {
  const l = data,
    g = l.g,
    W = l.w - l.b - l.right + g,
    H = l.h - l.top - l.bottom + g;
  const vacuum = l.options.layout_mode === 'vacuum_table',
    nested = l.options.layout_mode === 'nested';
  // Shapes are immutable across trials. Once a sheet rejects an instance,
  // later placements only shrink its free space, so identical parts can skip it.
  const shapesOf = new Map(),
    areas = new Map();
  for (let i of l.ids) {
    let shapes = rotations(l, i)
      .map((r) => ({ i, r, ...box(i, r) }))
      .filter((q) => q.w + g <= W + 0.00001 && q.h + g <= H + 0.00001);
    let signature = shapes.map((q) => [q.t, q.w, q.h].join(',')).join('/');
    shapesOf.set(i, { shapes, signature });
    if (shapes.length) {
      let q = shapes[0];
      areas.set(q.t, (areas.get(q.t) || 0) + (q.w + g) * (q.h + g));
    }
  }
  const lower = [...areas.values()].reduce((s, z) => s + Math.ceil(z / (W * H) - 1e-8), 0);
  function trial(order, method) {
    const sheets = [],
      items = [],
      oversize = [],
      first = new Map();
    for (let i of order) {
      const { shapes, signature } = shapesOf.get(i);
      if (!shapes.length) {
        oversize.push(i);
        continue;
      }
      for (let n = first.get(signature) || 0; n <= sheets.length; n++) {
        if (n === sheets.length) {
          if (best && n >= best.sheetTotal) return null;
          sheets.push({ t: shapes[0].t, free: [{ x: l.b, y: l.top, w: W, h: H }], mx: 0, my: 0 });
        }
        let sh = sheets[n];
        if (sh.t !== shapes[0].t) continue;
        let scoreBound = Infinity,
          choice = null,
          slot = null;
        for (const f of sh.free)
          for (const obj of shapes) {
            let u = f.w - obj.w - g,
              v = f.h - obj.h - g;
            if (u < -0.00001 || v < -0.00001) continue;
            let score = vacuum
              ? l.w < l.h
                ? f.y * 1e7 + f.x
                : f.x * 1e7 + f.y
              : method % 3 === 0
              ? Math.min(u, v) * 1e7 + Math.max(u, v)
              : method % 3 === 1
              ? (f.y + obj.h) * 1e7 + f.x
              : f.w * f.h;
            if (vacuum && obj !== shapes[0] && l.options.vacuum?.direction !== 'optimal') score += 1e15;
            if (score < scoreBound) {
              scoreBound = score;
              choice = obj;
              slot = f;
            }
          }
        if (!choice) continue;
        // Allocate a placement only after the winning slot is known.
        choice = { ...choice, x: roundMM(slot.x), y: roundMM(slot.y), s: n };
        first.set(signature, n);
        sh.mx = Math.max(sh.mx, choice.x + choice.w);
        sh.my = Math.max(sh.my, choice.y + choice.h);
        const q = { x: choice.x, y: choice.y, w: choice.w + g, h: choice.h + g };
        if (nested) {
          const rem = [];
          for (let f of sh.free) {
            if (!intersects(f, q)) {
              rem.push(f);
              continue;
            }
            if (q.x > f.x) rem.push({ ...f, w: q.x - f.x });
            if (q.y > f.y) rem.push({ ...f, h: q.y - f.y });
            let u = q.x + q.w,
              v = q.y + q.h;
            if (u < f.x + f.w) rem.push({ ...f, x: u, w: f.x + f.w - u });
            if (v < f.y + f.h) rem.push({ ...f, y: v, h: f.y + f.h - v });
          }
          sh.free = rem.filter(
            (r, i) =>
              !rem.some(
                (z, j) =>
                  i !== j &&
                  z.x <= r.x &&
                  z.y <= r.y &&
                  z.x + z.w >= r.x + r.w &&
                  z.y + z.h >= r.y + r.h &&
                  (j < i || z.w * z.h > r.w * r.h)
              )
          );
        } else {
          // Choose the split leaving the larger contiguous offcut.
          let strip = vacuum ? l.w <= l.h : method < 6 ? method < 3 : slot.w * q.h <= slot.h * q.w;
          let right = { x: slot.x + q.w, y: slot.y, w: slot.w - q.w, h: strip ? q.h : slot.h };
          let bottom = { x: slot.x, y: slot.y + q.h, w: strip ? slot.w : q.w, h: slot.h - q.h };
          // Preserve stable tie order. Only the chosen rectangle changes.
          sh.free.splice(sh.free.indexOf(slot), 1);
          if (right.w > g && right.h > g) sh.free.push(right);
          if (bottom.w > g && bottom.h > g) sh.free.push(bottom);
        }
        items.push(choice);
        break;
      }
    }
    let used = sheets.reduce((sum, z) => sum + (l.options.objective === 'min_waste' ? z.mx * z.my : z.my * l.w + z.mx), 0);
    return { items, oversize, used, sheetTotal: sheets.length };
  }
  const orders = [],
    seen = new Set();
  for (let f of [
    (p) => p.w * p.h,
    (p) => p.h,
    (p) => p.w,
    (p) => Math.max(p.w, p.h),
    (p) => Math.min(p.w, p.h),
    (p) => p.w + p.h,
  ]) {
    let ids = l.ids.slice().sort((i, j) => f(a[j]) - f(a[i])),
      key = ids.join(',');
    if (!seen.has(key)) {
      seen.add(key);
      orders.push(ids);
    }
  }
  let best = null;
  function run(order, m) {
    let t = trial(order, m);
    if (t && (!best || t.sheetTotal < best.sheetTotal || (t.sheetTotal === best.sheetTotal && t.used < best.used))) best = t;
  }
  let standard = vacuum ? 1 : nested ? 3 : 6;
  // Keep the original portfolio. Only pay for the additional passes when
  // the lower bound is not met. Never drop parts to reduce the sheet count.
  for (let order of orders.slice(0, 4)) for (let m = 0; m < standard; m++) run(order, m);
  if (best.sheetTotal > lower) {
    for (let order of orders.slice(4)) for (let m = 0; m < standard; m++) run(order, m);
    if (!vacuum && !nested) for (let order of orders) for (let m = 6; m < 9; m++) run(order, m);
  }
  const perSheet = Array.from({ length: best.sheetTotal }, () => []);
  for (let o of best.items) perSheet[o.s].push(o);
  if (best.items.length + best.oversize.length !== l.ids.length || perSheet.some((os) => os.some((o) => !legal(o, os, l))))
    throw Error('Ошибка проверки размещений');
  return { ...l, ...best };
}
function pack(data) {
  let old = a;
  try {
    a = book.parts;
    return groupsOf().length ? packedSet(data) : arrange(data);
  } finally {
    a = old;
  }
}

let s,
  doc,
  v,
  a,
  original,
  ro,
  book,
  tab = -1,
  pg = null,
  pick = 0,
  timer,
  wide = false,
  dock = 0,
  paint = false,
  dims = true,
  labels = true,
  geometry = true,
  snap = true,
  mode = 'pick',
  view = 1,
  pan = [0, 0],
  drag = null,
  step = 1,
  solo = false,
  undoStack = [],
  future = [],
  zoomRect = null,
  boxPos = null,
  scale = 1,
  cache = [],
  marked = new Set(),
  explicitMarks = null,
  pending = null,
  activeUid = 0;
const all = () => a.map((_, i) => i),
  real = (p) => p && p.kind === 'sheet',
  sheetPage = (p) => real(p) || p?.kind === 'alt',
  own = (i) => book.pages.find((p) => real(p) && p.items.some((o) => o.i === i));
const free = (index = placementIndex()) => {
    return all().filter((i) => !index.has(localKey(i)));
  },
  onPage = (i) => pg?.items.find((o) => o.i === i),
  leftAt = (j) => {
    if (workbench) return free();
    let used = new Set(
      book.pages
        .slice(0, j + 1)
        .filter(real)
        .flatMap((p) => p.items.map((o) => o.i))
    );
    return all().filter((i) => !used.has(i));
  };
const title = (p) => (p ? esc(p.label) : 'Оригинал'),
  tip = (p) =>
    p.kind === 'work'
      ? 'Рабочая копия заказа'
      : p.kind === 'alt'
      ? 'Копия для сравнения · без повторного списания'
      : p.w + ' × ' + p.h + ' мм';
function fresh(kind, config = {}, items = []) {
  let n = ++book.serial;
  return {
    uid: n,
    kind,
    label: kind === 'work' ? 'Фасады' : kind === 'alt' ? 'Копия ' + n : 'Раскрой ' + n,
    items: items.map((o) => ({ ...o, s: 0 })),
    ...baseConfig,
    ...params(config),
  };
}
function params(c) {
  return Object.fromEntries(
    Object.keys(baseConfig)
      .filter((k) => c[k] != null)
      .map((k) => [k, c[k]])
  );
}
function init() {
  s = sets[db.o];
  doc = db.docs[db.o];
  book = doc.vs[doc.v];
  original = doc.vs[0].parts;
  if (!book.pages) {
    book.pages = [];
    book.serial = 0;
    book.cfg = initialConfig(book.parts[0]);
    a = book.parts;
  }
  undoStack = [];
  future = [];
  pick = 0;
  go(-1);
}
function sync() {
  pg = book.pages[tab] || null;
  ro = !pg;
  v = ro ? doc.vs[0] : book;
  a = listMode ? book.parts : v.parts;
}
function go(n, i, stay = false) {
  if (n >= book.pages.length || n < -1) return;
  if (n >= 0) book.pages[n].hidden = false;
  activePick = true;
  clickedPick = false;
  tab = n;
  sync();
  pick = i ?? pg?.items[0]?.i ?? free()[0] ?? 0;
  if (ro && i == null) pick = 0;
  activeUid = pg?.uid || 0;
  solo = false;
  view = 1;
  pan = [0, 0];
  drag = null;
  mode = 'pick';
  pending = null;
  marked.clear();
  hideMenu();
  if (!stay) {
    dock = sheetPage(pg) ? 3 : 0;
    $('query').value = '';
    $('scope').innerHTML = '';
  }
  $('props').scrollTop = 0;
  persist();
  render();
  reveal();
}
function switchOrder(i) {
  closeDlg();
  if (db.o !== i) {
    managerFilter = 'all';
    managerQuery = '';
  }
  db.o = i;
  init();
}
function activate(i) {
  if (!i) return go(-1);
  doc.v = i;
  init();
}
function capacity(count, target, addedPages = [], pageDelta = 0, itemDelta = 0) {
  const versions = db.docs.flatMap((d) => d.vs.slice(1));
  const pages = versions.flatMap((v) => v.pages || []).concat(addedPages);
  const total = versions.reduce((n, v) => n + v.parts.length, 0) + count;
  let error = '';
  if (count > 1000) error = 'На одном листе или в одном варианте допускается до 1 000 деталей.';
  else if (total > 10000) error = 'Лимит проекта — 10 000 деталей с учётом всех вариантов. Создайте отдельный проект.';
  else if (target && target.vs.length > 100) error = 'Лимит — 100 вариантов на заказ.';
  else if (count && !target && db.docs.length >= 225) error = 'Достигнут лимит общих раскроев.';
  else if (pages.length + pageDelta > 200 || pages.reduce((n, p) => n + p.items.length, itemDelta) > 5000)
    error = 'Лимит проекта — 200 страниц и 5 000 размещений.';
  if (error) show('Превышен размер проекта', error);
  return !error;
}
function room(pageDelta = 0, itemDelta = 0) {
  return (pageDelta <= 0 && itemDelta <= 0) || capacity(0, null, [], pageDelta, itemDelta);
}
function canStartWorking() {
  return !ro || book.pages.some((p) => p.kind === 'work') || room(1);
}
function cloneVariant() {
  let label = $('newname').value.trim(),
    base = doc.vs[+$('source').value];
  if (!label || doc.vs.some((p) => p.title.toLowerCase() === label.toLowerCase())) {
    $('err').textContent = 'Задайте уникальное название';
    return;
  }
  if (!capacity(base.parts.length, doc, base.pages || [], base.pages?.some((p) => p.kind === 'work') ? 0 : 1)) return;
  let t = copy(base);
  t.title = label;
  t.pages ??= [];
  t.serial ??= 0;
  t.cfg ??= initialConfig(t.parts[0]);
  doc.vs.push(t);
  closeDlg();
  activate(doc.vs.length - 1);
  work();
}
function snapshot() {
  let docs = copy(db.docs);
  return {
    book: docs[db.o].vs[doc.v],
    docs,
    o: db.o,
    tab,
    pick,
    activePick,
    checked: [...listSelection],
    marks: [...marked],
  };
}
function record(old = snapshot()) {
  undoStack.push(old);
  if (undoStack.length > 60) undoStack.shift();
  future = [];
}
function undo(redo = false) {
  let from = redo ? future : undoStack;
  if (!from.length) return;
  (redo ? undoStack : future).push(snapshot());
  let back = from.pop();
  db.docs = back.docs;
  jobPick = null;
  refreshGroups();
  listSelection = new Set(back.checked);
  focusSheet = null;
  previousCAD = null;
  deskOptions = null;
  selectContext(back.o);
  let target = back.tab,
    part = back.pick;
  if (listMode && back.o >= orderCount) {
    selectContext(sourceOf(book.parts[part].source));
    target = -1;
    part = 0;
  }
  rememberPanel();
  go(target, part);
  if (!listMode) updateSelected(back.marks, back.activePick ? part : undefined);
}
let release = null;
function change(fn) {
  if (ro) return;
  let old = snapshot();
  fn();
  if (groupsOf().some((g) => new Set(g.parts.map((o) => finish(a[o.i]).t)).size > 1)) {
    book.parts = a = old.book.parts;
    render();
    toast('Для изменения толщины отдельной детали разгруппируйте её.');
    return false;
  }
  let conflicts = book.pages.filter((p) => sheetPage(p) && new Set(p.items.map((o) => finish(a[o.i]).t)).size > 1);
  if (conflicts.length) {
    let ids = [...new Set(conflicts.flatMap((p) => p.items.filter((o) => finish(a[o.i]).t !== o.t).map((o) => o.i)))];
    release = { draft: copy(a), ids, conflicts };
    let note = ids.map((i) => id(a[i]) + ' · ' + finish(a[i]).t + ' мм').join(', ');
    book.parts = a = old.book.parts;
    render();
    show(
      'Сменить толщину модели?',
      `<p>На одном листе размещаются детали одной толщины. Чтобы сохранить изменения, нужно снять с листов следующие детали.</p><b>${note}</b><p>Затронутые вкладки · ${conflicts
        .map(title)
        .join(', ')}</p><small>Детали вернутся в остаток затронутых листов. Остальные останутся на месте.</small>`,
      '<button class="primary" onclick="releaseParts()">Снять и применить</button>'
    );
    return false;
  }
  if (JSON.stringify(old.book.parts) !== JSON.stringify(a)) {
    record(old);
    for (let p of book.pages) for (let o of p.items) o.t = finish(a[o.i]).t;
  }
  persist();
  render();
  return true;
}
function releaseParts() {
  if (ro || !release || !$('dlg').open) return;
  let { draft, ids, conflicts } = release;
  release = null;
  closeDlg();
  record();
  book.parts = a = draft;
  for (let p of book.pages) {
    if (conflicts.includes(p)) p.items = p.items.filter((o) => !expandIds(ids, memberGroup).includes(o.i));
    for (let o of p.items) o.t = finish(a[o.i]).t;
  }
  persist();
  render();
  toast('Изменения применены. Снято с листов · ' + ids.length);
}
function work() {
  let n = book.pages.findIndex((p) => p.kind === 'work');
  if (n < 0) {
    if (!room(1)) return;
    record();
    n = 0;
    let serial = book.serial;
    book.pages.unshift(fresh('work', book.cfg));
    book.serial = serial;
    book.pages[0].uid = -1;
  }
  go(n, pick);
}
function insert(at, kind = 'sheet') {
  const c = forNew();
  if (!valid(c)) return toast('Проверьте размер и поля листа');
  if (!room(1)) return;
  record();
  book.pages.splice(Math.max(0, at), 0, fresh(kind, c));
  go(Math.max(0, at));
}
function duplicate(n = tab) {
  if (n < 0) {
    if (book.pages.some((p) => p.kind === 'work') || JSON.stringify(book.parts) !== JSON.stringify(original)) {
      cloneDlg();
      $('source').value = '0';
      return;
    }
    return work();
  }
  let src = book.pages[n];
  if (src.kind === 'work') {
    cloneDlg();
    $('source').value = doc.v;
    return;
  }
  if (!room(1, src.items.length)) return;
  record();
  let t = fresh('alt', src, src.items);
  t.layout = copy(src.layout || {});
  t.parent = src.parent || src.uid;
  t.label = 'Копия · ' + src.label.slice(0, 24);
  book.pages.splice(n + 1, 0, t);
  go(n + 1);
  toast('Копия для сравнения. Остаток не изменён.');
}
function useAlt() {
  if (pg?.kind !== 'alt') return;
  let base = book.pages.find((p) => p.uid === pg.parent && real(p));

  show(
    'Применить копию',
    base
      ? 'Раскладка заменит «' + title(base) + '». Предыдущая схема останется в этой вкладке для сравнения.'
      : 'Копия войдёт в раскрой. Её детали будут учтены в остатке.',
    `<button class="primary" onclick="acceptAlt()">Применить</button>`
  );
}
function acceptAlt() {
  closeDlg();
  let p = book.pages.find((x) => real(x) && x.uid === pg.parent);
  record();
  if (p) {
    let b = copy(p);
    Object.assign(p, params(pg), { items: pg.items, layout: pg.layout });
    Object.assign(pg, params(b), { items: b.items, layout: b.layout });
    go(book.pages.indexOf(p));
  } else {
    pg.kind = 'sheet';
    delete pg.parent;
    pg.label = 'Раскрой ' + pg.uid;
    go(tab);
  }
}
function moveTab(n, to) {
  if (n < 0 || to < 0 || to >= book.pages.length || n === to) return;
  record();
  book.pages.splice(to, 0, book.pages.splice(n, 1)[0]);
  go(to);
}
function hideTab(n) {
  if (n < 0) return;
  record();
  book.pages[n].hidden = true;
  go(n === tab ? book.pages.findLastIndex((p, i) => !p.hidden && i < n) : tab);
  toast('Вкладка скрыта. Восстановить можно в списке страниц.');
}
function removeTab(n) {
  if (n < 0) return;
  let p = book.pages[n];
  show(
    'Удалить «' + p.label + '»?',
    real(p)
      ? 'Размещений на листе — ' +
          p.items.length +
          '. В свободный остаток вернётся ' +
          p.items.filter((o) => assignments(localKey(o.i)).length === 1).length +
          '.'
      : p.kind === 'work'
      ? 'Рабочие параметры сохранятся в варианте заказа.'
      : 'Удалится только копия. Остаток сохранится.',
    `<button class="primary" onclick="confirmDelete(${n})">Удалить</button>`
  );
}
function confirmDelete(n) {
  if (n < 0) return;
  record();
  closeDlg();
  book.pages.splice(n, 1);
  go(n === tab ? book.pages.findLastIndex((p, i) => !p.hidden && i < n) : book.pages.findIndex((p) => p.uid === activeUid));
}
function rename(n) {
  if (n < 0) return;
  show(
    'Название вкладки',
    `<input id="newTitle" maxlength="36" value="${title(
      book.pages[n]
    )}" onkeydown="if(event.key==='Enter')saveTitle(${n})">`,
    `<button class="primary" onclick="saveTitle(${n})">Сохранить</button>`
  );
  $('newTitle').select();
}
function saveTitle(n) {
  let t = $('newTitle').value.trim();
  if (t && n >= 0) {
    record();
    book.pages[n].label = t;
    closeDlg();
    persist();
    render();
  }
}

function configure(el) {
  let val = el.type === 'checkbox' ? el.checked : el.value === '' ? NaN : +el.value;
  pending = { ...pending, [el.name]: val };
  if ($('pending')) $('pending').hidden = false;
}
function candidates() {
  return all();
}

function batchIds() {
  return [...$('choices').querySelectorAll('input:checked')].flatMap((e) => e.value.split(',').map(Number));
}
function countBatch() {
  let c = batchConfig(),
    ids = batchIds(),
    r = ids.length && valid(c) ? pack({ ...c, ids }) : null;
  batchDetails(c);
  $('batchCount').textContent =
    'Выбрано ' + $('choices').querySelectorAll('input:checked').length + ' ед. · ' + ids.length + ' дет.';
  $('batchErr').textContent = !valid(c)
    ? 'Слишком большие поля для листа. Выберите другой профиль.'
    : r?.oversize.length
    ? (r.invalidGap ? 'Проверьте зазор внутри группы · ' : 'Не помещаются на пустой лист с этими полями и направлением · ') +
      r.oversize.map((i) => textId(a[i]) + ' (' + size(a[i]) + ')').join(', ')
    : '';
  $('submitBatch').disabled = !r?.items.length;
  $('submitBatch').textContent = r?.items.length
    ? 'Разложить · ' + amount(r.items) + ' · листов ' + r.sheetTotal
    : 'Разложить';
}
function tickBatch(state) {
  $('choices')
    .querySelectorAll('input')
    .forEach((el) => (el.checked = state));
  countBatch();
}

function moveXY() {
  let o = onPage(pick);
  if (!o || !$('mx').value || !$('my').value || !$('mx').validity.valid || !$('my').validity.valid)
    return toast('Укажите координаты');
  let ids = selectionFor(pick);
  if (!validSide(ids)) return toast('Выберите детали одного листа');
  let os = pagePositions(ids),
    b = limits(os);
  moveOnSheet(shiftPieces(os, +$('mx').value - b.x, +$('my').value - b.y), pick, ids.length > 1 || marked.has(pick));
}

Object.assign(paths, {
  folder: 'M2 19V5h7l3 3h10v11zM2 19l3-8h17',
  prev: 'M6 4v16M18 5l-8 7 8 7z',
  last: 'M18 4v16M6 5l8 7-8 7z',
  dock: 'M2 4h20v16H2zM15 4v16',
  zoomIn: 'M5 10a6 6 0 1 1 12 0 6 6 0 0 1-12 0M16 15l6 6M8 10h6M11 7v6',
  snap: 'M4 5v9a8 8 0 0 0 16 0V5h-5v9a3 3 0 0 1-6 0V5zM4 9h5m6 0h5',
  line: 'M2 18L22 6M2 22l20-12',
  target: 'M3 12h18M12 3v18M5 12a7 7 0 1 1 14 0 7 7 0 0 1-14 0',
  text: 'M4 7V4h16v3M12 4v16M8 20h8',
  leftadd: 'M3 3v18M9 6h12v13H9zM7 12H1M4 9v6',
  rightadd: 'M21 3v18M3 6h12v13H3zM17 12h6M20 9v6',
});
const sep = '<span class="sep"></span>',
  textBtn = (icon, label, fn, off = false, cls = '') =>
    `<button class="${cls}" onclick="${fn}" ${off ? 'disabled' : ''} title="${label}">${ic(icon)}${label}</button>`;
const opt = (n, t, flag = false) => `<option value="${n}" ${flag ? 'selected' : ''}>${t}</option>`;
// Preserve format 1's original pen when NewLine changes the on-screen line width.
let viewPen;
function screenPen() {
  return workbench && viewPen != null ? viewPen : db.pen;
}
function penSet(value, refresh = true) {
  let n = Number(String(value).replace(',', '.'));
  if (n >= 0.35 && n <= 4) {
    if (workbench) viewPen = Math.round(n * 100) / 100;
    else {
      db.pen = Math.round(n * 100) / 100;
      persist();
    }
    draw();
  } else if (refresh) toast('Допустимая толщина от 0,35 до 4 пикселей');
  if (refresh && $('pen')) $('pen').value = screenPen();
  if (workbench && $('pen') && +$('pen').value === screenPen()) $('pen').defaultValue = $('pen').value;
}
function cfgField(n, label, tip) {
  let value = cfg()[n];
  return `<label title="${tip}">${label}<input type="number" aria-label="${tip}" min="0" name="${n}" value="${
    Number.isFinite(value) ? value : ''
  }" oninput="configure(this)" onkeydown="if(event.key==='Enter')applyCfg()"></label>`;
}
let jobOptionsOpen = false;
function toggleJobOptions() {
  if (pending) return toast('Примените параметры листа кнопкой ✓ или клавишей Enter.');
  jobOptionsOpen = !jobOptionsOpen;
  $('jobOptions').setAttribute('aria-expanded', String(jobOptionsOpen));
}
function toggleMore() {
  wide = !wide;
  bars();
  $('moreToggle').focus({ preventScroll: true });
}

function bars() {
  if (listMode) {
    $('tools').innerHTML = optionsBar(cfg());
    return;
  }
  let p = a[pick],
    cut = sheetPage(pg),
    c = cfg();
  const brand = workbench ? '' : `${switcher()}${sep}<b class="brand">${ic('layers')} Zhihaz <em>CAD</em></b>${sep}`;
  const gridControls = `<button id="gridToggle" title="Показать или скрыть сетку · G" aria-pressed="${gridOn}" class="${
    gridOn ? 'sel' : ''
  }" onclick="toggleGrid()">${ic('grid')}Сетка</button>${
    gridOn
      ? `<label title="Шаг сетки в миллиметрах"><input id="gridMm" type="number" aria-label="Шаг сетки" min="1" max="10000" value="${gridMm}" onchange="gridSpacing(this)" onkeydown="if(event.key==='Enter')this.blur()">мм <span id="gridStride" title="При отдалении показана каждая N-я линия"></span></label>`
      : ''
  }`;
  const penControls = `<label class="pen">${ic('line')} Контур <input id="pen" type="number" step="0.05" min="0.35" max="4" value="${
    screenPen()
  }" aria-label="Толщина линии, пиксели" oninput="penSet(this.value,false)" onchange="penSet(this.value)" onkeydown="if(event.key==='Enter')this.blur()"> px</label>${btn(
    'down',
    'Толщина линии',
    'penMenu(this)'
  )}${sep}`;
  $('bar').innerHTML = `${brand}${btn(
    'folder',
    'Открыть заказ',
    'orders()'
  )}<select id="order" aria-label="Заказ" onchange="switchOrder(+this.value)">${sets
    .map((x, i) => opt(i, '№ ' + x.num + ' · ' + x.name, i === db.o))
    .join('')}</select>${btn('paper', 'Лист согласования', 'sheet()')}${input.canExport ? btn('download','Скачать чертёж · SVG или DXF','drawingMenu(this)') : ''}${sep}${btn(
    'undo',
    'Отменить · Ctrl+Z',
    'undo()',
    false,
    !undoStack.length
  )}${btn('redo', 'Повторить · Ctrl+Shift+Z', 'undo(true)', false, !future.length)}${sep}
 ${btn(
   'minus',
   'Уменьшить',
   'zoom(.8)'
 )}<input id="zoomVal" title="Масштаб относительно вписанного вида" aria-label="Масштаб" onchange="setZoom(this.value)" onkeydown="if(workbench && event.key==='Enter')this.blur()" value="${Math.round(
    view * 100
  )}%">${btn('plus', 'Увеличить', 'zoom(1.25)')}${btn('fit', 'Вписать всё · F', 'fit()')}${sep}
 ${workbench ? '' : gridControls}${btn('ruler', 'Размеры · D', 'toggle(0)', dims)}${btn('text', 'Номера деталей', 'toggle(1)', labels)}${btn(
    'layers',
    'Фрезеровки',
    'toggle(2)',
    geometry
  )}${btn('wood', 'Показать материал', 'toggle(3)', paint)}${sep}
 ${workbench ? '' : penControls}${textBtn('dup', ro ? 'Рабочая копия' : 'Фасады', 'work()', false, workbench ? 'pageMode' : '')}${textBtn(
    'nest',
    'Новый раскрой',
    'batch()',
    false,
    'blue'
  )}<span class="grow"></span>
 ${btn('alert', 'Проверки заказа', 'showDock(1)', dock === 1)}${btn(
    'cube',
    'Просмотр в 3D',
    'showDock(2)',
    dock === 2
  )}${btn('dock', 'Панель объектов · Tab', 'toggleDock()')}${workbench
    ? `<button id="moreToggle" aria-controls="more" aria-expanded="${wide}" title="Дополнительные инструменты и параметры листа" onclick="toggleMore()">Ещё ${ic(wide ? 'up' : 'down')}</button>`
    : btn(
    wide ? 'up' : 'down',
    wide ? 'Свернуть инструменты' : 'Дополнительные инструменты',
    'wide=!wide;bars()',
    wide
  )}`;
  $('more').hidden = !wide;
  const viewControls = workbench ? gridControls + penControls : '';
  $('more').innerHTML = wide
    ? `${viewControls}<label>Вариант <select onchange="activate(+this.value)">${doc.vs
        .slice(1)
        .map((x, i) => opt(i + 1, esc(x.title), i + 1 === doc.v))
        .join('')}</select></label>${textBtn('plus', 'Новый вариант', 'cloneDlg()')}${sep}${textBtn(
        'eye',
        'Исходный заказ',
        'orderCard()'
      )}${textBtn('chat', 'Комментарий', 'commentDlg()', ro)}${textBtn(
        'history',
        'Вернуть параметры',
        'resetOne(pick)',
        ro
      )}${textBtn(
        'layers',
        'Применить к позиции',
        'allDlg()',
        ro || p.n === 1 || !!issue(p) || siblings(p).every((x) => same(x, p))
      )}${sep}${textBtn('list', 'Все страницы', 'allPages()')}${btn('gear', 'Справка по управлению', 'help()')}`
    : viewControls;
  $('tools').classList.toggle('sheetActive', workbench && !!cut);
  $('tools').innerHTML = `${optionsBar(c)}${cut ? allowSwitch() : ''}${sep}${btn(
    'snap',
    'Привязка при переносе',
    'snap=!snap;bars()',
    snap
  )}
 ${sep}${btn('group', 'Сгруппировать · Ctrl+G', 'makeGroup()', false, marked.size < 2 || !!selectedGroups().length)}
 ${btn('ungroup', 'Разгруппировать · Ctrl+Shift+G', 'splitGroups()', false, !selectedGroups().length)}
 ${
   swapReady()
     ? `<button id="swapParts" title="Поменять местами две выделенные детали" onclick="swapSelected()">${ic(
         'swap'
       )}Поменять местами</button>`
     : ''
 }
 ${marked.size ? `<button class="sel" onclick="clearPick()" title="Снять выделение">Выбрано ${marked.size} ×</button>` : ''}


 <label>Шаг <input aria-label="Шаг смещения" type="number" min="1" value="${step}" onchange="step=clamp(Math.round(+this.value),1,1000);this.value=step;if(workbench)this.defaultValue=this.value" onkeydown="if(workbench && event.key==='Enter')this.blur()"></label>${sep}
 ${
   cut
     ? textBtn('nest', 'Переразложить', 'batch(1)') +
       btn('rotate', 'Повернуть · R', 'turn()', false, !activePick || !onPage(pick) || (!pg.turn && !allowViolations)) +
       btn('minus', 'Снять с листа · Delete', 'dropPart(pick)', false, !activePick || !onPage(pick))
     : ''
 }
 ${
   activePick
     ? ` <b>${id(p)}</b> <span>${workbench ? '· ' : ''}${size(p)} × ${finish(p).t}</span>
 ${textBtn('tool', name(p), ro ? 'work();catalog()' : 'catalog()', false, 'millingName')}${btn(
         'chat',
         'Комментарий',
         'commentDlg()',
         !!p.note,
         ro
       )}`
     : '<span class="pickHint">Нет выделения</span>'
 }
 <span class="grow"></span>${
   ro
     ? '<span class="muted">' + ic('lock') + ' Оригинал</span>'
     : pg.kind === 'alt'
     ? textBtn('ok', 'Применить копию', 'useAlt()')
     : workbench ? `<span class="variantTitle" title="${esc(book.title)}">${esc(book.title)}</span>` : esc(book.title)
 }`;
  if (gridOn && bounds && $('gridStride')) {
    let n = 1;
    while (scale * gridMm * n < 7) n *= 2;
    $('gridStride').textContent = n === 1 ? '' : '×' + n;
  }
  $('rail').innerHTML =
    '<button class="mobileList icon" aria-label="Объекты" onclick="toggleDock()">' +
    ic('list') +
    '</button>' +
    btn('cursor', 'Выбор рамкой · V. Shift добавляет, Ctrl переключает', "setMode('pick')", mode === 'pick') +
    btn('hand', 'Панорама · H', "setMode('hand')", mode === 'hand') +
    btn('zoomIn', 'Масштаб рамкой · Z', "setMode('zoom')", mode === 'zoom') +
    btn('fit', 'Весь заказ · F', 'fit()') +
    btn('target', 'Вписать деталь · Enter', 'focusPart()', solo, !activePick) +
    sep +
    btn('ruler', 'Размеры', 'toggle(0)', dims) +
    btn('text', 'Номера', 'toggle(1)', labels) +
    btn('line', 'Толщина контуров', 'penMenu(this)') +
    sep +
    btn('tool', 'Фрезеровка', 'showDock(0)', dock === 0) +
    btn('cube', 'Объёмный вид', 'showDock(2)', dock === 2) +
    btn('nest', 'Раскрой', 'showDock(3)', dock === 3) +
    sep +
    btn('plus', 'Добавить лист после', 'insert(tab+1)') +
    btn('dup', 'Дублировать страницу', 'duplicate()') +
    '<span class="grow"></span><button onclick="help()" title="Справка">?</button>';
}
function saveNow() {
  toast('Нажмите «Сохранить» в панели проекта ERP');
}
function toggleDock() {
  $('app').classList.toggle('collapsed');
}
function showDock(d) {
  $('app').classList.remove('collapsed');
  dock = d;
  bars();
  inspector();
  $('props').scrollTop = 0;
}
function toolInfo() {
  let p = a[pick],
    r = recipes[p.k];
  return `<div class="block"><div class="row spread"><b>Деталь ${id(p)}</b><span>${size(p)} × ${finish(p).t} мм</span></div>
 <div class="kv"><span>Фрезеровка</span><b>${name(p)}</b><span>Исполнение</span><span>${drawingLabel(p) || r[1]}</span>${
    p.m
      ? `<span>Поле, мм</span><div class="row"><input type="range" min="${r[3]}" max="${r[4]}" value="${
          p.m
        }" oninput="preview(this.value)" onchange="setMargin(+this.value)" ${
          ro ? 'disabled' : ''
        }><input id="margin" type="number" min="${r[3]}" max="${r[4]}" value="${p.m}" onchange="setMargin(+this.value)" ${
          ro ? 'disabled' : ''
        }></div>`
      : ''
  }<span>Основа</span><span>${partMaterial(p)} · ${p.edge || '—'}</span><span>Плёнка</span><span>${filmLabel(
    p
  )}</span><span>Раскрой</span><span>${workbench ? assignmentLabel(pick) : own(pick) ? title(own(pick)) : 'Свободна'}</span></div>
 ${issue(p) ? '<div class="flag">' + issue(p) + '</div>' : ''}${p.note ? '<div class="note">' + esc(p.note) + '</div>' : ''}
 ${ro ? textBtn('dup', 'Открыть рабочую копию', 'work()') : textBtn('tool', 'Выбрать фрезеровку', 'catalog()')}</div>
 ${clearanceInfo(true)}<div class="block"><b>Слои чертежа</b>${[
   ['Контуры', '#000000', true],
   ['Фрезеровки', '#000000', geometry],
   ['Размеры', '#087161', dims],
   ['Номера деталей', '#087161', labels],
 ]
   .map(
     ([n, c, b], i) =>
       `<label class="row"><input type="checkbox" ${b ? 'checked' : ''} ${
         i ? 'onchange="toggle(' + [0, 2, 0, 1][i] + ')"' : 'disabled'
       }><i style="background:${c}"></i>${n}</label>`
   )
   .join('')}</div>`;
}
function nestInfo() {
  let o = onPage(pick),
    realList = book.pages.filter(real),
    l = pg;
  if (o && validSide(selectionFor(pick))) o = limits(pagePositions(selectionFor(pick)));
  if (!sheetPage(l))
    return `<div class="block"><b>${workbench && db.o >= orderCount ? 'Общий раскрой' : 'Раскрой заказа'}</b><div>Листов ${workbench ? sheetsForBook() : realList.length} · свободно ${free().length} из ${
      a.length
    }</div>${textBtn('nest', 'Разложить остаток', 'batch()', !free().length)}${textBtn(
      'plus',
      'Новый пустой лист',
      'insert(book.pages.length)'
    )}${textBtn('list', 'Все страницы', 'allPages()')}</div>`;
  let pct = (occupied(l) / (l.w * l.h)) * 100;
  return `<div class="block"><div class="row spread"><b>${title(pg)}</b><b>${pct.toFixed(1)} %</b></div>
 <div>${esc(db.presets[l.profile].name)} · зазор ${l.g} мм</div><div>Лист ${l.w} × ${l.h}${
    l.items.length ? ' × ' + l.items[0].t : ''
  } мм</div>${motionButton('page',tab,l.items.length)}<div>На листе ${amount(l.items)}${workbench ? '' : ' · осталось ' + leftAt(tab).length}</div>
 ${l.kind === 'alt' ? '<div class="flag">Сравнение · без списания деталей</div>' : ''}${violationInfo(l)}
 <div class="row">${textBtn('nest', 'Разложить', 'batch(1)')}${textBtn('plus', 'Следующий', 'insert(tab+1)')}</div></div>
 ${clearanceInfo()}
 ${
   activePick
     ? ` <div class="block"><div class="row spread"><b>${
         groupAt(pick) ? 'Группа ' + groupAt(pick).id : '№ ' + id(a[pick])
       }</b>${groupAt(pick) ? groupDims(pick) : size(a[pick])} мм</div>
 ${
   o
     ? `<div class="row xy"><label>X <input type="number" step="any" id="mx" value="${
         o.x
       }" onkeydown="if(event.key==='Enter')moveXY()"></label><label>Y <input type="number" step="any" id="my" value="${
         o.y
       }" onkeydown="if(event.key==='Enter')moveXY()"></label>${btn(
         'ok',
         'Применить координаты',
         'moveXY()'
       )}</div><small>От левого верхнего угла листа, мм</small>
 <div class="row">${textBtn('rotate', '90°', 'turn()', !pg.turn && !allowViolations)}${textBtn(
         'minus',
         'Снять с листа',
         'dropPart(pick)'
       )}</div>
 ${
   real(pg) && realList.length > 1
     ? `<select aria-label="Перенести деталь" onchange="transfer(+this.value)"><option disabled selected>Перенести на лист…</option>${book.pages
         .map((p, i) => (real(p) && p !== pg ? opt(i, title(p)) : ''))
         .join('')}</select>`
     : ''
 }`
     : ''
 }${addRemaining()}</div>`
     : ''
 }
 <div class="block"><small>Выделяйте рамкой. Правая кнопка — группировка. Стрелки сдвигают на заданный шаг. Alt отключает привязку.</small>${textBtn(
   'list',
   'Управление страницами',
   'allPages()'
 )}</div>`;
}
function inspector() {
  large = false;
  spin = null;
  viewObserver?.disconnect();
  const risk=sheetPage(pg)?sheetClearance(pg,a):null;
  const checks=errors().length+(risk?risk.events.length+risk.missing.size+Number(risk.limited):0);
  $('tabs').innerHTML = ['Свойства', 'Проверки', '3D', 'Раскрой']
    .map(
      (t, i) =>
        `<button class="${dock === i ? 'sel' : ''}" onclick="showDock(${i})">${t}${
          i === 1 && checks ? ' ' + checks : ''
        }</button>`
    )
    .join('');
  if (!activePick && (dock === 0 || dock === 2)) {
    $('props').innerHTML = '<div class="noPick">Выберите деталь на холсте или в списке.</div>';
    return;
  }
  if (dock === 2) return modelPanel();
  $('props').innerHTML = dock === 3 ? nestInfo() : dock === 1 ? issueList() : toolInfo();
}
// Names are already escaped by the ERP adapter. Only numeric indices enter attributes.
const millValues = {};
const millFilters = { cad: '', jobs: '' };
function millOptions(mode) {
  const values = (millValues[mode] = [...new Set(a.map(name))].sort((a, b) => a.localeCompare(b, 'ru')));
  if (millFilters[mode].startsWith('=') && !values.includes(millFilters[mode].slice(1))) millFilters[mode] = '';
  const options = [
    ['', 'Все фрезеровки'],
    ['mill', 'С фрезеровкой'],
    ['modern', 'Модерн'],
    ...values.map((n) => ['=' + n, '· ' + n]),
  ];
  return options.map(([key, label], i) => opt(i, label, millFilters[mode] === key)).join('');
}
function millChange(mode, select) {
  const i = select.selectedIndex;
  millFilters[mode] = i < 3 ? ['', 'mill', 'modern'][i] : '=' + millValues[mode][i - 3];
  if (mode === 'cad') tree();
  else listData();
}
function millMatch(filter, value) {
  if (!filter) return true;
  const modern = /^(модерн|modern)$/iu.test(value.trim());
  if (filter === 'modern') return modern;
  if (filter === 'mill') return !modern && !/^(без фрезеровки|не указана|—|)$/iu.test(value.trim());
  return filter === '=' + value;
}
// ERP membership belongs to a source position. Keep it outside books, history and exports.
let bazisMarks = {};
const bazisLabels = {
  used: ['БР', ' · Позиция в наборах Базис-раскроя. Конкретные экземпляры не указаны.'],
  pending: ['БР …', ' · Проверяем наборы Базис-раскроя…'],
  unknown: ['БР ?', ' · Не удалось проверить наборы Базис-раскроя.'],
};
function bazisLayout({ w, h, sheet }) {
  if (w >= 26 && h >= (sheet ? 48 : 25)) return { horizontal: true, height: 12 };
  if (w >= 13 && h >= (sheet ? 68 : 50)) return { vertical: true, height: 25 };
  return { height: Math.min(h, w < 10 ? 16 : 3) };
}
function bazisBadge(p, box) {
  if (!workbench || p.milling !== 'Модерн') return '';
  const state = bazisMarks[p.detailId] || 'none';
  const attrs = `data-br="${p.detailId}" data-mark="${state}" class="brMark"`;
  const label = bazisLabels[state]?.[0] || '';
  if (!box) return `<span ${attrs}>${label}</span>`;
  const { x, y, w, h } = box;
  const { horizontal, vertical, height } = bazisLayout(box);
  const transform = vertical ? `translate(${x + w - 1} ${y + h - 25}) rotate(90)` :
    `translate(${x + Math.max(0, w - 25)} ${y + Math.max(0, h - 12)})`;
  const shape = horizontal || vertical
    ? `<rect width="24" height="11" rx="2"/>${svgTxt(12, 8.5, label, 'white', 9)}`
    : `<rect x="${x + w - Math.min(w, 22)}" y="${y + h - height}"
         width="${Math.min(w, 22)}" height="${height}"/>`;
  return `<g ${attrs} pointer-events="none" transform="${horizontal || vertical ? transform : ''}">${shape}</g>`;
}
// Sheet neighbours may be less than a pixel apart. Keep text in its own part
// and reserve badge space even while the asynchronous Bazis reply is pending.
function sheetPartText(box, label, size, angle, repeatHeight, modern) {
  const { x, y, w, h } = box;
  const inset = Math.max(repeatHeight, modern ? bazisLayout(box).height : 0) + 1;
  const room = h - 2 * inset;
  if (room < 8 || w <= 16) return '';
  const number = label && angle ? label + ' ↻' : label;
  const fitFont = (text, max) => text ? Math.min(max, (w - 4) / (text.length * (text.includes(' · ') ? 1.1 : 0.75))) : 0;
  const font = Math.min(clamp(Math.min(w / 6, h / 3.6), 6, 11), room / 1.6);
  const numberFont = fitFont(number, font);
  const sizeFont = fitFont(size, font - 1);
  const showNumber = numberFont >= 5;
  const showSize = sizeFont >= 5 && (!label || (showNumber && room >= (numberFont + sizeFont) * 1.6));
  if (!showNumber && !showSize) return '';
  const line = (text, fs, center) => svgTxt(w / 2, center + fs * 0.33, text, '#005b51', fs);
  return `<svg class="printlabel" x="${x}" y="${y + inset}" width="${w}" height="${room}" overflow="hidden" pointer-events="none">${
    showNumber ? line(number, numberFont, room / 2 - (showSize ? sizeFont * 0.8 : 0)) : ''
  }${
    showSize ? line(size, sizeFont, room / 2 + (showNumber ? numberFont * 0.8 : 0)) : ''
  }</svg>`;
}
function bazisTip(p) {
  return workbench ? bazisLabels[bazisMarks[p.detailId]]?.[1] || '' : '';
}
function updateBazis(marks) {
  bazisMarks = workbench ? marks : {};
  // A reply may arrive while editing zoom, dragging or looking at a different book.
  // Match rendered slots by source detail, never by the active book's local index.
  for (const badge of document.querySelectorAll('.brMark, .partCallout[data-br]')) {
    const state = bazisMarks[badge.dataset.br] || 'none';
    const old = badge.dataset.mark;
    if (state === old) continue;
    badge.dataset.mark = state;
    if (badge.classList.contains('partCallout')) continue;
    const [label, tip] = bazisLabels[state] || ['', ''];
    const previous = bazisLabels[old]?.[1] || '';
    const describe = value => (previous && value.endsWith(previous) ? value.slice(0, -previous.length) : value) + tip;
    if (badge.tagName === 'SPAN') {
      badge.textContent = label;
      const row = badge.closest('[data-row],[data-job]');
      if (row) row.title = describe(row.title);
    } else {
      const group = badge.parentNode;
      const text = badge.querySelector('text');
      if (text) text.textContent = label;
      const title = group.querySelector('title');
      title.textContent = describe(title.textContent);
      group.setAttribute('aria-label', describe(group.getAttribute('aria-label')));
    }
  }
}
function tree() {
  $('cadMill').innerHTML = millOptions('cad');
  const byKey = placementIndex(),
    remaining = new Set(workbench ? free(byKey) : leftAt(tab));
  const risk=sheetPage(pg)?sheetClearance(pg,a):null;
  let faults = sheetPage(pg) ? geometryNotes(pg, a) : new Map();
  $('tree').classList.toggle('mixed', db.o >= orderCount);
  let q = $('query').value.toLowerCase(),
    scope = $('scope');
  if (!scope.options.length)
    scope.innerHTML =
      opt('all', 'Все детали') +
      opt('free', 'Свободные') +
      (sheetPage(pg) ? opt('here', 'На листе') + (workbench ? '' : opt('rest', 'Остаток')) : '') +
      (workbench ? opt('repeat', 'Повторные') : '') +
      opt('picked', 'Выбрано');
  let list = all().filter(
    (i) =>
      millMatch(millFilters.cad, name(a[i])) &&
      [id(a[i]), size(a[i]), name(a[i]), partMaterial(a[i])].join(' ').toLowerCase().includes(q) &&
      { all: true, free: !byKey.has(localKey(i)), repeat: byKey.get(localKey(i))?.length > 1, here: !!onPage(i), rest: remaining.has(i), picked: checkedForCut(i) }[
        scope.value
      ]
  );
  $('counter').textContent = '· ' + list.length + ' / ' + a.length;
  $('fold').innerHTML = btn('x', 'Скрыть панель', 'toggleDock()');
  let available = list;
  $('tree').innerHTML =
    `<div class="obj head"><input aria-label="Отметить видимые" type="checkbox" ${
      available.length && available.every(checkedForCut) ? 'checked' : ''
    } onchange="markList([${available}],this.checked)"><span>Поз.</span><span>Ш × В</span><span>Материал</span><span>Фрезеровка</span><span>Лист</span></div>` +
    treeNodes(list, byKey, (i) => {
      let p = a[i],
        links = byKey.get(localKey(i)) || [];
      let localSheets = links.filter((t) => t.j === db.o).map((t) => book.pages.filter(real).indexOf(t.p) + 1);
      let n = localSheets.length
        ? localSheets.join(',') + (links.length > localSheets.length ? ' +' : '')
        : links.length
        ? sets[links[0].j].num
        : '';
      return `<div class="obj ${activePick && i === pick ? 'selected' : ''}" data-row="${i}" data-error="${faults.has(
        i
      )}" title="${partInfo(p)} · ${links.length ? links.map(workbench ? placementName : sheetName).join(', ') : 'Свободна'}${reason44(
        faults,
        i
      )}${clearanceTip(risk,i)}${bazisTip(p)}" onclick="rowPick(${i},event)" ondblclick="jump(${i})">
 <input type="checkbox" aria-label="Для раскроя ${id(
   p
 )}" onclick="event.stopPropagation()" onchange="markList([${i}],this.checked)" ${checkedForCut(i) ? 'checked' : ''}>
 <b>${id(p)}</b><span>${p.w}×${p.h}</span><span class="material">${partMaterial(p)}</span><span class="ell millName ${
        finish(p).t !== 16 || !/^МДФ/i.test(p.base) ? 'special' : ''
      } ${name(p) === 'Модерн' ? 'modern' : ''} ${issue(p) ? 'flag' : ''}">${bazisBadge(p)}${name(p)}</span>${
        workbench && links.length > 1 ? repeatButton(i, links.length) : '<span class="ln ell">' + (n || '–') + '</span>'
      }</div>`;
    }) +
    (list.length ? '' : '<p class="pad">Нет совпадений</p>');
}
// Only an explicit CAD selection edits the Jobs checklist. Navigation and group focus are temporary.
function checkedForCut(i) {
  return workbench ? listSelection.has(localKey(i)) : marked.has(i);
}
function checkedIds() {
  return all().filter(checkedForCut);
}
function selectChecks() {
  marked = explicitMarks = new Set(checkedIds());
}
function editChecks(remove, add) {
  if (!workbench || listMode || input.readOnly) return true;
  const next = new Set(listSelection);
  for (const i of remove) next.delete(localKey(i));
  for (const i of add) next.add(localKey(i));
  if (next.size > 1000) {
    toast('Можно отметить до 1 000 деталей. Снимите часть отметок и повторите выбор.');
    return false;
  }
  if (next.size !== listSelection.size || [...next].some((key) => !listSelection.has(key))) {
    listSelection = next;
    rememberPanel();
  }
  return true;
}
function markList(ids, b) {
  if (workbench) {
    const members = expandIds(ids);
    if (!editChecks(b ? [] : members, b ? members : [])) return render();
    selectChecks();
  }
  setMarks(ids, b);
}
function reveal() {
  $('tree').querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  $('pages').querySelector('.current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
// A sheet jump can rebuild the tree under the pointer, even into a different book.
let firstRowKey;
function guardRowClick(e) {
  if (!workbench) return;
  const row = e.target.closest('[data-row]');
  const key = row && localKey(Number(row.dataset.row));
  if (e.detail <= 1) firstRowKey = key;
  else if (firstRowKey && firstRowKey !== key) {
    e.preventDefault();
    e.stopPropagation();
  }
}
$('tree').addEventListener('click', guardRowClick, true);
$('tree').addEventListener('dblclick', guardRowClick, true);
function rowPick(i, e) {
  if (workbench && !canLeaveView()) return;
  if (e.shiftKey || e.ctrlKey || e.metaKey) {
    extendClick(i, e.shiftKey);
    return;
  }
  marked.clear();
  selectPart(i);
}
function extendClick(i, add) {
  if (workbench) {
    const anchor = clickedPick && activePick ? expandIds([pick]) : [];
    const enable = add || !(checkedForCut(i) || anchor.includes(i));
    return markList(enable ? [i, ...anchor] : [i], enable);
  }
  if (clickedPick && activePick && !marked.size) marked = new Set(expandIds([pick]));
  markList([i], add || !marked.has(i));
}
function selectPart(i, enter = false) {
  if (workbench && !solo && sheetPage(pg) && !onPage(i) && usedAnywhere(i))
    return jumpToAssigned(i);
  activePick = true;
  clickedPick = true;
  pick = i;
  if (dock === 1) dock = 0;
  if (groupAt(i)) marked = new Set(expandIds([i]));
  if (!workbench && !solo && sheetPage(pg) && !onPage(i) && !leftAt(tab).includes(i) && own(i))
    return go(book.pages.indexOf(own(i)), i);
  render();
  let b = cache.find((q) => q.i === i);
  if (b && (b.x < 0 || b.y < 0 || b.x + b.w > canvas.clientWidth || b.y + b.h > canvas.clientHeight)) {
    if (b.w > canvas.clientWidth || b.h > canvas.clientHeight) fit();
    else {
      pan[0] += canvas.clientWidth / 2 - b.x - b.w / 2;
      pan[1] += canvas.clientHeight / 2 - b.y - b.h / 2;
      draw();
    }
  }
  if (enter) reveal();
}
function jump(i) {
  // The browser still dispatches dblclick when both row clicks were refused.
  if (workbench && !canLeaveView()) return;
  if (usedAnywhere(i) && !onPage(i)) jumpToAssigned(i);
  else {
    activePick = true;
    pick = i;
    focusPart();
  }
}
function statusLine() {
  if (workbench) {
    $('status').innerHTML = placementStatus();
    return;
  }
  if (listMode) {
    $('status').innerHTML = `<span>Черновик ERP</span><span>Заказ № ${s.num}</span><span>${
      listRefs.length
    } листов всего · ${listRefs.reduce((n, r) => n + r.p.items.length, 0)} размещений</span><span>Свободно ${
      free().length
    } из ${a.length}</span><span class="grow"></span><span class="optional">F6 · CAD / Задания</span><span>мм</span>`;
    return;
  }
  $('status').innerHTML = `<span>Черновик ERP</span><span>№ ${s.num} · ${a.length} шт.</span><span class="optional">${
    ro ? 'Оригинал · только чтение' : title(pg)
  }${sheetPage(pg) ? ' · на листе ' + amount(pg.items) + ' · остаток ' + leftAt(tab).length : ''}</span><span>Свободно ${
    free().length
  }${
    marked.size ? ' · выбрано ' + marked.size : ''
  }</span>${selectedAreaText()}<span class="grow"></span><span id="coords">X —　Y —</span><span class="optional">мм</span>`;
}
function reportView() {
  if (input.externalOrderList)
    port.postMessage({
      type: 'display',
      jobs: listMode,
      index: listMode ? db.o : 0,
      selection: listMode
        ? undefined
        : {
            order: db.o, variant: doc.v, page: tab, pick, activePick, clickedPick,
            // ERP uses ids for adding positions, marked only for restoring local CAD operations.
            ids: workbench ? checkedIds() : [...marked],
            ...(workbench ? { marked: [...marked], explicit: marked === explicitMarks } : {}),
          },
    });
}
function render() {
  if (workbench && $('popup').querySelector('.placementList')) hideMenu();
  reportView();
  $('libraryDefs').innerHTML = defs();
  if (listMode) {
    viewObserver?.disconnect();
    large = false;
    spin = null;
    listRender();
    return;
  }
  bars();
  tree();
  inspector();
  pageStrip();
  statusLine();
  draw();
}

const canvas = $('drawing'),
  svgTxt = (x, y, t, c = '#236354', size = 10, anchor = 'middle') =>
    `<text x="${x}" y="${y}" font-size="${size}" text-anchor="${anchor}" fill="${c}">${t}</text>`;
function scheme(p, w, h, always = false) {
  if (listMode && drawing(p)?.kind !== 'assigned') return '';
  if (!geometry && !always) return '';
  if (p.k === 7) {
    let paths = geometryByRow[p.row] || [];
    return paths
      .map((path) => `<path d="M${path.points.map((pt) => pt.x + ' ' + (p.h - pt.y)).join('L')}${path.closed ? 'Z' : ''}"/>`)
      .join('');
  }
  let { k, m } = p,
    rect = (d, x = d, y = d, u = w - 2 * d, v = h - 2 * d) => `<rect x="${x}" y="${y}" width="${u}" height="${v}"/>`;
  if (k === 1 || k === 4) return rect(m) + (k === 4 ? rect(m + 15) : '');
  if (k === 2) {
    let u = (w - 2 * m - 30) / 2,
      v = (h - 2 * m - 30) / 2;
    return [0, 1, 2, 3].map((i) => rect(m, m + (i % 2) * (u + 30), m + Math.floor(i / 2) * (v + 30), u, v)).join('');
  }
  if (k === 3 || k === 5) {
    let n = Math.max(2, Math.round((w - 36) / (k === 3 ? 19 : 36)));
    return `<path d="${Array.from({ length: n + 1 }, (_, i) => 'M' + (18 + ((w - 36) * i) / n) + ' 0V' + h).join('')}"/>`;
  }
  return '';
}
// Optimise line breaks while preserving the original instance sequence.
function rows(ids, W, H) {
  if (!ids.length) return { slots: [], f: 1 };
  const n = ids.length;
  let g = clamp(W / 48, 6, 25),
    v = clamp(H / 17, 18, 42);
  // On a narrow board the gaps alone can fill every row. Reserve at
  // least half of each cell for the part in that case, even at 1000 copies.
  if (workbench && Math.floor(W / g) * Math.floor(H / v) < n) {
    const columns = clamp(Math.ceil(Math.sqrt(n * W / H)), 1, n);
    g = Math.min(g, W / (2 * columns));
    v = Math.min(v, H / (2 * Math.ceil(n / columns)));
  }
  function solve(f) {
    let dp = [0],
      prev = [],
      balance = [0];
    for (let end = 1; end <= n; end++) {
      let w = 0,
        h = 0;
      dp[end] = Infinity;
      for (let j = end - 1; j >= 0; j--) {
        let p = a[ids[j]];
        w += p.w * f + (j === end - 1 ? 0 : g);
        h = Math.max(h, p.h * f);
        if (w > W) break;
        let cost = dp[j] + h + (j ? v : 0);
        let score = balance[j] + (W - w) ** 2;
        if (cost < dp[end] - 0.001 || (Math.abs(cost - dp[end]) < 0.001 && score < balance[end])) {
          dp[end] = cost;
          prev[end] = j;
          balance[end] = score;
        }
      }
    }
    return { prev, height: dp[n] };
  }
  let low = 0,
    high = Math.min(W / Math.max(...ids.map((i) => a[i].w)), H / Math.max(...ids.map((i) => a[i].h)));
  for (let i = 0; i < 23; i++) {
    let f = (low + high) / 2;
    if (solve(f).height <= H) low = f;
    else high = f;
  }
  let f = low * 0.975,
    layout = solve(f),
    groups = [],
    slots = [];
  for (let i = n; i > 0; ) {
    let start = layout.prev[i];
    groups.unshift(ids.slice(start, i));
    i = start;
  }
  let gapY = groups.length > 1 ? Math.min(v * 1.6, v + (H - layout.height) / (groups.length - 1)) : 0;
  let y = (H - layout.height - (groups.length - 1) * (gapY - v)) / 2;
  for (let group of groups) {
    let rowH = Math.max(...group.map((i) => a[i].h * f)),
      content = group.reduce((sum, i) => sum + a[i].w * f, 0);
    let gx = group.length === 1 ? 0 : Math.min(g * 1.55, (W - content) / (group.length - 1));
    let x = 0;
    for (let i of group) {
      let p = a[i];
      slots.push({ i, x, y: y + rowH - p.h * f, w: p.w * f, h: p.h * f });
      x += p.w * f + gx;
    }
    y += rowH + gapY;
  }
  return { slots, f };
}
let center = [0, 0],
  bounds = null;
let gridOn = false,
  gridMm = 100;
function toggleGrid() {
  gridOn = !gridOn;
  bars();
  draw();
}
function gridSpacing(input) {
  if (input.value && input.validity.valid) gridMm = +input.value;
  else {
    input.value = gridMm;
    toast('Укажите шаг сетки от 1 до 10 000 мм');
  }
  if (workbench) input.defaultValue = input.value;
  draw();
}
function gridSVG(x0, y0, left, top, right, bottom) {
  if (!gridOn) return '';
  // Skip subdivisions too close together to distinguish at the current zoom.
  let interval = gridMm * scale,
    stride = 1;
  while (interval * stride < 7) stride *= 2;
  let stepPx = interval * stride;
  const info = $('gridStride');
  if (info) info.textContent = stride === 1 ? '' : '×' + stride;
  if (left >= right || top >= bottom) return '';
  let path = ['', ''];
  for (let k = Math.ceil((left - x0) / stepPx); k <= Math.floor((right - x0) / stepPx); k++) {
    let x = (x0 + k * stepPx).toFixed(2);
    path[k % 5 === 0 ? 1 : 0] += 'M' + x + ' ' + top + 'V' + bottom;
  }
  for (let k = Math.ceil((top - y0) / stepPx); k <= Math.floor((bottom - y0) / stepPx); k++) {
    let y = (y0 + k * stepPx).toFixed(2);
    path[k % 5 === 0 ? 1 : 0] += 'M' + left + ' ' + y + 'H' + right;
  }
  return `<g id="guideGrid" pointer-events="none" fill="none" aria-hidden="true" data-pitch="${stepPx}" stroke-width=".55"><path stroke="#d4dfe8" d="${path[0]}"/><path stroke="#a9becf" d="${path[1]}"/></g>`;
}
// The labels outside parts share the same screen space as group headings.
// Place the selected number first, then omit dimensions before hiding a number.
function outsideLabels(items, obstacles, W, H) {
  let out = '';
  for (const { box, label, size, selected, badgeId } of items.sort((a, b) => Number(b.selected) - Number(a.selected))) {
    const { x, y, w, h } = box;
    if (x + w < 0 || y + h < 0 || x >= W || y >= H) continue;
    const cx = x + w / 2, bottom = y + h;
    const fits = r => r.x >= 1 && r.y >= 1 && r.x + r.w < W - 1 && r.y + r.h < H - 1 &&
      !obstacles.some(o => intersects(o, r, 1));
    const ink = selected ? '#004db0' : '#285752';
    const numberOnly = label || size;
    const combined = label && size ? label + '   ' + size : '';
    let placed = false;
    const leader = box.sheet || (selected && label && Math.min(w, h) < 15);
    for (const text of leader ? [] : [combined, numberOnly]) {
      if (!text) continue;
      const span = text.length * (text.includes(' · ') ? 1.1 : 0.72);
      const fs = Math.min(10, (w + 3) / span);
      if (fs < 8) continue;
      const width = Math.ceil(fs * span) + 2;
      const r = { x: cx - width / 2, y: bottom + 2, w: width, h: fs + 3 };
      if (!fits(r)) continue;
      obstacles.push(r);
      out += svgTxt(cx, bottom + fs, text, ink, fs);
      placed = true;
      break;
    }
    if (placed || !selected || !label) continue;
    // A leader for a narrow part can run into open space between rows or
    // beside the sheet. Keep it out of the hit targets and stop at the part.
    const width = (label.includes(' · ') ? 12 : 8) * label.length + 12;
    const middle = y + h / 2;
    const candidates = [
      [cx - width / 2, bottom + 12, cx, bottom],
      [cx - width / 2, y - 30, cx, y],
      [x + w + 12, middle - 9, x + w, middle],
      [x - width - 12, middle - 9, x, middle],
      [20, middle - 9, x, middle],
      [W - width - 2, middle - 9, x + w, middle],
    ];
    for (const [left, top, ax, ay] of candidates) {
      const r = { x: clamp(left, 19, W - width - 2), y: top, w: width, h: 18 };
      if (!fits(r)) continue;
      const endX = r.x + width / 2, endY = top + 9;
      const line = { x: Math.min(ax, endX), y: Math.min(ay, endY), w: Math.abs(ax - endX), h: Math.abs(ay - endY) };
      // Sheet strips up to 16px wide never have embedded text. A horizontal
      // leader may cross their blank middle, clear of repeat and Bazis marks.
      if (obstacles.some(o => intersects(o, line) && !(o.where === 'sheet' && o.w <= 16 &&
          !line.h && ay > o.y + 13 && ay < o.y + o.h - 27))) continue;
      obstacles.push(line, r);
      // Only a badge that displaces the inline number needs a conditional leader.
      const mark = badgeId == null ? '' : ` data-br="${badgeId}" data-mark="${bazisMarks[badgeId] || 'none'}"`;
      out += `<g class="partCallout"${mark} pointer-events="none"><path d="M${ax} ${ay} L${r.x + width / 2} ${top + 9}" fill="none" stroke="#1468b5"/><rect x="${r.x}" y="${top}" width="${width}" height="18" rx="3" fill="#eaf4ff" stroke="#1468b5"/>${svgTxt(r.x + width / 2, top + 13, label, ink, 11)}</g>`;
      break;
    }
  }
  return out;
}

function sheetViewport(W, H, page, showRest) {
  const restWidth = W * (W > 570 ? 0.42 : 0.35);
  const gutter = showRest ? restWidth : 0;
  const f = Math.max(0.0001, Math.min((W - gutter - 54) / page.w, (H - 95) / page.h));
  return { restWidth, f, center: [W / 2, H / 2], X: gutter + (W - gutter - page.w * f) / 2, Y: (H - page.h * f) / 2 };
}

// Keep the same point on the sheet or isolated part under the viewport centre.
function anchorSheet(previous, next, view, pan) {
  if (view === 1 && !pan[0] && !pan[1]) return pan;
  return ['X', 'Y'].map((axis, i) => {
    const mm = (previous.center[i] - previous[axis] - pan[i] / view) / previous.f;
    return (next.center[i] - next[axis] - mm * next.f) * view;
  });
}
let lastViewport;
function trackViewport(target, frame, W, H, showRest) {
  if (workbench && lastViewport && lastViewport.target === target &&
      (lastViewport.showRest !== showRest || lastViewport.W !== W || lastViewport.H !== H)) {
    pan = anchorSheet(lastViewport.frame, frame, view, pan);
  }
  lastViewport = workbench ? { target, showRest, frame, W, H } : undefined;
}
function draw(override) {
  const outside = [];
  let W = canvas.clientWidth,
    H = canvas.clientHeight;
  if (!W || !H) return;
  let q = 0,
    out = '',
    cut = sheetPage(pg) && !solo;
  center = [W / 2, H / 2];
  cache = [];
  boxPos = null;
  const placements = workbench ? placementIndex() : null;
  let visible = cut ? pg.items : [];
  if (cut && ['sheet', 'board'].includes(drag?.stage))
    visible = visible.filter((o) => !drag.ids.includes(o.i)).concat(drag.stage === 'sheet' ? drag.trial : []);
  const risk=cut?sheetClearance(pg,a,visible):null;
  let faults = cut ? geometryNotes(pg, a, visible) : new Map();
  let tx = (x) => (x - W / 2) * view + W / 2 + pan[0],
    ty = (y) => (y - H / 2) * view + H / 2 + pan[1];
  function part(i, X, Y, f, angle = false, where = 'set', invalid = false) {
    let p = typeof override === 'number' && i === pick ? { ...a[i], m: override } : a[i];
    let x = tx(X),
      y = ty(Y),
      u = (angle ? p.h : p.w) * f * view,
      h = (angle ? p.w : p.h) * f * view,
      active =
        activePick &&
        (i === pick || (!!groupAt(i) && groupAt(i) === groupAt(pick))) &&
        !drag?.marquee &&
        (!marked.size || marked.has(i) || focusedOrderPart(i)),
      small = where === 'rest',
      used = small && own(i),
      wire = '#000000',
      ink = '#000000';
    invalid = where === 'sheet' && faults.has(i);
    cache.push({ x, y, w: u, h, i, mx: X / f, my: Y / f, angle, where });
    const warning = small && workbench ? groupRepeatWarning(groupAt(i), placements) : '';
    let html = `<g data-error="${invalid}" data-i="${i}" tabindex="0" role="button" aria-label="Деталь ${partInfo(
      p
    )}${warning}${bazisTip(p)}"><title>${partInfo(p)}${used ? ' · ' + title(used) : ''}${reason44(faults, i)}${clearanceTip(risk,i)}${warning}${bazisTip(p)}</title>
 <g transform="translate(${x} ${y}) scale(${f * view}) ${angle ? 'translate(' + p.h + ' 0) rotate(90)' : ''}">
 ${paint ? front(p) : ''}<rect class="hair" width="${p.w}" height="${p.h}" fill="${
      paint ? 'transparent' : '#fff'
    }" stroke="${wire}"/>
 <g class="milling" stroke="${ink}" fill="none">${scheme(p, p.w, p.h)}</g></g>`;
    let label = labels ? id(p) : '',
      sz = dims ? p.w + ' × ' + p.h : '';
    const copies = placements?.get(localKey(i))?.length;
    const repeated = copies > 1 && where !== 'rest' && pg?.kind !== 'alt' && u > 14 && h > 10;
    const repeatWidth = repeated ? Math.min(u, 10 + 6 * String(copies).length) : 0;
    const repeatHeight = repeated ? (h < 48 || u < repeatWidth + 3 ? 3 : 11) : 0;
    const partBox = { x, y, w: u, h, sheet: where === 'sheet' };
    let fallback = '';
    if (workbench && partBox.sheet) {
      const modern = p.milling === 'Модерн';
      const text = sheetPartText(partBox, label, sz, angle, repeatHeight, modern);
      html += text;
      // When no mark is shown, reclaim its space without repainting a pending edit.
      if (modern && !text) fallback = sheetPartText(partBox, label, sz, angle, repeatHeight, false);
      if (!text && label && active && i === pick && (!fallback || p.detailId != null))
        outside.push({ box: partBox, label, size: '', selected: true, badgeId: fallback ? p.detailId : null });
    } else if (workbench) {
      if (label || sz) outside.push({ box: partBox, label, size: sz, selected: active && i === pick });
    } else if (where === 'sheet' && u > 16 && h > 10) {
      const font = clamp(Math.min(u / 6, h / 3.6), 6, 11),
        labelFont = workbench && label.includes(' · ') ? Math.min(font, u / ((label.length + 2) * 0.62)) : font,
        cy = y + h / 2;
      html += `<g class="printlabel">${
        labels && labelFont >= 5 ? svgTxt(x + u / 2, cy + (dims ? -1 : 3), label + (angle ? ' ↻' : ''), '#005b51', labelFont) : ''
      }${
        dims && u > 33 && h > 21
          ? svgTxt(x + u / 2, cy + (labels && labelFont >= 5 ? font : 3), sz, '#005b51', Math.min(u / 5.5, font - 1))
          : ''
      }</g>`;
    } else if ((label || sz) && !(workbench && label.includes(' · ') && (u + 4) * 1.7 < 5 * label.length)) {
      let text = [label, sz].filter(Boolean).join('   '),
        fs = Math.min(small ? 9 : 10.5, ((u + 7) * 1.78) / text.length);
      if (fs >= 7)
        html += svgTxt(x + u / 2, y + h + (small ? 11 : 15), text, used ? '#75838e' : active ? '#004db0' : '#285752', fs);
      else if (label && sz && u > 30 && !small && H > 380)
        html +=
          svgTxt(x + u / 2, y + h + 10, label, '#234b60', 8) +
          svgTxt(x + u / 2, y + h + 19, sz, '#345661', Math.min(8, ((u + 4) * 1.7) / sz.length));
      else if (u > 13)
        html += svgTxt(x + u / 2, y + h + 10, label || sz, '#345661', Math.min(9, ((u + 4) * 1.7) / (label || sz).length));
    }
    html += bazisBadge(p, partBox);
    if (fallback) html += `<g class="brFallback">${fallback}</g>`;
    if (warning) html += `<g pointer-events="none" class="groupWarning"><rect x="${x}" y="${y}" width="${u}" height="${h}" fill="none" stroke="#b36100" stroke-dasharray="4 2" stroke-width="2"/></g>`;
    if (repeated) {
      const width = repeatWidth;
      html += repeatHeight === 3
        ? `<g pointer-events="none" class="repeatMark"><rect x="${x}" y="${y}" width="${Math.min(u, 14)}" height="3" fill="#c77700"/></g>`
        : `<g pointer-events="none" class="repeatMark">
        <rect x="${x}" y="${y}" width="${width}" height="11" fill="#ffe2a0"/>
        ${svgTxt(x + width / 2, y + 9, '×' + copies, '#673900', 9)}</g>`;
    }
    if (active || marked.has(i) || invalid) {
      let edge = invalid ? '#d22f19' : active ? '#0068d6' : '#086bc7',
        ext = where === 'sheet' ? -1.5 : 2.5;
      html += `<g pointer-events="none" class="${active ? 'activePart' : 'checkedPart'}"><rect x="${x - ext}" y="${
        y - ext
      }" width="${Math.max(0.5, u + 2 * ext)}" height="${Math.max(0.5, h + 2 * ext)}" fill="${edge}" fill-opacity="${
        invalid ? 0.23 : active ? 0.14 : 0.11
      }" stroke="${edge}" stroke-width="${active ? 1.8 : 1}" />`;
      if (active && !groupAt(i))
        for (let xx of [x - ext, x + u + ext])
          for (let yy of [y - ext, y + h + ext])
            html += `<rect x="${xx - 2.6}" y="${
              yy - 2.6
            }" width="5.2" height="5.2" fill="${edge}" stroke="#fff" stroke-width=".8"/>`;
      html += '</g>';
    }

    return html + '</g>';
  }
  let originX, originY;
  if (!cut) {
    let bx = Math.max(14, W * 0.034),
      by = Math.max(18, H * 0.045);
    let r = rows(solo ? [pick] : all(), Math.max(1, W - bx * 2), Math.max(1, H - by * 2 - 12));
    const item = solo && r.slots[0];
    if (workbench && item) {
      trackViewport(a[item.i], { center, f: r.f, X: (W - item.w) / 2, Y: by + item.y }, W, H);
    } else lastViewport = undefined;
    scale = r.f * view;
    originX = tx(bx);
    originY = ty(H - by - 12);
    boardScale = r.f;
    out += gridSVG(originX, originY, 0, 0, W, H);
    for (let b of r.slots) out += boardPart(part, b, solo ? (W - b.w) / 2 : bx + b.x, by + b.y, r.f, 'set', tx, ty);
  } else {
    const rem = (workbench ? free(placements) : leftAt(tab)).filter((i) => !onPage(i));
    const showRest = !workbench || rem.length > 0;
    const frame = sheetViewport(W, H, pg, showRest);
    trackViewport(pg, frame, W, H, showRest);
    const { restWidth: gutter, f, X, Y } = frame;
    const ww = pg.w, hh = pg.h;
    scale = f * view;
    originX = tx(X);
    originY = ty(Y + hh * f);
    let x = originX,
      y = ty(Y),
      u = ww * scale,
      h = hh * scale,
      b = pg.b * scale;
    boxPos = { x, y, w: u, h };
    // A user can still drag the last placed part back to the left of the sheet.
    // Preserve the staging scale and keep the sheet fixed until pointerup.
    const r = rows(all(), Math.max(1, gutter - 30), Math.max(1, H - 99));
    boardScale = r.f;
    if (showRest || drag?.stage === 'board') {
      const caption = !workbench ? 'Остаток' : real(pg) ? 'Свободно' : 'Свободно вне копии';
      out += svgTxt(tx(16), ty(27), caption + ' · ' + rem.length, '#465667', 11, 'start');
      for (let z of r.slots)
        if (rem.includes(z.i) || (drag?.stage === 'board' && drag.ids.includes(z.i)))
          out += boardPart(part, z, 16 + z.x, 50 + z.y, r.f, 'rest', tx, ty, r.slots, placements);
      out += `<path d="M${tx(gutter)} ${ty(14)} V${ty(H - 15)}" stroke="#bcc6cf" stroke-width=".5" stroke-dasharray="3 4"/>`;
    }
    out += `<rect x="${x}" y="${y}" width="${u}" height="${h}" fill="#fff" stroke="#4b5762" stroke-width=".7"/>${gridSVG(
      x,
      y + h,
      Math.max(0, x),
      Math.max(0, y),
      Math.min(W, x + u),
      Math.min(H, y + h)
    )}<rect x="${x + b}" y="${y + pg.top * scale}" width="${u - (pg.b + pg.right) * scale}" height="${
      h - (pg.top + pg.bottom) * scale
    }" fill="none" stroke="#6978b5" stroke-width=".45" stroke-dasharray="4 3"/>`;
    out += svgTxt(
      x,
      y - 12,
      'Лист   ' + ww + ' × ' + hh + ' мм' + (pg.items.length ? '   /   ' + pg.items[0].t + ' мм' : ''),
      '#36485a',
      11,
      'start'
    );
    out += sheetTotalLine(pg, x, y + h, u, rem.length, faults.size);
    if (!pg.items.length && drag?.stage !== 'sheet')
      out += svgTxt(x + u / 2, y + h / 2, u > 210 ? 'Перетащите деталь на лист' : 'Пустой лист', '#678', 11);
    for (let o of pg.items)
      if (!(['sheet', 'board'].includes(drag?.stage) && drag.ids.includes(o.i)))
        out += part(o.i, X + f * o.x, Y + f * o.y, f, o.r, 'sheet');
    if (drag?.stage === 'sheet')
      for (let o of drag.trial) out += part(o.i, X + f * o.x, Y + f * o.y, f, o.r, 'sheet', drag.invalid);
  }
  if (outside.length) {
    const obstacles = cache.concat(groupBoxes().flatMap(g => g.header ? [g.header] : []));
    if (cut) {
      obstacles.push({ x: boxPos.x, y: boxPos.y - 27, w: boxPos.w, h: 27 },
        { x: boxPos.x, y: boxPos.y + boxPos.h, w: boxPos.w, h: 41 });
    }
    out += '<g pointer-events="none" class="outsideLabels">' + outsideLabels(outside, obstacles, W, H) + '</g>';
  }
  out += extras();
  if (cut)
    for (let o of visible)
      if (faults.has(o.i))
        out += `<rect class="errorEdge" x="${boxPos.x + o.x * scale}" y="${boxPos.y + o.y * scale}" width="${
          o.w * scale
        }" height="${o.h * scale}" />`;
  if (risk && boxPos) {
    out += `<g transform="translate(${boxPos.x} ${boxPos.y}) scale(${scale})">${clearanceMarkers(risk,5/scale)}</g>`;
    if (boxPos.w>225 && (risk.events.length || risk.missing.size || risk.limited))
      out += `<text x="${boxPos.x+boxPos.w}" y="${boxPos.y-12}" text-anchor="end" font-size="11" fill="#993000" style="cursor:pointer;pointer-events:auto" onpointerdown="event.stopPropagation()" onclick="showDock(1)">${boxPos.w>340?risk.summary:"Фрезы · "+risk.events.length+(risk.limited||risk.missing.size?" !":"")}</text>`;
  }
  if (zoomRect)
    out += `<rect x="${zoomRect.x}" y="${zoomRect.y}" width="${zoomRect.w}" height="${zoomRect.h}" stroke="#126abd" stroke-width=".7" stroke-dasharray="3 3" fill="none"/>`;
  canvas.style.setProperty('--pen', screenPen() + 'px');
  canvas.innerHTML = out;
  canvas.dataset.mode = mode;
  bounds = { originX, originY };
  drawRulers(W, H, originX, originY);
  if ($('zoomVal') && !(workbench && document.activeElement === $('zoomVal') &&
      $('zoomVal').value !== $('zoomVal').defaultValue)) {
    $('zoomVal').value = Math.round(view * 100) + '%';
    if (workbench) $('zoomVal').defaultValue = $('zoomVal').value;
  }
}
function drawRulers(W, H, x, y) {
  let span = 65 / scale,
    exp = 10 ** Math.floor(Math.log10(span)),
    unit = [1, 2, 5, 10].find((v) => v * exp >= span) * exp;
  let html = `<path fill="#f3f4f6" d="M0 0H${
    W + 17
  }v17H17v${H}H0Z"/><path stroke-width=".5" stroke="#a2aab0" fill="none" d="M0 16.7H${W + 17}M16.7 0V${H + 17}"/>`;
  let path = '';
  for (let dir of [0, 1]) {
    let o = dir ? y : x,
      d = (unit * scale) / 10;
    for (let k = Math.ceil(-o / d); k <= Math.floor(((dir ? H : W) - o) / d); k++) {
      let u = Math.round(o + k * d) + 17.5,
        depth = k % 10 === 0 ? 6 : k % 5 === 0 ? 4 : 2;
      path += dir ? 'M17 ' + u + 'h-' + depth : 'M' + u + ' 17v-' + depth;
      if (k % 10 === 0) {
        let lab = +((k * unit * (dir ? -1 : 1)) / 10).toFixed(3);
        html += dir
          ? `<g transform="translate(9 ${u}) rotate(-90)">${svgTxt(0, 0, lab, '#526575', 9)}</g>`
          : svgTxt(u, 9, lab, '#526575', 9);
      }
    }
  }
  $('rulers').innerHTML =
    html +
    `<path d="${path}" fill="none" stroke="#78868f" stroke-width=".55"/><rect width="16" height="16" fill="#e7eaee"/>${svgTxt(
      8,
      11,
      'мм',
      '#4b5c6e',
      8
    )}`;
}
function fit() {
  view = 1;
  pan = [0, 0];
  solo = false;
  draw();
}
function focusPart() {
  if (!activePick) return;
  solo = !solo;
  view = 1;
  pan = [0, 0];
  draw();
}
function zoom(f, x = center[0], y = center[1]) {
  let n = clamp(view * f, 0.1, 32);
  pan = pan.map((t, i) => {
    let k = [x, y][i] - center[i];
    return k + ((t - k) * n) / view;
  });
  view = n;
  draw();
}
function setZoom(t) {
  let n = parseFloat(t.replace(',', '.'));
  if (n > 0) zoom(n / (100 * view));
  else draw();
}
function setMode(m) {
  mode = m;
  bars();
  draw();
}
function toggle(i) {
  if (i === 0) dims = !dims;
  if (i === 1) labels = !labels;
  if (i === 2) geometry = !geometry;
  if (i === 3) paint = !paint;
  bars();
  if (!dock) inspector();
  draw();
}

function hideMenu() {
  $('popup').hidden = true;
}
function pop(x, y, content) {
  let p = $('popup');
  p.innerHTML = content;
  p.hidden = false;
  p.style.left = clamp(x, 1, Math.max(1, innerWidth - p.offsetWidth - 5)) + 'px';
  p.style.top = clamp(y, 1, Math.max(1, innerHeight - p.offsetHeight - 5)) + 'px';
}
function penMenu(el) {
  let r = el.getBoundingClientRect();
  pop(
    r.left,
    r.bottom,
    `<b>Толщина на экране</b>${[0.35, 0.5, 0.75, 1, 1.5, 2, 3, 4]
      .map(
        (n) =>
          `<button onclick="penSet(${n})"><svg width="44" height="9"><path d="M1 4.5h42" stroke="#111" stroke-width="${n}"/></svg> ${n
            .toString()
            .replace('.', ',')} px ${n === 0.35 ? '· тончайшая' : ''}</button>`
      )
      .join('')}<button onclick="if(workbench && !wide)toggleMore();$('pen').select()">Своё значение…</button>`
  );
}
// Individual drawings use their native orientation. A sheet uses the exact
// displayed placements, including copies, grouped members and shared orders.
function motionButton(kind,index,enabled) {
  if (!input.canExport || !input.motionAvailable || kind==='part') return '';
  return `<button data-drawing="sheet-motion" onclick="getDrawing('${kind}',${index},'motion')" ${enabled?'':'disabled'}>${ic('tool')}Проверить технологию</button>`;
}
function drawingButtons(kind, index, enabled = true) {
  if (!input.canExport) return '';
  const part = kind === 'part';
  return '<hr><b>Чертёж · ' + (part ? 'деталь ' + id(a[index]) : 'весь лист') + '</b>' +
    motionButton(kind,index,enabled)+[['svg','SVG'],['flat','DXF без слоёв'],['tools','DXF по фрезам и параметрам']].map(([format,label]) =>
      `<button data-drawing="${part ? 'part' : 'sheet'}-${format}" onclick="getDrawing('${kind}',${index},'${format}')" ${enabled?'':'disabled'}>${ic('download')}${label}</button>`
    ).join('');
}

function drawingMenu(el, card) {
  const box = el.getBoundingClientRect();
  const content = card != null
    ? drawingButtons('card', card, listRefs[card].p.items.length)
    : (a[pick] ? drawingButtons('part', pick) : '') +
      (sheetPage(pg) ? drawingButtons('page', tab, pg.items.length) : '');
  if (content) pop(box.left,box.bottom,content);
  else toast('Выберите деталь или откройте лист.');
}

function getDrawing(kind, index, format) {
  if (!input.canExport) return;
  const ref = kind === 'card' ? listRefs[index] : null;
  const parts = ref ? ref.b.parts : kind === 'page' ? book.parts : a;
  const page = ref ? ref.p : book.pages[index];
  const part = kind === 'part';
  const selected = part ? [parts[index]] : page.items.map(o => parts[o.i]);
  if (!selected.length) return toast('Лист пуст.');
  if (format==='motion' && (part || !input.motionAvailable)) return;
  if (format==='motion' && selected.some(p=>finish(p).t!==p.thickness))
    return show('Толщина изменена','Для проверки технологии верните толщину материала из заказа.');
  const local = selected.find(p => p.k !== 7);
  if (local) return show('Чертёж не выгружен', 'У детали ' + id(local, parts) +
    ' показан сравнительный эскиз. Верните рисунок из заказа или назначьте шаблон.');
  const target = part ? { key: parts[index].row } : {
    w: page.w, h: page.h,
    items: page.items.map(o => ({ key: parts[o.i].row, x:o.x, y:o.y, r:!!o.r })),
  };
  const options = { format, target };
  if (format !== 'motion' || !input.workbench) return port.postMessage({ type: 'drawing', options });
  const j = ref ? ref.j : db.o;
  const context = {
    doc: j, variant: db.docs[j].v, page: ref ? ref.n : index, uid: page.uid,
    slots: page.items.map(o => ({ i: o.i, source: parts[o.i].source ?? null })),
  };
  // persist() queues the latest draft. Keep both messages in the same order on the port.
  const send = () => port.postMessage({ type: 'drawing', options, context });
  if (scheduled) queueMicrotask(send);
  else send();
}

function pageMenu(n, e) {
  e.preventDefault();
  e.stopPropagation();
  let p = book.pages[n];
  pop(
    e.clientX,
    e.clientY,
    `<b>${title(p)}</b>${sheetPage(p) ? drawingButtons('page', n, p.items.length) : ''}${textBtn('leftadd', 'Добавить перед', 'insert(' + n + ')', n < 0)}${textBtn(
      'rightadd',
      'Добавить после',
      'insert(' + (n + 1) + ')'
    )}${textBtn('dup', 'Дублировать', 'duplicate(' + n + ')')}${textBtn(
      'pen',
      'Переименовать',
      'rename(' + n + ')',
      n < 0
    )}<hr>
 ${textBtn('left', 'Сдвинуть влево', 'moveTab(' + n + ',' + (n - 1) + ')', n < 1)}${textBtn(
      'right',
      'Сдвинуть вправо',
      'moveTab(' + n + ',' + (n + 1) + ')',
      n < 0 || n === book.pages.length - 1
    )}<hr>
 ${textBtn('eye', 'Скрыть', 'hideTab(' + n + ')', n < 0)}${textBtn(
      'trash',
      'Удалить',
      'removeTab(' + n + ')',
      n < 0
    )}${textBtn('list', 'Все страницы', 'allPages()')}`
  );
}
function allPages() {
  let rows = [null, ...book.pages]
    .map(
      (p, n) => `<div class="pageItem"><button class="grow" onclick="closeDlg();go(${n - 1})">${ic(
        !p ? 'lock' : p.kind === 'alt' ? 'dup' : p.kind === 'work' ? 'grid' : 'nest'
      )}<span class="ell">${title(p)}</span>${p?.hidden ? ' · показать' : ''}</button>
 <small>${
   real(p) ? p.items.length + ' шт.' + (workbench ? '' : ' · остаток ' + leftAt(n - 1).length) : p?.kind === 'alt' ? 'Копия' : a.length + ' шт.'
 }</small>
 ${btn('eye', p?.hidden ? 'Восстановить' : 'Скрыть', 'toggleHidden(' + (n - 1) + ')', false, !p)}${btn(
        'trash',
        'Удалить',
        'removeTab(' + (n - 1) + ')',
        false,
        !p
      )}</div>`
    )
    .join('');
  show(
    'Страницы документа',
    rows + '<small>Скрытые листы участвуют в расчёте. Дубликаты для сравнения не расходуют детали.</small>'
  );
}
function toggleHidden(n) {
  if (n < 0) return;
  if (book.pages[n].hidden) {
    record();
    book.pages[n].hidden = false;
    persist();
    render();
  } else hideTab(n);
  allPages();
}
function visibleTabs() {
  return [-1, ...book.pages.map((p, i) => (p.hidden ? null : i)).filter((i) => i !== null)];
}
function stepTab(n) {
  let visible = visibleTabs();
  go(visible[clamp(visible.indexOf(tab) + n, 0, visible.length - 1)]);
}
function pageStrip() {
  let visible = visibleTabs(),
    pos = visible.indexOf(tab);
  $('navpages').innerHTML =
    btn('prev', 'Оригинал', 'go(-1)', false, !pos) +
    btn('left', 'Предыдущая страница', 'stepTab(-1)', false, !pos) +
    `<button id="pageCount" title="Все страницы" onclick="allPages()">${pos + 1} / ${visible.length}</button>` +
    btn('right', 'Следующая страница', 'stepTab(1)', false, pos === visible.length - 1) +
    btn('last', 'Последняя страница', 'stepTab(10000)', false, pos === visible.length - 1);
  let pages = $('pages'),
    old = pages.scrollLeft;
  pages.innerHTML =
    visible
      .map((i) => {
        let p = book.pages[i];
        return `<button role="tab" data-tab="${i}" aria-selected="${i === tab}" class="${
          i === tab ? 'current' : ''
        }" title="${
          p ? tip(p) : 'Полный заказ · только чтение'
        } · Правая кнопка — меню" onclick="go(${i})" oncontextmenu="pageMenu(${i},event)" ondblclick="rename(${i})">${ic(
          !p ? 'lock' : p.kind === 'alt' ? 'dup' : p.kind === 'work' ? 'grid' : 'nest'
        )}${title(p)}<small>${
          !p || p.kind === 'work'
            ? a.length + ' шт.'
            : real(p)
            ? amount(p.items) + (workbench ? '' : ' · ост. ' + leftAt(i).length)
            : 'без учёта'
        }</small></button>`;
      })
      .join('') +
    crossSheets()
      .map(
        (r) =>
          `<button class="linkedTab" title="Открыть общий раскрой" onclick="openSheet(${r.j},${r.n})">${ic(
            'link'
          )}${sheetName(r)}</button>`
      )
      .join('') +
    btn('plus', 'Добавить лист в конец', 'insert(book.pages.length)').replace('<button', '<button data-newdrop');
  pages.scrollLeft = old;
  $('actions').innerHTML =
    btn('leftadd', 'Добавить перед текущим', 'insert(tab)', false, ro) +
    btn('rightadd', 'Добавить после текущего', 'insert(tab+1)') +
    btn('dup', 'Дублировать вкладку', 'duplicate()') +
    btn('trash', 'Удалить вкладку', 'removeTab(tab)', false, ro) +
    btn('down', 'Действия со страницей', 'pageMenu(tab,event)') +
    btn('list', 'Список страниц', 'allPages()');
}
function help() {
  show(
    'Управление чертежом',
    `<p>F6 — CAD или задания. В «Заданиях» отметьте детали нескольких заказов и нажмите «Общий раскрой». Обозначение С1 соответствует первому общему раскрою. «Все» показывает листы всех заказов независимо от выбора. Переносите детали на вкладку другого листа мышью. Ctrl при переносе оставляет исходное размещение. G — включить или скрыть сетку. Шаг задаётся в миллиметрах. При отдалении множитель рядом с полем показывает прореживание линий. F — вписать все детали. Enter или двойной щелчок — выбранная деталь. V — выбор, H — панорама, Z — масштаб рамкой. Колесо приближает к курсору. Tab переключает панель объектов.</p>
 <p>Оригинал всегда доступен только для чтения. Фрезеровка и отделка меняются в рабочем варианте. Кнопка «Рабочая копия» открывает его полный комплект.</p><p>Потяните рамку на пустом месте. Shift добавляет к выделению, Ctrl переключает. Перетаскивайте выделение на поле, на лист или его вкладку. Средняя кнопка перемещает вид. Правая кнопка открывает меню группы. Ctrl+G — сгруппировать, Ctrl+Shift+G — разгруппировать. При раскрое габарит группы занимает одно место. Отступы между деталями сохраняются.</p>
 <p>Отметьте детали в списке и нажмите «Новый раскрой». Без отметок предлагается весь свободный остаток. Подтвердите расчёт, чтобы открыть все нужные листы. Позиции слева закреплены. Номера листов показаны в колонке «Лист».</p>
 <p>Правый щелчок на вкладке открывает меню. Скрытие сохраняет расчёт. При удалении освобождаются детали без других размещений. Дубликат для сравнения можно применить вместо исходного листа.</p>
 <p>Перетаскивайте свободные детали на лист. R — поворот, Delete — снять с листа, Ctrl+Z — отмена. Alt временно отключает привязку. Толщина линии задаётся в пикселях экрана и не меняет размеры.</p>
 <p>Для эскизов используются привязки CAD. 3D показывает пример отделки. Изменения хранятся только в проекте.</p>`
  );
}
function pointer(e) {
  let r = canvas.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}
// Rectangles in millimetres. A sheet keeps the physical pieces, each group is packed as a rigid envelope.
const groupsOf = (b = book) => b.groups || [];
const memberIds = (g) => g.parts.map((o) => o.i);
const memberGroup = (i, b = book) => groupsOf(b).find((g) => g.parts.some((o) => o.i === i));
function groupAt(i) {
  let g = memberGroup(i);
  if (!g || listMode || !sheetPage(pg)) return g;
  if (onPage(i)) return onPage(i).gid === g.id ? g : null;
  return g.parts.some((o) => onPage(o.i)) ? null : g;
}
const expandIds = (ids, find = groupAt) => [
  ...new Set(
    ids.flatMap((i) => {
      let g = find(i);
      return g ? memberIds(g) : [i];
    })
  ),
];
const selectionFor = (i) => expandIds(marked.has(i) ? [...marked] : [i]);
const selectedGroups = () => [
  ...new Set((marked.size ? [...marked] : activePick ? [pick] : []).map(groupAt).filter(Boolean)),
];
const countUnits = (os) => new Set(os.map((o) => (o.gid ? 'g' + o.gid : o.i))).size;
function amount(os) {
  let n = countUnits(os);
  return n === os.length ? n + ' шт.' : n + ' ед. · ' + os.length + ' дет.';
}
function limits(os) {
  let x = Math.min(...os.map((o) => o.x)),
    y = Math.min(...os.map((o) => o.y));
  return { x, y, w: Math.max(...os.map((o) => o.x + o.w)) - x, h: Math.max(...os.map((o) => o.y + o.h)) - y };
}
function shiftPieces(os, dx, dy) {
  return os.map((o) => ({ ...o, x: roundMM(o.x + dx), y: roundMM(o.y + dy) }));
}
function relative(os) {
  let { x, y } = limits(os);
  return shiftPieces(os, -x, -y);
}
function spinPieces(os, reverse = false) {
  const b = limits(os);
  return os.map((o) => ({
    ...o,
    x: roundMM(b.x + (reverse ? o.y - b.y : b.h - o.y + b.y - o.h)),
    y: roundMM(b.y + (reverse ? b.w - o.x + b.x - o.w : o.x - b.x)),
    w: o.h,
    h: o.w,
    r: !o.r,
  }));
}
function envelopes(os) {
  let units = new Map();
  for (let o of os) {
    let k = o.gid ? 'g' + o.gid : o.i;
    if (!units.has(k)) units.set(k, []);
    units.get(k).push(o);
  }
  return [...units.values()].map((parts) => ({ ...limits(parts), i: parts[0].i, t: parts[0].t, stock: parts[0].stock }));
}
function cleanGap(os, g) {
  return !os.some((o, j) => os.slice(j + 1).some((t) => intersects(o, t, g - 0.00001)));
}
function fitsSet(os, other, l) {
  if (
    !os.length ||
    os.some((o) => other.some((b) => b.i === o.i) || !legal(o, other, l) || !directions(l, o).includes(!!o.r)) ||
    !cleanGap(os, l.g) ||
    new Set(os.map(stockOf)).size !== 1
  )
    return false;
  let blocks = envelopes(os),
    fixed = envelopes(other);
  return cleanGap(blocks, l.g) && blocks.every((b) => legal(b, fixed, l));
}
function packedSet(data) {
  let realParts = a,
    chosen = new Set(data.ids),
    used = new Set(),
    units = [],
    bad = [];
  for (let i of chosen) {
    if (used.has(i)) continue;
    let g = memberGroup(i);
    if (g && g.parts.every((o) => chosen.has(o.i))) {
      let parts = g.parts.map((o) => ({ ...o, gid: g.id, ...material(a[o.i]) }));
      for (let p of parts) used.add(p.i);
      if (!cleanGap(parts, data.g) || new Set(parts.map(stockOf)).size !== 1) {
        bad.push(...memberIds(g));
        continue;
      }
      let { w, h } = limits(parts);
      units.push({ w, h, stock: a[i].stock, surface: finish(a[i]), parts });
    } else units.push({ ...a[i], single: i });
  }
  let r;
  try {
    a = units;
    r = arrange({ ...data, ids: units.map((_, i) => i) });
  } finally {
    a = realParts;
  }
  let items = r.items.flatMap((o) => {
    let unit = units[o.i];
    if (!unit.parts) return [{ ...o, i: unit.single }];
    let os = o.r ? spinPieces(unit.parts) : unit.parts;
    return shiftPieces(os, o.x, o.y).map((q) => ({ ...q, s: o.s }));
  });
  let oversize = [
    ...bad,
    ...r.oversize.flatMap((i) => (units[i].parts ? units[i].parts.map((p) => p.i) : [units[i].single])),
  ];
  if (
    items.length + oversize.length !== chosen.size ||
    items.some(
      (o) =>
        !legal(
          o,
          items.filter((t) => t.s === o.s),
          data
        )
    )
  )
    throw Error('Ошибка проверки групп');
  return { ...r, ids: [...chosen], items, oversize, units: r.items.length, invalidGap: !!bad.length };
}
function remapGroups(target, keys) {
  let serial = 0,
    groups = [];
  const positions = new Map(keys.map((k, i) => [k, i]));
  const variants = new Set(keys.map((k) => k.slice(0, k.lastIndexOf(':'))));
  for (const prefix of variants) {
    const [order, version] = prefix.split(':').map(Number);
    for (let g of groupsOf(db.docs[order].vs[version])) {
      let parts = g.parts.map((p) => ({ ...p, i: positions.get(prefix + ':' + p.i) ?? -1 }));
      if (parts.every((p) => p.i >= 0)) groups.push({ id: ++serial, parts: parts.map((o) => ({ ...o, gid: serial })) });
    }
  }
  target.groups = groups;
  target.groupSerial = serial;
}
function pagePositions(ids) {
  let result = [],
    used = new Set();
  for (let i of ids) {
    if (used.has(i)) continue;
    let b = cache.find((q) => q.i === i),
      o = onPage(i);
    if (o && sheetPage(pg)) {
      result.push({ ...o });
      continue;
    }
    let g = groupAt(i);
    if (g && memberIds(g).every((k) => ids.includes(k))) {
      let placed = g.parts.map((q) => pg?.layout?.[q.i]);
      let template = placed.every((q) => q && q.gid === g.id) ? relative(placed) : g.parts;
      let anchor = template.find((t) => t.i === i);
      for (let q of shiftPieces(template, (b?.mx || 0) - anchor.x, (b?.my || 0) - anchor.y)) {
        used.add(q.i);
        result.push({ ...q, gid: g.id, ...material(book.parts[q.i]) });
      }
    } else {
      let r = b?.angle || false;
      result.push({
        i,
        r,
        x: b?.mx || 0,
        y: b?.my || 0,
        s: 0,
        w: r ? book.parts[i].h : book.parts[i].w,
        h: r ? book.parts[i].w : book.parts[i].h,
        ...material(book.parts[i]),
      });
    }
  }
  return result;
}
function validSide(ids) {
  return ids.every((i) => !!onPage(i) === !!onPage(ids[0]));
}
function startWorking() {
  if (!ro) return;
  let idx = book.pages.findIndex((p) => p.kind === 'work');
  if (idx < 0) {
    let serial = book.serial;
    book.pages.unshift(fresh('work', book.cfg));
    book.serial = serial;
    book.pages[0].uid = -1;
    idx = 0;
  }
  tab = idx;
  sync();
  activeUid = pg.uid;
  dock = 0;
}
function updateSelected(ids, lead = ids[0], explicit = false) {
  marked = new Set(ids);
  if (workbench && explicit) explicitMarks = marked;
  activePick = lead != null;
  clickedPick = false;
  if (lead != null) pick = lead;
  render();
}
function saveSelection(os, i, check = true) {
  persist();
  updateSelected(check ? os.map((o) => o.i) : [], i);
}
function makeGroup() {
  let ids = expandIds([...marked]);
  if (ids.length < 2) return toast('Выберите минимум две детали');
  if (!validSide(ids)) return toast('Выберите детали в одной области — на листе или рядом с ним');
  if (ids.some((i) => memberGroup(i))) return toast('Сначала разгруппируйте существующую группу');
  if (solo || ids.some((i) => !cache.some((t) => t.i === i)))
    return toast('Откройте вкладку, где видны все выбранные детали');
  let os = pagePositions(ids),
    on = !!onPage(ids[0]),
    gap = on ? pg.g : cfg().g;
  if (new Set(os.map(stockOf)).size !== 1) return toast('У деталей группы должны быть одинаковые материал и толщина');
  if (!cleanGap(os, gap)) return toast('Раздвиньте детали. Минимальный зазор — ' + gap + ' мм');
  if (
    on &&
    !legal(
      { ...limits(os), t: os[0].t, stock: os[0].stock, i: ids[0] },
      envelopes(pg.items.filter((o) => !ids.includes(o.i))),
      pg
    )
  )
    return toast('В габаритах группы есть другая деталь. Включите её в выбор или сдвиньте.');
  if (!canStartWorking()) return;
  record();
  startWorking();
  let gid = (book.groupSerial = (book.groupSerial || 0) + 1);
  os = os.map((o) => ({ ...o, gid }));
  (book.groups ??= []).push({ id: gid, parts: relative(os) });
  if (on)
    for (let o of pg.items) {
      if (ids.includes(o.i)) o.gid = gid;
    }
  else saveLayout(os);
  saveSelection(os, ids[0]);
  toast('Группа ' + gid + ' · ' + ids.length + ' дет. · одна единица раскроя');
}
function splitGroups() {
  let gs = selectedGroups();
  if (!gs.length) return toast('Выберите группу');
  let ids = gs.flatMap(memberIds);
  record();
  book.groups = groupsOf().filter((g) => !gs.includes(g));
  for (let p of book.pages)
    for (let o of [...p.items, ...Object.values(p.layout || {})]) if (gs.some((g) => g.id === o.gid)) delete o.gid;
  persist();
  updateSelected([], ids[0]);
  toast('Группировка снята. Положение деталей сохранено.');
}
function saveLayout(os) {
  pg.layout ??= {};
  for (let o of os) pg.layout[o.i] = { ...o };
}
function setMarks(ids, b) {
  for (let i of expandIds(ids)) b ? marked.add(i) : marked.delete(i);
  activePick = marked.size > 0;
  clickedPick = false;
  if (b && ids.length) pick = ids[0];
  else if (marked.size && !marked.has(pick)) pick = [...marked][0];
  render();
}
function groupRepeatWarning(g, index) {
  if (!workbench || !g || !sheetPage(pg) || g.parts.some(o => onPage(o.i))) return '';
  const placed = memberIds(g).filter(i => index.has(localKey(i)));
  if (!placed.length || placed.length === g.parts.length) return '';
  const numbers = placed.slice(0, 5).map(i => '№ ' + id(a[i])).join(', ');
  const more = placed.length > 5 ? ' и ещё ' + (placed.length - 5) : '';
  return ' · Группа ' + g.id + ' переносится целиком. При переносе повторятся уже размещённые детали ' + numbers + more + '.';
}
function groupHeader(g, index) {
  let ids = memberIds(g),
    checked = ids.every(checkedForCut),
    fold = groupFolded(g),
    warning = groupRepeatWarning(g, index);
  return `<div class="groupRow ${checked ? 'chosen' : ''}" data-group="${g.id}" onclick="chooseGroup(${
    g.id
  })"><input type="checkbox" aria-label="Группа ${g.id}" ${
    checked ? 'checked' : ''
  } onclick="event.stopPropagation()" onchange="markList([${ids}],this.checked)"><button title="${
    fold ? 'Развернуть' : 'Свернуть'
  }" aria-expanded="${!fold}" onclick="event.stopPropagation();foldGroup(${g.id},${!!fold})">${ic(
    fold ? 'right' : 'down'
  )}</button>${ic('group')}<b>Группа ${g.id}</b>${warning ? `<strong class="groupWarning" title="${warning.slice(3)}">При переносе будет повтор</strong>` : ''}<span>${ids.length} дет.</span></div>`;
}
function foldGroup(n, displayedFold) {
  let g = groupsOf().find((g) => g.id === n);
  g.fold = !displayedFold;
  tree();
  persist();
}
function chooseGroup(n) {
  let g = groupsOf().find((g) => g.id === n);
  updateSelected(memberIds(g));
  reveal();
}
function treeNodes(list, index, row) {
  let done = new Set();
  return list
    .map((i) => {
      let g = groupAt(i);
      if (!g) return row(i);
      if (done.has(g.id)) return '';
      done.add(g.id);
      return (
        groupHeader(g, index) +
        (groupFolded(g)
          ? ''
          : `<div class="children">${memberIds(g)
              .filter((j) => list.includes(j))
              .map(row)
              .join('')}</div>`)
      );
    })
    .join('');
}
function canvasMenu(e) {
  if (listMode) return;
  let el = e.target.closest('[data-i],[data-row],[data-group]'),
    i;
  if (!el && e.currentTarget !== canvas) return;
  e.preventDefault();
  if (el)
    i = el.hasAttribute('data-group')
      ? groupsOf().find((g) => g.id === +el.dataset.group).parts[0].i
      : +(el.dataset.i ?? el.dataset.row);
  if (!el && e.currentTarget === canvas) i = hitGroup(e);
  if (i != null && !marked.has(i)) updateSelected(expandIds([i]), i);
  let ids = [...marked],
    gs = selectedGroups(),
    on = !!onPage(pick),
    single = gs.length === 1 && ids.length === gs[0].parts.length;
  if (!ids.length) {
    if (sheetPage(pg) && input.canExport) pop(e.clientX, e.clientY, drawingButtons('page',tab,pg.items.length));
    return;
  }
  let h = `<b>${single ? 'Группа ' + gs[0].id : 'Выбрано'} · ${ids.length} дет.</b>`;
  if (i != null && el && !el.hasAttribute('data-group')) h += drawingButtons('part', i);
  if (sheetPage(pg)) h += drawingButtons('page',tab,pg.items.length);
  if (swapReady()) h += textBtn('swap', 'Поменять местами', 'swapSelected()');
  if (!single) h += textBtn('group', 'Сгруппировать    Ctrl+G', 'makeGroup()', ids.length < 2 || !!gs.length);
  if (gs.length) h += textBtn('ungroup', 'Разгруппировать    Ctrl+Shift+G', 'splitGroups()');
  h += '<hr>' + textBtn('nest', 'Новый раскрой', 'batch()');
  if (sheetPage(pg) && ids.some((i) => !onPage(i))) h += textBtn('plus', 'На текущий лист', 'placeOne(pick)');
  if (!on || real(pg)) h += textBtn('rightadd', 'На новый лист', 'sendTo(-2)');
  if (!on || real(pg))
    h += book.pages
      .map((p, n) => (real(p) && p !== pg ? textBtn('right', 'На лист · ' + title(p), 'sendTo(' + n + ')') : ''))
      .join('');
  if (on)
    h +=
      textBtn('rotate', 'Повернуть на 90°    R', 'turn()', !pg.turn && !allowViolations) +
      textBtn('minus', 'Снять с листа    Del', 'dropPart(pick)');
  h += '<hr>' + textBtn('x', 'Снять выделение    Esc', 'clearPick()');
  pop(e.clientX, e.clientY, h);
}
Object.assign(paths, {
  group: 'M2 2h20v20H2zM5 5h8v8H5zM11 11h8v8h-8z',
  ungroup: 'M2 2h8v8H2zM14 14h8v8h-8zM14 2h8v8M2 14v8h8',
});
canvas.oncontextmenu = $('tree').oncontextmenu = canvasMenu;

function moveOnSheet(os, i, check = true) {
  let ids = os.map((q) => q.i),
    other = pg.items.filter((o) => !ids.includes(o.i));
  if (!fitsSet(os, other, pg)) {
    if (os.length > 1 && os.every((o) => !onPage(o.i)) && !allowViolations) {
      draw();
      return propose44(
        pg,
        os,
        (items) => {
          if (!room(0, items.length)) return;
          record();
          pg.items.push(...items);
          let left = os.filter((o) => !items.some((b) => b.i === o.i)).map((o) => o.i);
          if (left.length) {
            persist();
            updateSelected(left);
          } else saveSelection(items, items[0].i, true);
        },
        true
      );
    }
    if (!allowViolations || !manualAllowed(os, other, pg)) return rejected44(os, other);
  }
  if (!room(0, other.length + os.length - pg.items.length)) return;
  record();
  pg.items = other.concat(os);
  saveSelection(os, i, check);
}

function moveFree(os, i, check = true) {
  // Match format 1 slot limits before touching the page, selection or history.
  if (workbench && os.some(o => !Number.isFinite(o.x) || !Number.isFinite(o.y) ||
      Math.abs(o.x) > 10000000 || Math.abs(o.y) > 10000000)) {
    draw();
    return toast('Деталь осталась на месте. Впишите чертёж и повторите перенос.');
  }
  if (!canStartWorking()) return;
  record();
  startWorking();
  let ids = os.map((o) => o.i);
  if (sheetPage(pg)) pg.items = pg.items.filter((o) => !ids.includes(o.i));
  saveLayout(os);
  saveSelection(os, i, check);
}
function dropPart(i) {
  if (!onPage(i)) return;
  let ids = selectionFor(i).filter((k) => onPage(k));
  record();
  pg.items = pg.items.filter((o) => !ids.includes(o.i));
  for (let k of ids) if (pg.layout && !groupAt(k)) delete pg.layout[k];
  persist();
  updateSelected([], i);
}
function turn() {
  if (!onPage(pick) || (!pg.turn && !allowViolations)) return toast('Разрешите поворот в настройках листа');
  let ids = selectionFor(pick);
  if (!validSide(ids)) return toast('Выберите детали одного листа');
  let rotated = spinPieces(pagePositions(ids)),
    b = limits(rotated);
  let dx = Math.min(0, pg.w - pg.right - b.x - b.w),
    dy = Math.min(0, pg.h - pg.bottom - b.y - b.h);
  moveOnSheet(allowViolations ? rotated : shiftPieces(rotated, dx, dy), pick, ids.length > 1 || marked.has(pick));
}
function commit(o) {
  let before = onPage(o.i),
    ids = selectionFor(o.i);
  if (!before || !validSide(ids)) return;
  let os = shiftPieces(pagePositions(ids), o.x - before.x, o.y - before.y);
  moveOnSheet(os, o.i, marked.has(o.i) || ids.length > 1);
}
// Maximal empty rectangles, in millimetres. Existing placements are fixed obstacles.
function subtractBlock(free, b, g) {
  const x1 = roundMM(b.x - g),
    y1 = roundMM(b.y - g),
    x2 = roundMM(b.x + b.w + g),
    y2 = roundMM(b.y + b.h + g);
  let next = [];
  for (let f of free) {
    const right = roundMM(f.x + f.w),
      bottom = roundMM(f.y + f.h);
    if (x2 <= f.x || y2 <= f.y || x1 >= right || y1 >= bottom) {
      next.push(f);
      continue;
    }
    if (x1 > f.x) next.push({ ...f, w: roundMM(x1 - f.x) });
    if (y1 > f.y) next.push({ ...f, h: roundMM(y1 - f.y) });
    if (x2 < right) next.push({ ...f, x: x2, w: roundMM(right - x2) });
    if (y2 < bottom) next.push({ ...f, y: y2, h: roundMM(bottom - y2) });
  }
  return next.filter(
    (f, i) =>
      !next.some(
        (r, j) =>
          i !== j &&
          r.x <= f.x &&
          r.y <= f.y &&
          r.x + r.w >= f.x + f.w - 1e-6 &&
          r.y + r.h >= f.y + f.h - 1e-6 &&
          (j < i || r.w * r.h > f.w * f.h + 1e-6)
      )
  );
}
function addToSheet(p, os, preferred = null, subset = false) {
  const problem = (error) => ({ error });
  if (!os.length) return problem('Нечего добавлять на лист.');
  if (os.some((o) => p.items.some((z) => z.i === o.i))) return problem('На листе уже есть выбранный экземпляр.');
  let thickness = new Set(os.map(stockOf));
  if (thickness.size > 1)
    return problem('Выбраны детали разного материала или толщины. Создайте новый раскрой для разделения по листам.');
  if (p.items.length && stockOf(p.items[0]) !== stockOf(os[0]))
    return problem('Материал или толщина не совпадают. На листе ' + p.items[0].t + ' мм, выбрано ' + os[0].t + ' мм.');
  const grouped = new Map();
  for (let o of os) {
    let key = o.gid ? 'g' + o.gid : o.i;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(o);
  }
  let free = [{ x: p.b, y: p.top, w: p.w - p.b - p.right, h: p.h - p.top - p.bottom }];
  for (let b of envelopes(p.items)) free = subtractBlock(free, b, p.g);
  let units = [];
  for (let group of grouped.values()) {
    if (!cleanGap(group, p.g))
      return problem('В группе ' + group[0].gid + ' зазор меньше ' + p.g + ' мм. Измените группу или профиль.');
    let base = relative(group);
    let variants = [base, spinPieces(base)].filter((os) => os.every((o) => directions(p, o).includes(!!o.r)));
    if (!variants.length) return problem('Нарушена ориентация деталей. Проверьте направление текстуры или группу.');
    let variantsWithBounds = variants.map((parts) => ({ parts, ...limits(parts) }));
    let { w, h } = variantsWithBounds[0];
    units.push({ w, h, area: w * h, variants: variantsWithBounds });
  }
  const fits = (v, f) => v.w <= f.w + 0.00001 && v.h <= f.h + 0.00001;
  if (!subset && units.some((u) => !u.variants.some((v) => free.some((f) => fits(v, f))))) {
    let u = units.find((u) => !u.variants.some((v) => free.some((f) => fits(v, f))));
    return problem(
      'Нет свободного прямоугольника для ' +
        roundMM(u.w) +
        ' × ' +
        roundMM(u.h) +
        ' мм с зазором ' +
        p.g +
        ' мм.' +
        (p.turn ? '' : ' Поворот отключён.')
    );
  }
  if (preferred && units.length === 1)
    for (let v of units[0].variants) {
      let trial = shiftPieces(
        v.parts,
        clamp(preferred.x - v.w / 2, p.b, p.w - p.right - v.w),
        clamp(preferred.y - v.h / 2, p.top, p.h - p.bottom - v.h)
      );
      if (fitsSet(trial, p.items, p)) return { items: trial };
    }
  const metrics = [(u) => u.area, (u) => Math.max(u.w, u.h), (u) => u.h, (u) => u.w, (u) => Math.min(u.w, u.h)];
  function choices(u, slots, method, wide) {
    let seen = new Set(),
      out = [];
    for (let v of u.variants)
      for (let f of slots) {
        if (!fits(v, f)) continue;
        let dx = f.w - v.w,
          dy = f.h - v.h;
        let corners = wide
          ? [
              [0, 0],
              [dx, 0],
              [0, dy],
              [dx, dy],
            ]
          : [[0, 0]];
        for (let [a, b] of corners) {
          let x = roundMM(f.x + a),
            y = roundMM(f.y + b),
            key = [x, y, v.w, v.h].join();
          if (seen.has(key)) continue;
          seen.add(key);
          let score =
            method === 0 ? Math.min(dx, dy) * 1e7 + Math.max(dx, dy) : method === 1 ? f.w * f.h : (y + v.h) * 1e7 + x;
          if (p.options.layout_mode === 'vacuum_table' && p.options.vacuum?.direction !== 'optimal' && v !== u.variants[0])
            score += 1e15;
          out.push({ x, y, w: v.w, h: v.h, v, score });
        }
      }
    return out.sort((a, b) => a.score - b.score || a.y - b.y || a.x - b.x);
  }
  if (subset) return subsetSearch(p, units, free, choices, metrics);
  if (sum44(os) + occupied(p) > p.w * p.h + 0.0001)
    return problem('Суммарная площадь деталей больше свободной площади листа.');
  let budget = 1800;
  function search(order, slots, method, wide, placed = []) {
    if (!order.length) return fitsSet(placed, p.items, p) ? placed : null;
    if (wide && --budget < 0) return null;
    let index = 0,
      opts = choices(order[0], slots, method, wide);
    if (wide)
      for (let j = 1; j < order.length && opts.length; j++) {
        let alt = choices(order[j], slots, method, true);
        if (alt.length < opts.length) {
          opts = alt;
          index = j;
        }
      }
    let remaining = order.filter((_, idx) => idx !== index);
    for (let candidate of opts) {
      let items = shiftPieces(candidate.v.parts, candidate.x, candidate.y);
      let found = search(remaining, subtractBlock(slots, candidate, p.g), method, wide, placed.concat(items));
      if (found) return found;
      if (!wide || budget < 0) break;
    }
    return null;
  }
  for (let metric of metrics) {
    let order = units.slice().sort((a, b) => metric(b) - metric(a) || b.area - a.area);
    for (let method = 0; method < 3; method++) {
      let items = search(order, free, method, false);
      if (items) return { items };
    }
  }
  if (units.length <= 20) {
    let items = search(
      units.slice().sort((a, b) => b.area - a.area),
      free,
      0,
      true
    );
    if (items) return { items };
  }
  return problem('Не удалось разместить весь выбор без сдвига уже уложенных деталей. Попробуйте «Переразложить».');
}
function sendTo(n, i = pick, dupe = false, os = null) {
  let ids = selectionFor(i),
    freshPage = n === -2,
    c = freshPage ? forNew() : book.pages[n];
  if (!c || !valid(c) || (!freshPage && !sheetPage(c))) return toast('Выберите рабочий лист');
  let target = freshPage ? { ...c, items: [] } : c;
  let adding = ids.filter((k) => !target.items.some((t) => t.i === k));
  if (!adding.length) {
    draw();
    return toast('Все выбранные детали уже на этом листе.');
  }
  if (adding.some((k) => groupAt(k) && memberIds(groupAt(k)).some((j) => !adding.includes(j))))
    return toast('Часть группы уже есть на листе. Группу нужно переносить целиком.');
  if (!validSide(adding)) return toast('Выберите детали с листа или из остатка.');
  let input = (os || pagePositions(adding)).filter((o) => adding.includes(o.i));
  return propose44(target, input, (items) => {
    let accepted = items.map((o) => o.i),
      remaining = adding.filter((k) => !accepted.includes(k));
    let already = ids.length - adding.length;
    if (!room(freshPage ? 1 : 0, onPage(accepted[0]) && !dupe ? 0 : items.length)) return;
    adding = accepted;

    record();
    if (onPage(adding[0]) && !dupe && pg !== target) pg.items = pg.items.filter((o) => !adding.includes(o.i));
    if (freshPage) {
      target = fresh('sheet', c);
      n = book.pages.push(target) - 1;
    }
    target.items.push(...items);
    let lead = adding.includes(i) ? i : adding[0];
    if (n === tab) {
      persist();
      if (remaining.length) updateSelected(remaining);
      else updateSelected(adding.length > 1 ? adding : [], lead);
    } else {
      go(n, lead);
      if (adding.length > 1) updateSelected(adding, lead);
    }
    toast(
      (dupe ? 'Копирование' : 'Размещено') +
        ' · ' +
        amount(items) +
        ' → ' +
        target.label +
        (already ? ' · уже на листе ' + already : '') +
        (remaining.length ? ' · осталось ' + remaining.length : '')
    );
  });
}

function boardPart(part, slot, X, Y, f, where, tx, ty, slots, placements) {
  // Keep a rigid shape on the staging area at any zoom. The source order stays untouched.
  if (where === 'rest' && !pg.layout?.[slot.i]) {
    let g = groupAt(slot.i);
    if (g) {
      let origin = g.parts[0],
        slot0 = slots.find((t) => t.i === origin.i),
        member = g.parts.find((t) => t.i === slot.i);
      if (slot0 && g.parts.every((o) => placements ? !placements.has(localKey(o.i)) : leftAt(tab).includes(o.i))) {
        X += slot0.x - slot.x + (member.x - origin.x) * f;
        Y += slot0.y - slot.y + (member.y - origin.y) * f;
      }
    }
  }
  let i = slot.i,
    o = !ro && !solo && pg?.layout?.[i];
  if (drag?.stage === 'sheet' && drag.ids.includes(i)) return '';
  if (drag?.stage === 'board' && drag.ids.includes(i)) o = drag.trial.find((t) => t.i === i);
  if (o) {
    X = o.x * f;
    Y = o.y * f;
  }
  return part(i, X, Y, f, o ? !!o.r : where === 'rest' && !!groupAt(i)?.parts.find((z) => z.i === i)?.r, where);
}
function groupBoxes() {
  if (ro || solo) return [];
  return groupsOf().flatMap((g) => {
    let rects = cache.filter((r) => groupAt(r.i) === g);
    if (rects.length !== g.parts.length) return [];
    const bounds = limits(rects), { x, y, w } = bounds, i = g.parts[0].i;
    const placed = onPage(i);
    const header = { x: x - 2, y: !workbench && placed ? y + 1 : y - 15, w: Math.min(w + 4, 67), h: 13 };
    const visible = !workbench || (w > 56 && header.y >= (placed && boxPos ? boxPos.y : 0) &&
      !cache.some(r => intersects(r, header)));
    return [{ ...bounds, i, g, rects, header: visible ? header : null }];
  });
}
function hitGroup(e) {
  const [x, y] = pointer(e), boxes = groupBoxes();
  // Hit the visible caption first, in SVG paint order, even above a placed group.
  if (workbench) {
    const caption = boxes.findLast(({ header: h }) =>
      h && x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h);
    if (caption) return caption.i;
  }
  return boxes.find(
    (q) => x >= q.x - 2 && x <= q.x + q.w + 2 && y >= q.y - (workbench || onPage(q.i) ? 2 : 15) && y <= q.y + q.h + 2
  )?.i;
}
function boxHits(r) {
  return expandIds(
    cache
      .concat(groupBoxes())
      .filter((o) => intersects(o, r))
      .map((o) => o.i)
  );
}
function withModifiers(base, ids, add, flip) {
  let result = new Set(add || flip ? base : []);
  for (let i of ids) flip && base.has(i) ? result.delete(i) : result.add(i);
  return [...result];
}
function extras() {
  let html = '';
  for (const { x, y, w, h, g, rects, header } of groupBoxes()) {
    const sel = rects.some((r) => marked.has(r.i) || (activePick && r.i === pick));
    html += `<g pointer-events="none" class="gFrame"><rect x="${x - 2}" y="${y - 2}" width="${w + 4}" height="${
      h + 4
    }" stroke="${sel ? '#0061b9' : '#526782'}" fill="none" stroke-dasharray="5 3" stroke-width="${
      sel ? 1.4 : 0.9
    }"/>`;
    if (header) {
      html += `<rect x="${header.x}" y="${header.y}" width="${header.w}" height="${header.h}" fill="${sel ? '#135b9a' : '#526782'}"/>`;
      if (w > 56) html += svgTxt(x + 2, header.y + 10, 'Группа ' + g.id, 'white', 10, 'start');
    }
    html += '</g>';
  }
  if (drag?.marquee) {
    let b = drag.marquee;
    html += `<rect class="marquee" pointer-events="none" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="#0376da" fill-opacity=".08" stroke="#0068c0" stroke-dasharray="4 2" stroke-width="1"/>`;
  }
  return html;
}
function floatSelection(e, os, copyOp, parts = a) {
  let g = $('floatpart'),
    b = limits(os),
    f = Math.min(154 / b.w, 118 / b.h);
  g.innerHTML = `<svg width="${b.w * f}" height="${b.h * f}" viewBox="0 0 ${b.w} ${b.h}">${relative(os)
    .map(
      (o) =>
        `<g transform="translate(${o.x} ${o.y})"><rect width="${o.w}" height="${
          o.h
        }" stroke="#000" fill="#d9edff" vector-effect="non-scaling-stroke"/><g transform="${
          o.r ? 'translate(' + o.w + ' 0) rotate(90)' : ''
        }" fill="none" stroke="black">${scheme(parts[o.i], parts[o.i].w, parts[o.i].h, true)}</g></g>`
    )
    .join('')}</svg><span>${copyOp ? 'Копия · ' : ''}${amount(os)}</span>`;
  g.hidden = false;
  g.style.left = clamp(e.clientX - g.offsetWidth / 2, 1, innerWidth - g.offsetWidth - 1) + 'px';
  g.style.top = Math.max(2, e.clientY - g.offsetHeight - 7) + 'px';
}
function previewMove(d, x, y, e) {
  if (!validSide(d.ids)) {
    d.error = 'Выберите детали из одной области';
    return;
  }
  if (!d.start || !d.hit) return;
  let on = !!onPage(d.i),
    over =
      sheetPage(pg) &&
      !solo &&
      x >= boxPos.x - 12 &&
      x <= boxPos.x + boxPos.w + 12 &&
      y >= boxPos.y - 12 &&
      y <= boxPos.y + boxPos.h + 12;
  if (real(pg) || !on) {
    let strip = $('pages').getBoundingClientRect();
    if (e.clientY >= strip.top && e.clientX >= strip.left && e.clientX <= strip.right) {
      if (e.clientX < strip.left + 24) $('pages').scrollLeft -= 20;
      if (e.clientX > strip.right - 24) $('pages').scrollLeft += 20;
    }
    let dest = transferHover(e);
    if (dest != null && dest !== tab) {
      d.stage = 'transfer';
      floatSelection(e, d.start, e.ctrlKey || e.metaKey);
      draw();
      return;
    }
    clearTransfer();
  }
  let ref = d.start.find((o) => o.i === d.i),
    fx = (d.x - d.hit.x) / d.hit.w,
    fy = (d.y - d.hit.y) / d.hit.h;
  if (!over && (!on || x < boxPos.x - 12)) {
    if (workbench && (!Number.isFinite(boardScale) || boardScale <= 0)) {
      d.error = 'Увеличьте рабочую область и повторите перенос.';
      return;
    }
    let f = boardScale,
      dx = (x - center[0] - pan[0]) / view / f + center[0] / f - ref.x - ref.w * fx,
      dy = (y - center[1] - pan[1]) / view / f + center[1] / f - ref.y - ref.h * fy;
    d.stage = 'board';
    d.trial = shiftPieces(d.start, dx, dy);
  } else {
    let b = limits(d.start),
      others = pg.items.filter((o) => !d.ids.includes(o.i)),
      g = pg.g;
    function near(val, edges) {
      let edge = edges.reduce((p, t) => (Math.abs(t - val) < Math.abs(p - val) ? t : p));
      return snap && !e.altKey && Math.abs(val - edge) < Math.min(38, 6 / scale) ? edge : roundMM(val);
    }
    let X = near((x - boxPos.x) / scale - ref.w * fx - ref.x + b.x, [
      pg.b,
      pg.w - pg.right - b.w,
      ...others.flatMap((o) => [o.x, o.x + o.w + g, o.x - g - b.w]),
    ]);
    let Y = near((y - boxPos.y) / scale - ref.h * fy - ref.y + b.y, [
      pg.top,
      pg.h - pg.bottom - b.h,
      ...others.flatMap((o) => [o.y, o.y + o.h + g, o.y - g - b.h]),
    ]);
    d.trial = shiftPieces(d.start, X - b.x, Y - b.y);
    d.stage = 'sheet';
    d.invalid = !fitsSet(d.trial, others, pg);
  }
  draw();
}
let boardScale = 1;
canvas.onpointerdown = (e) => {
  if (drag || e.button > 1 || !e.isPrimary) return;
  e.preventDefault();
  document.activeElement?.blur();
  let [x, y] = pointer(e),
    el = e.target.closest('[data-i]'),
    i = el ? +el.dataset.i : hitGroup(e) ?? null;
  let action =
    e.button === 1 || mode === 'hand' ? 'pan' : mode === 'zoom' ? 'zoom' : i == null ? 'select' : solo ? 'pick' : 'move';
  let ids = i === null ? [] : selectionFor(i);
  drag = {
    x,
    y,
    i,
    ids,
    action,
    old: pan.slice(),
    base: new Set(marked),
    checks: workbench && action === 'select' ? new Set(checkedIds()) : null,
    explicit: marked === explicitMarks,
    add: e.shiftKey,
    flip: e.ctrlKey || e.metaKey,
    hit: cache.find((p) => p.i === i),
    start: action === 'move' ? pagePositions(ids) : null,
  };
  canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove = (e) => {
  let [x, y] = pointer(e);
  if (bounds)
    $('coords').textContent =
      'X ' + ((x - bounds.originX) / scale).toFixed(1) + '　Y ' + ((bounds.originY - y) / scale).toFixed(1);
  if (!drag) return;
  const d = drag,
    dx = x - d.x,
    dy = y - d.y;
  if (!d.moved && Math.hypot(dx, dy) < 3) return;
  d.moved = true;
  if (d.action === 'pan') {
    pan = [d.old[0] + dx, d.old[1] + dy];
    draw();
  }
  if (d.action === 'zoom') {
    zoomRect = { x: Math.min(d.x, x), y: Math.min(d.y, y), w: Math.abs(dx), h: Math.abs(dy) };
    draw();
  }
  if (d.action === 'select') {
    d.marquee = { x: Math.min(x, d.x), y: Math.min(y, d.y), w: Math.abs(dx), h: Math.abs(dy) };
    marked = new Set(withModifiers(d.checks || d.base, boxHits(d.marquee), d.add, d.flip));
    tree();
    statusLine();
    draw();
  }
  if (d.action === 'move') previewMove(d, x, y, e);
};
let clickTime = 0,
  lastI = -1;
canvas.onpointerup = (e) => {
  let d = drag;
  drag = null;
  if (!d) return;
  if (d.error) {
    draw();
    return toast(d.error);
  }
  if (d.action === 'select') {
    if (!d.moved && !d.flip && !d.add) return clearPick();
    if (workbench && !d.moved) return;
    if (workbench && !editChecks(all(), marked)) {
      marked = d.base;
      if (d.explicit) explicitMarks = marked;
      return render();
    }
    updateSelected([...marked], undefined, true);
    return;
  }
  if (d.action === 'move' && d.moved) {
    let dest = transferHover(e);
    clearTransfer();
    if (dest != null && dest !== tab && d.stage === 'transfer') return sendTo(dest, d.i, e.ctrlKey || e.metaKey, d.start);
    let [x, y] = pointer(e);
    if (d.stage === 'transfer' || !d.trial || x < 0 || y < 0 || x > canvas.clientWidth || y > canvas.clientHeight)
      return draw();
    let check = d.ids.length > 1 || d.base.has(d.i);
    return d.stage === 'sheet' ? moveOnSheet(d.trial, d.i, check) : moveFree(d.trial, d.i, check);
  }
  if (d.action === 'zoom') {
    let r = zoomRect;
    zoomRect = null;
    if (!r || Math.min(r.w, r.h) < 4) return zoom(1.5, d.x, d.y);
    let [x, y] = center;
    pan = [pan[0] + x - r.x - r.w / 2, pan[1] + y - r.y - r.h / 2];
    return zoom(Math.min((2 * x) / r.w, (2 * y) / r.h));
  }
  if (d.moved || d.action === 'pan' || d.i == null) return;
  if (d.flip || d.add) return extendClick(d.i, d.add);
  if (lastI === d.i && Date.now() - clickTime < 380) {
    clickTime = 0;
    focusPart();
    return;
  }
  clickTime = Date.now();
  lastI = d.i;
  marked = new Set(groupAt(d.i) ? expandIds([d.i]) : []);
  selectPart(d.i, true);
};
function cancelMove() {
  if (drag?.base) {
    marked = drag.base;
    if (drag.explicit) explicitMarks = marked;
  }
  drag = zoomRect = null;
  clearTransfer();
  render();
}
canvas.onpointercancel = cancelMove;

function groupDims(i) {
  let g = groupAt(i),
    os = onPage(i) ? memberIds(g).map(onPage) : g.parts;
  let b = limits(os);
  return roundMM(b.w) + ' × ' + roundMM(b.h);
}

canvas.onwheel = (e) => {
  if (e.ctrlKey) return;
  e.preventDefault();
  zoom(e.deltaY > 0 ? 0.88 : 1 / 0.88, ...pointer(e));
};
$('pages').onwheel = (e) => {
  e.preventDefault();
  $('pages').scrollLeft += e.deltaY || e.deltaX;
};
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#popup')) hideMenu();
});
$('popup').addEventListener('click', hideMenu);
document.addEventListener('keydown', (e) => {
  if (workbench && (e.code === 'F6' || e.key === 'F6')) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    if (!e.repeat && !panelDrag) requestView('toggle');
    return;
  }
  if (workbench && e.key === 'Escape' && (sheetExpanded || panelDrag || e.repeat)) {
    if (e.defaultPrevented || e.isComposing || $('dlg').open) return;
    e.preventDefault();
    if (!e.repeat) escapeViewport();
    return;
  }
  if (workbench && e.target.closest('.panelGrip')) return;
  if (dragCard?.rows) {
    if (e.key === 'Escape') {
      e.preventDefault();
      dragCard = null;
      clearTransfer();
    }
    return;
  }
  if (e.key === 'Escape') {
    const dismissing = workbench && !$('popup').hidden && $('popup').querySelector('.placementList');
    hideMenu();
    if (dismissing) {
      e.preventDefault();
      return;
    }
  }
  if (e.code === 'F6' && !large && !$('dlg').open) {
    e.preventDefault();
    toggleView(!listMode);
    return;
  }
  if ($('dlg').open || e.target.matches('input,textarea,select')) return;
  if (large) {
    if (e.key === 'Escape') enlarge();
    return;
  }
  if (e.ctrlKey || e.metaKey) {
    if (!listMode && (e.code === 'KeyG' || e.code === 'KeyU')) {
      e.preventDefault();
      if (!e.repeat) e.shiftKey || e.code === 'KeyU' ? splitGroups() : makeGroup();
      return;
    }
    if (!listMode && e.code === 'KeyA') {
      e.preventDefault();
      const ids = expandIds(cache.map((t) => t.i));
      if (!workbench || editChecks(all(), ids)) {
        updateSelected(ids, undefined, true);
      }
      return;
    }
    if (e.code === 'KeyZ') {
      e.preventDefault();
      undo(e.shiftKey);
    }
    if (e.code === 'KeyS') {
      e.preventDefault();
      saveNow();
    }
    return;
  }

  if (e.key === 'Escape') {
    clearTransfer();
    dragCard = null;
  }
  if (listMode) return;
  if (e.key === 'Tab' && !e.target.closest('button')) {
    e.preventDefault();
    toggleDock();
  }
  if (e.code === 'Escape') {
    hideMenu();
    if (drag) return cancelMove();
    if (activePick || marked.size) return clearPick();
    solo = false;
    setMode('pick');
    fit();
  }
  if (e.code === 'KeyV') setMode('pick');
  if (e.code === 'KeyZ') setMode('zoom');
  if (e.code === 'KeyH') setMode('hand');
  if (e.code === 'KeyF') fit();
  if (e.code === 'KeyD') toggle(0);
  if (e.code === 'KeyG' && !e.repeat && !e.altKey) toggleGrid();
  if (e.key === 'Enter' && !e.target.closest('button')) {
    e.preventDefault();
    let g = e.target.closest('[data-i]');
    if (g) {
      activePick = true;
      pick = +g.dataset.i;
    }
    focusPart();
    tree();
    inspector();
  }
  if (e.key === 'PageUp' || e.key === 'PageDown') {
    e.preventDefault();
    stepTab(e.key === 'PageUp' ? -1 : 1);
  }
  if (!activePick) return;
  if (e.key.startsWith('Arrow') && !onPage(pick) && !solo && marked.size) {
    e.preventDefault();
    let m = step * (e.shiftKey ? 10 : 1),
      ids = selectionFor(pick);
    if (validSide(ids))
      moveFree(
        shiftPieces(
          pagePositions(ids),
          m * ((e.key === 'ArrowRight') - (e.key === 'ArrowLeft')),
          m * ((e.key === 'ArrowDown') - (e.key === 'ArrowUp'))
        ),
        pick
      );
    return;
  }
  let o = onPage(pick);
  if (!o) return;
  if (e.code === 'Delete') dropPart(pick);
  if (e.code === 'KeyR') turn();
  if (e.key.startsWith('Arrow')) {
    e.preventDefault();
    let m = step * (e.shiftKey ? 10 : 1);
    commit({
      ...o,
      x: o.x + m * ((e.key === 'ArrowRight') - (e.key === 'ArrowLeft')),
      y: o.y + m * ((e.key === 'ArrowDown') - (e.key === 'ArrowUp')),
    });
  }
});
const compact = matchMedia('(max-width:720px)');
function compactLayout() {
  $('app').classList.toggle('collapsed', compact.matches);
}
compact.addEventListener('change', compactLayout);
compactLayout();
for (let node of [$('bar'), $('tools'), $('more')])
  node.onwheel = (e) => {
    if (node.scrollWidth > node.clientWidth) {
      e.preventDefault();
      node.scrollLeft += e.deltaY || e.deltaX;
    }
  };
const owners = (i) => book.pages.filter((p) => real(p) && p.items.some((o) => o.i === i));
function batch(kind = 'new') {
  let isNew = kind === 'new',
    c = isNew ? forNew() : cfg(),
    pool = all();
  if (!valid(c)) return toast('Проверьте размер листа и отступы');
  let sel = isNew && workbench ? checkedIds() : pool.filter((i) => marked.has(i));
  if (!sel.length && !isNew && pg.items.length) sel = pg.items.map((o) => o.i);
  if (!sel.length) sel = free();
  let list = pool
    .map((i) => {
      let g = memberGroup(i),
        ids = g ? memberIds(g) : [i];
      if (i !== Math.min(...ids)) return '';
      let label = g ? 'Группа ' + g.id + ' · ' + ids.length + ' дет.' : id(a[i]);
      return `<label class="opt" title="${ids
        .map((k) => partInfo(book.parts[k]))
        .join(', ')}"><input type="checkbox" value="${ids}" ${
        ids.every((k) => sel.includes(k)) ? 'checked' : ''
      } onchange="countBatch()"><b>${label}</b> ${g ? size(limits(g.parts)) : size(a[i])} · ${finish(book.parts[i]).t} мм ${
        ids.some(usedAnywhere)
          ? '<span class="flag">×' + Math.max(...ids.map((k) => assignments(localKey(k)).length)) + '</span>'
          : ''
      }</label>`;
    })
    .join('');
  if (!isNew && pg.kind === 'alt') return toast('Для пересчёта примените копию или создайте новый раскрой');
  show(
    isNew ? 'Новый раскрой' : 'Пересчёт раскроя',
    `<div id="batchHead"><label>Профиль раскроя <select id="batchProfile" aria-label="Профиль раскроя" onchange="countBatch()">${db.presets
      .map((t, i) => opt(i, esc(t.name), i === c.profile))
      .join('')}</select></label><b>Лист ${c.w} × ${c.h} мм</b></div><div id="batchDetails"></div>
 <div class="row"><button onclick="tickBatch(true)">Все</button><button onclick="tickFree()">Свободные</button><button onclick="tickBatch(false)">Снять</button><span class="grow"></span><b id="batchCount"></b></div>
 <div id="choices">${list}</div><small>× — уже размещено на других листах. Повторный выбор создаёт новое размещение. ${
      isNew ? '' : 'Текущая раскладка будет заменена. '
    }При необходимости добавятся следующие листы.</small>
 ${isNew ? textBtn('dup', 'Весь заказ в новом варианте', 'runFull()') : ''}<div id="batchErr" class="flag"></div>`,
    `<button id="submitBatch" data-new="${isNew}" class="primary" onclick="runBatch(${isNew})">Разложить</button>`
  );
  countBatch();
}
function tickFree() {
  for (let el of $('choices').querySelectorAll('input')) el.checked = !el.value.split(',').some((k) => usedAnywhere(+k));
  countBatch();
}
function jobResult(c, ids) {
  if (!valid(c)) {
    toast('Проверьте размеры и отступы');
    return;
  }
  if (!ids.length) return toast('Выберите детали');
  let r = pack({ ...c, ids });
  if (r.oversize.length) {
    let err =
      (r.invalidGap
        ? 'Проверьте зазор внутри группы · '
        : 'Не помещаются на пустой лист с выбранными полями и направлением · ') +
      r.oversize.map((i) => textId(a[i]) + ' (' + size(a[i]) + ')').join(', ');
    if (!r.items.length) {
      if ($('dlg').open && $('batchErr')) $('batchErr').textContent = err;
      else show('Раскрой невозможен', workbench ? esc(err) : err);
      return;
    }
    let prompt = $('batchErr');
    if (!prompt || prompt.dataset.accept !== err) {
      if (prompt) {
        prompt.dataset.accept = err;
        prompt.textContent = err + '. Повторите команду, чтобы разложить остальные ' + r.items.length + ' шт.';
      }
      return;
    }
  }
  return r;
}
function runFull() {
  if (!capacity(book.parts.length, doc)) return;
  let c = batchConfig(),
    parts = copy(book.parts),
    r = jobResult(c, all());
  if (!r || !room(r.sheetTotal, r.items.length)) return;
  closeDlg();
  const n = doc.vs.length;
  let serial = n;
  if (workbench) {
    const used = new Set(doc.vs.map(b => b.title.toLowerCase()));
    while (used.has('полный раскрой ' + serial)) serial++;
  }
  doc.vs.push({
    title: 'Полный раскрой ' + serial,
    parts,
    groups: copy(groupsOf()),
    groupSerial: book.groupSerial,
    pages: [],
    cfg: params(c),
    serial: 0,
  });
  activate(n);
  saveJob(r, c, true);
}
function runBatch(isNew) {
  let c = batchConfig(),
    r = jobResult(c, batchIds());
  if (!r || !room(r.sheetTotal - (isNew ? 0 : 1), r.items.length - (isNew ? 0 : pg.items.length))) return;
  closeDlg();
  saveJob(r, c, isNew);
}

function saveJob(r, c, isNew) {
  record();
  book.cfg = params(c);
  db.last = c.profile;
  let start = isNew ? book.pages.length : tab;
  let toAdd = [];
  for (let n = 0; n < r.sheetTotal; n++) {
    let items = r.items.filter((o) => o.s === n);
    if (!isNew && n === 0) Object.assign(pg, params(c), { items: items.map((o) => ({ ...o, s: 0 })) });
    else toAdd.push(fresh('sheet', c, items));
  }
  book.pages.splice(start + (isNew ? 0 : 1), 0, ...toAdd);

  go(start);
  if (pg?.items.some((o) => o.gid) && groupAt(pick)) updateSelected(expandIds([pick]), pick);
  if (!listMode && r.oversize.length) markList(r.oversize, true);

  toast(
    'Размещено ' +
      (r.units !== undefined ? amount(r.items) : r.items.length + ' из ' + r.ids.length) +
      ' · листов ' +
      r.sheetTotal +
      (r.oversize.length ? ' · не поместилось ' + r.oversize.map((i) => textId(a[i])).join(', ') : '')
  );
}
let activePick = true,
  clickedPick = false;
function partMaterial(p, t = finish(p).t) {
  return p.base + (p.thickness !== t ? ' · модель ' + t + ' мм' : '');
}
function partInfo(p, t = finish(p).t) {
  return (
    id(p) +
    ' · ' +
    name(p) +
    ' · ' +
    size(p) +
    ' мм · ' +
    partMaterial(p, t) +
    (listMode && drawing(p)?.kind === 'example' ? '' : drawingLabel(p) ? ' · ' + drawingLabel(p) : '')
  );
}
function selectedAreaText() {
  let ids = marked.size ? [...marked] : activePick && !drag?.marquee ? expandIds([pick]) : [];
  if (!ids.length) return '';
  const area = ids.reduce((sum, i) => sum + a[i].w * a[i].h, 0);
  return `<span id="cadArea" title="Площадь деталей без промежутков · ${area.toLocaleString('ru-RU')} мм²">${
    ids.length
  } дет. · <b>${(area / 1e6).toLocaleString('ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 6 })} м²</b></span>`;
}
function clearPick() {
  if (workbench && marked === explicitMarks && marked.size) editChecks(marked, []);
  clickedPick = false;
  activePick = false;
  marked.clear();
  lastI = -1;
  clickTime = 0;
  if (solo) {
    solo = false;
    view = 1;
    pan = [0, 0];
  }
  hideMenu();
  render();
}
function batchConfig() {
  let button = $('submitBatch'),
    c = button?.dataset.new === 'true' ? forNew() : cfg(),
    sel = $('batchProfile');
  if (sel && +sel.value !== c.profile) c = applyProfileToSize(c, +sel.value);
  return c;
}
function batchDetails(c) {
  let mode = { guillotine: 'Гильотинный', nested: 'Вложенный', vacuum_table: 'Вакуумный стол' }[c.options.layout_mode];
  $('batchDetails').textContent =
    mode +
    ' · зазор ' +
    String(c.g).replace('.', ',') +
    ' мм · ' +
    (c.turn ? 'поворот 90°' : 'без поворота') +
    stockWarning(c, book.parts);
}
function addRemaining() {
  if (!sheetPage(pg) || !activePick) return '';
  let missing = selectionFor(pick).filter((k) => !onPage(k));
  return missing.length
    ? textBtn('plus', 'Добавить на лист' + (missing.length > 1 ? ' · ' + missing.length : ''), 'placeOne(pick)')
    : '';
}
function swapReady() {
  return marked.size === 2 && !solo && [...marked].every((i) => !groupAt(i));
}
function swapSlot(i) {
  let hit = cache.find((q) => q.i === i),
    p = onPage(i) ? pg : null;
  if (!p && !hit && sheetPage(pg)) {
    let choices = owners(i);
    if (choices.length !== 1) return null;
    p = choices[0];
  }
  if (!p && !hit) return null;
  let o = p ? p.items.find((t) => t.i === i) : pagePositions([i])[0];
  return o && !o.gid ? { p, o } : null;
}
function swapCandidates(src, dest) {
  let p = dest.p,
    o = dest.o,
    id = src.o.i;
  let variants = p ? (p.turn ? [o.r, !o.r] : [!!p.swapped]) : [src.o.r];
  let choices = [];
  for (let r of variants) {
    let unit = { i: id, r, s: 0, ...box(id, r) };
    let dx = o.w - unit.w,
      dy = o.h - unit.h;
    let align = [
      [0, 0],
      [0.5, 0.5],
      [1, 1],
      [1, 0],
      [0, 1],
      [0.5, 0],
      [0, 0.5],
      [1, 0.5],
      [0.5, 1],
    ];
    for (let [fx, fy] of align) {
      let x = roundMM(o.x + dx * fx),
        y = roundMM(o.y + dy * fy);
      if (choices.some((t) => t.x === x && t.y === y && t.r === r)) continue;
      choices.push({ ...unit, x, y });
    }
  }
  return choices;
}
function swapSelected() {
  if (!swapReady()) return toast('Выберите две отдельные детали. Для обмена внутри группы сначала разгруппируйте её.');
  let ids = [...marked],
    slots = ids.map(swapSlot);
  if (slots.some((t) => !t)) return toast('Откройте обе детали на холсте или выберите однозначные размещения.');
  let [one, two] = slots;
  if (one.p !== two.p && slots.some((t, k) => t.p?.items.some((o) => o.i === ids[1 - k])))
    return toast('Одна из деталей уже есть на листе назначения.');
  let fixed = new Map(),
    workLayout = ro ? book.pages.find((p) => p.kind === 'work')?.layout : null;
  for (let loc of slots) {
    if (loc.p)
      fixed.set(
        loc.p,
        loc.p.items.filter((o) => !ids.includes(o.i))
      );
    else
      fixed.set(
        null,
        cache
          .filter((q) => q.where !== 'sheet' && !ids.includes(q.i))
          .map((q) => workLayout?.[q.i] || { x: q.mx, y: q.my, w: q.w / (boardScale * view), h: q.h / (boardScale * view) })
      );
  }
  function ok(p, os) {
    if (p) return fitsSet(os, fixed.get(p), p);
    return cleanGap(os, 0) && os.every((o) => !fixed.get(null).some((b) => intersects(o, b, -0.003)));
  }
  let left = swapCandidates(two, one),
    right = swapCandidates(one, two),
    plan;
  outer: for (let x of left)
    for (let y of right) {
      if (one.p === two.p ? !ok(one.p, [x, y]) : !ok(one.p, [x]) || !ok(two.p, [y])) continue;
      plan = [x, y];
      break outer;
    }
  if (!plan) {
    if (slots.some((slot, k) => slot.p && fixed.get(slot.p)[0] && stockOf(fixed.get(slot.p)[0]) !== stockOf(slots[1 - k].o)))
      return toast('Материал или толщина не подходит к листу назначения.');
    return toast('Обмен невозможен. Проверьте габариты, границы и зазоры между деталями.');
  }
  if (!canStartWorking()) return;
  record();
  if (ro) startWorking();
  for (let [p, kept] of fixed) {
    let arriving = plan.filter((_, k) => slots[k].p === p);
    if (p) p.items = kept.concat(arriving);
    else saveLayout(arriving);
  }
  persist();
  updateSelected(ids, ids[0]);
  toast('Позиции ' + textId(a[ids[0]]) + ' и ' + textId(a[ids[1]]) + ' обменены');
}
paths.swap = 'M3 7h17m-5-5 5 5-5 5M21 17H4m5 5-5-5 5-5';

function transfer(n) {
  if (n !== tab) sendTo(n);
}
function placeOne(i) {
  if (sheetPage(pg) && selectionFor(i).some((k) => !onPage(k))) sendTo(tab, i);
}

function transferHover(e) {
  let el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-target],[data-tab],[data-newdrop]');
  let dst = el ? (el.hasAttribute('data-newdrop') ? -2 : +(el.dataset.target ?? el.dataset.tab)) : null;
  let can = dst === -2 || (dst != null && dst >= 0 && (listMode ? !!listRefs[dst] : real(book.pages[dst])));
  document.querySelectorAll('.dropzone').forEach((x) => x.classList.remove('dropzone'));
  if (can && dst !== (listMode ? dragCard?.src : tab)) el.classList.add('dropzone');
  return can ? dst : null;
}
function clearTransfer() {
  document.querySelectorAll('.dropzone').forEach((x) => x.classList.remove('dropzone'));
  document.querySelectorAll('.pickedUp').forEach((x) => x.classList.remove('pickedUp'));
  $('floatpart').hidden = true;
  document.body.classList.remove('carrying', 'rowTransfer');
  cancelAnimationFrame(rowScrollFrame);
  rowScrollFrame = 0;
}
// Each instance keeps the order, working version and original row even on a shared sheet.
const orderCount = sets.length;
function refreshGroups() {
  sets.length = orderCount;
  for (let d of db.docs.slice(orderCount)) sets.push(d.summary);
}
refreshGroups();
const activeBook = (j) => db.docs[j].vs[db.docs[j].v];
const instance = (j, i) => activeBook(j).parts[i].source ?? [j, db.docs[j].v, i].join(':');
const sourceOf = (k) => +k.split(':')[0];
const localKey = (i) => instance(db.o, i);
const orderLabel = (k) => sets[sourceOf(k)].num;
function transferredPart(key, working) {
  // A missing note after a round trip means it was cleared on this copy.
  // Never merge another variant's working fields into a transferred copy.
  return { ...originalFromOrder(key), ...copy(working), source: key, origin: orderLabel(key) };
}
function sourcePart(k) {
  let [j, v, i] = k.split(':').map(Number),
    p = db.docs[j].vs[v].parts[i];
  return { ...copy(p), source: k, origin: sets[j].num, surface: copy(p.surface || sample(j === 1 ? 8 : 0, sets[j].t)) };
}
function sharedDoc(parts, c) {
  let n = db.docs.length - orderCount + 1,
    orders = [...new Set(parts.map((p) => p.origin))],
    ts = [...new Set(parts.map((p) => finish(p).t))];
  return {
    summary: {
      num: 'С' + n,
      name: 'Общий раскрой · ' + orders.join(', '),
      mat: [...new Set(parts.map((p) => p.base))].join(', '),
      t: ts.join(' / '),
      rows: [],
    },
    v: 1,
    vs: [
      { title: 'Оригинал', parts: parts.map((p) => originalFromOrder(p.source)) },
      { title: 'Общий раскрой ' + n, parts: copy(parts), pages: [], serial: 0, cfg: params(c) },
    ],
  };
}
function registerGroup(d) {
  db.docs.push(d);
  refreshGroups();
  return db.docs.length - 1;
}
function inBook(j, b, fn) {
  let old = [book, a, s, db.o];
  try {
    book = b;
    a = b.parts;
    s = sets[j];
    db.o = j;
    return fn();
  } finally {
    [book, a, s, db.o] = old;
  }
}
function selectContext(j) {
  db.o = j;
  s = sets[j];
  doc = db.docs[j];
  book = activeBook(j);
  original = doc.vs[0].parts;
  book.pages ??= [];
  book.serial ??= 0;
  book.cfg ??= initialConfig(book.parts[0]);
}
function sheetIndex() {
  return db.docs.flatMap((d, j) => {
    let b = d.vs[d.v];
    return (b.pages || []).flatMap((p, n) => (real(p) ? [{ j, n, p, b, keys: p.items.map((o) => instance(j, o.i)) }] : []));
  });
}
// Create one index per render, never reuse it across moves or undo.
function placementIndex(refs = sheetIndex()) {
  const byKey = new Map();
  for (const ref of refs)
    for (const key of ref.keys) {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(ref);
    }
  return byKey;
}
function assignments(k) {
  return sheetIndex().filter((r) => r.keys.includes(k));
}
function usedAnywhere(i) {
  return assignments(localKey(i)).length > 0;
}
function crossSheets() {
  if (db.o >= orderCount) return [];
  let prefix = db.o + ':' + doc.v + ':';
  return sheetIndex().filter((r) => r.j !== db.o && r.keys.some((k) => k.startsWith(prefix)));
}
function sheetName(ref) {
  return sets[ref.j].num + ' · ' + title(ref.p);
}
function placementName(ref) {
  const label = ref.j === db.o ? title(ref.p) : sheetName(ref);
  return label + (ref.p.hidden ? ' · скрыт' : '');
}
function sheetsForBook() {
  const keys = new Set(all().map(localKey));
  return sheetIndex().filter(r => r.j === db.o || r.keys.some(k => keys.has(k))).length;
}
function assignmentLabel(i) {
  const links = assignments(localKey(i));
  return links.length ? links.map(placementName).join(', ') : 'Свободна';
}
// Scope the counters to the current order (or shared book), independent of
// the visible page, filters and checks. The index includes all working books.
function placementCounts(index) {
  let used = 0, placements = 0;
  for (const i of all()) {
    const count = index.get(localKey(i))?.length ?? 0;
    if (count) used++;
    placements += count;
  }
  return { used, placements, available: a.length - used, extra: placements - used };
}
function repeatButton(i, count) {
  return `<button class="repeatLink" title="Повтор · ${id(a[i])} · размещений ${count}. Показать листы"
    onclick="event.stopPropagation();showPlacements(this,${i})" ondblclick="event.stopPropagation()">×${count}</button>`;
}
function showPlacements(el, only) {
  const index = placementIndex();
  const keys = only == null ? [...index.keys()] : [localKey(only)];
  const items = keys.map(key => {
    const links = index.get(key);
    if (!links || links.length < 2) return '';
    const [order, variant, slot] = key.split(':').map(Number);
    const origin = db.docs[order].vs[variant];
    const part = '№ ' + sets[order].num + ' · ' + id(origin.parts[slot]);
    return `<b>${part} · ×${links.length} · ${esc(origin.title)}</b>` + links.map(ref => {
      const local = ref.p.items[ref.keys.indexOf(key)].i;
      return `<button onclick="openSheet(${ref.j},${ref.n},${local})">${placementName(ref)}</button>`;
    }).join('');
  }).join('');
  const rect = el.getBoundingClientRect();
  if (items) pop(rect.left, rect.bottom, '<div class="placementList">' + items + '</div>');
}
function placementStatus() {
  const refs = sheetIndex();
  const index = placementIndex(refs);
  const { used, placements, available, extra } = placementCounts(index);
  // Ctrl-copy can duplicate a piece of a different order than the one in focus.
  const projectExtra = refs.reduce((sum, ref) => sum + ref.keys.length, 0) - index.size;
  const scope = db.o < orderCount ? '№ ' + s.num + ' · ' + s.name : 'Общий раскрой ' + s.num;
  const detail = listMode
    ? 'В проекте листов ' + refs.length
    : (ro ? 'Оригинал' : title(pg)) + (sheetPage(pg) ? ' · на листе ' + amount(pg.items) : '');
  return `<span>Черновик · ${scope}</span><span>Размещено ${used} из ${a.length} шт. · Свободно ${available}</span>
    <span>Размещений ${placements}${extra ? ' (+' + extra + ')' : ''}</span>${projectExtra ? `<button class="repeatLink" onclick="showPlacements(this)"
    title="Дополнительные размещения во всех заказах проекта. Показать листы">Повторы +${projectExtra} в проекте</button>` : ''}
    <span class="optional">${detail}</span><span class="grow"></span>${
      listMode ? '<span>F6 · CAD / Задания</span>' :
      (marked.size ? '<span>Выбрано ' + marked.size + '</span>' : '') + selectedAreaText() + '<span id="coords">X —　Y —</span>'
    }<span>мм</span>`;
}
function openSheet(j, n, i, fromTree = false) {
  if (workbench && !listMode && !canLeaveView()) return;
  if (listMode) {
    if (workbench) return toggleView(false, { j, n, i });
    listMode = false;
    clearTransfer();
    document.body.classList.remove('listing');
  }
  if (fromTree && workbench && j === db.o && sheetPage(pg)) return go(n, i, true);
  if (j !== db.o) selectContext(j);
  go(n, i);
}
function jumpToAssigned(i) {
  let r = assignments(localKey(i))[0];
  if (r) openSheet(r.j, r.n, r.p.items[r.keys.indexOf(localKey(i))].i, true);
}
function rememberPanel() {
  db.checked = [...listSelection];
  db.showAll = showAllSheets;
  persist();
}
let listRefs = [],
  focusSheet = null,
  previousCAD = null,
  jobPick = null,
  deskOptions = null;
function focusCard(p) {
  focusSheet = p;
  let i = listRefs.findIndex((r) => r.p === p);
  if (i >= 0)
    $('jobDesk')
      .querySelector('[data-target="' + i + '"]')
      ?.scrollIntoView({ block: 'nearest' });
}
function setOrder(j) {
  if (j === db.o) return;
  managerFilter = 'all';
  managerQuery = '';
  deskOptions = deskOptions || params(cfg());
  selectContext(j);
  tab = -1;
  sync();
  pick = 0;
  marked.clear();
  render();
  $('jobscroll').scrollTop = 0;
}
let allowViolations = false;
const mm44 = (n) => String(+n.toFixed(3)).replace('.', ',');
const m244 = (n) => (n / 1e6).toLocaleString('ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 4 }) + ' м²';
const pct44 = (p, area) => mm44(Math.round((1000 * area) / (p.w * p.h)) / 10) + ' %';
function occupied(p, os = p.items) {
  // Area of the union clipped to the stock. Overlaps are counted once.
  let boxes = os
    .map((o) => [Math.max(o.x, 0), Math.min(p.w, o.x + o.w), Math.max(o.y, 0), Math.min(p.h, o.y + o.h)])
    .filter((b) => b[0] < b[1] && b[2] < b[3])
    .sort((a, b) => a[2] - b[2]);
  let xs = [...new Set(boxes.flatMap((b) => b.slice(0, 2)))].sort((a, b) => a - b),
    area = 0;
  for (let k = 1; k < xs.length; k++) {
    let h = 0,
      end = 0;
    for (let [x, X, y, Y] of boxes)
      if (x < xs[k] && X > xs[k - 1] && Y > end) {
        h += Y - Math.max(end, y);
        end = Y;
      }
    area += h * (xs[k] - xs[k - 1]);
  }
  return Math.min(p.w * p.h, area);
}
function sheetTotalLine(p, x, y, u, count, issues) {
  let area = occupied(p),
    free = p.w * p.h - area;
  let title = 'На листе ' + amount(p.items) + (p.kind === 'alt' ? ' · Копия' : ' · Осталось ' + count);
  let text = 'Занято ' + m244(area) + '   /   Свободно ' + m244(free);
  let size = clamp(u / 23, 8, 11);
  return `<g id="sheetTotals" pointer-events="none">${svgTxt(
    x,
    y + 15,
    title + (issues ? '  ·  С нарушениями ' + issues : ''),
    issues ? '#bf1e17' : '#44566a',
    size,
    'start'
  )}${svgTxt(x, y + 30, text, '#263f57', size, 'start')}</g>`;
}
function geometryNotes(p, parts, items = p.items) {
  let notes = new Map(),
    add = (o, msg) => {
      if (!notes.has(o.i)) notes.set(o.i, []);
      notes.get(o.i).push(msg);
    };
  let ref = (o) => '№ ' + textId(parts[o.i], parts);
  function conflict(o, b, extra = '') {
    let dx = Math.max(o.x - b.x - b.w, b.x - o.x - o.w),
      dy = Math.max(o.y - b.y - b.h, b.y - o.y - o.h);
    if (Math.max(dx, dy) >= p.g - 0.00001) return;
    let msg =
      Math.max(dx, dy) < -0.00001
        ? 'Пересечение с ' +
          extra +
          ref(b) +
          ' на ' +
          mm44(Math.min(o.x + o.w, b.x + b.w) - Math.max(o.x, b.x)) +
          ' × ' +
          mm44(Math.min(o.y + o.h, b.y + b.h) - Math.max(o.y, b.y)) +
          ' мм'
        : 'Зазор до ' + extra + ref(b) + ' — ' + mm44(Math.max(0, dx, dy)) + ' мм, минимум ' + mm44(p.g) + ' мм';
    add(o, msg);
  }
  for (let [j, o] of items.entries()) {
    for (let [side, d, min] of [
      ['слева', o.x, p.b],
      ['сверху', o.y, p.top],
      ['справа', p.w - o.x - o.w, p.right],
      ['снизу', p.h - o.y - o.h, p.bottom],
    ]) {
      if (d < min - 0.00001)
        add(
          o,
          (d < -0.00001
            ? 'Выход за край ' + side + ' на ' + mm44(-d) + ' мм'
            : 'Отступ ' + side + ' ' + mm44(Math.max(0, d)) + ' мм') +
            ', нужен отступ ' +
            mm44(min) +
            ' мм'
        );
    }
    if (!directions(p, o).includes(!!o.r)) add(o, 'Поворот запрещён профилем или направлением текстуры');
    for (let b of items.slice(j + 1)) {
      conflict(o, b);
      conflict(b, o);
    }
  }
  let blocks = envelopes(items);
  for (let b of blocks) {
    let anchor = items.find((o) => o.i === b.i);
    if (!anchor.gid) continue;
    let group = items.filter((o) => o.gid === anchor.gid);
    for (let o of items)
      if (o.gid !== anchor.gid && intersects(o, b, p.g - 0.00001) && !group.some((m) => intersects(o, m, p.g - 0.00001))) {
        add(o, 'Нарушена зона группы ' + anchor.gid + ' · зазор ' + mm44(p.g) + ' мм');
        for (let m of group) add(m, 'В зоне группы ' + anchor.gid + ' находится ' + ref(o));
      }
  }
  return notes;
}
function reason44(notes, i) {
  return notes.has(i) ? '&#10;' + notes.get(i).map(esc).join('&#10;') : '';
}
function violationInfo(p) {
  let notes = geometryNotes(p, a);
  return notes.size
    ? `<details class="faultList" open><summary>С нарушениями · ${notes.size}</summary>${[...notes]
        .map(
          ([i, msg]) =>
            `<button onclick="selectPart(${i})" title="${msg.map(esc).join('&#10;')}"><b>${id(a[i])}</b> ${esc(
              msg.join(' · ')
            )}</button>`
        )
        .join('')}</details>`
    : '';
}
function allowDraft(val) {
  allowViolations = val;
  bars();
  inspector();
  draw();
}
function allowSwitch() {
  return `<label class="draftSwitch" title="Ручная правка зазоров, отступов и поворота. Alt отключает привязку. Автораскрой сохраняет ограничения."><input type="checkbox" id="allowViolations" ${
    allowViolations ? 'checked' : ''
  } onchange="allowDraft(this.checked)">Разрешить нарушения</label>`;
}
function manualAllowed(os, other, p) {
  if (!os.length || new Set(os.map((o) => o.i)).size !== os.length || os.some((o) => other.some((b) => o.i === b.i)))
    return false;
  if (new Set([...os, ...other].map(stockOf)).size !== 1) return false;
  return os.every(
    (o) => [o.x, o.y, o.w, o.h].every(Number.isFinite) && o.x < p.w && o.y < p.h && o.x + o.w > 0 && o.y + o.h > 0
  );
}
function rejected44(os, other) {
  draw();
  if (!manualAllowed(os, other, pg))
    return toast('Проверьте толщину модели. Каждая деталь должна хотя бы частично находиться на листе.');
  let msg = geometryNotes(pg, a, other.concat(os)).get(os[0].i)?.[0] || 'Нарушение границ или зазоров';
  toast(msg + '. Для ручной правки включите «Разрешить нарушения».');
}
function forcedLayout(p, os, placed) {
  let result = placed.slice(),
    missing = os.filter((o) => !placed.some((q) => q.i === o.i));
  if (new Set(p.items.concat(os).map(stockOf)).size !== 1) return null;
  for (let unit of blocks44(missing)) {
    let base = relative(unit),
      b = limits(base),
      best,
      loss = Infinity,
      others = p.items.concat(result);
    let xs = [0, p.b, (p.w - b.w) / 2, p.w - b.w, ...others.flatMap((o) => [o.x + o.w, o.x - b.w])];
    let ys = [0, p.top, (p.h - b.h) / 2, p.h - b.h, ...others.flatMap((o) => [o.y + o.h, o.y - b.h])];
    for (let x of new Set(xs))
      for (let y of new Set(ys)) {
        if (
          x < Math.min(0, p.w - b.w) ||
          x > Math.max(0, p.w - b.w) ||
          y < Math.min(0, p.h - b.h) ||
          y > Math.max(0, p.h - b.h)
        )
          continue;
        let trial = shiftPieces(base, x, y);
        if (!manualAllowed(trial, others, p)) continue;
        let sum = 0;
        for (let o of trial)
          for (let q of others)
            sum +=
              Math.max(0, Math.min(o.x + o.w, q.x + q.w) - Math.max(o.x, q.x)) *
              Math.max(0, Math.min(o.y + o.h, q.y + q.h) - Math.max(o.y, q.y));
        if (sum < loss) {
          loss = sum;
          best = trial;
        }
      }
    if (!best) return null;
    result.push(...best);
  }
  return result;
}

function blocks44(items) {
  let by = new Map();
  for (let o of items) {
    let k = o.gid ? 'g' + o.gid : o.i;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(o);
  }
  return [...by.values()];
}
const sum44 = (os) => os.reduce((sum, o) => sum + o.w * o.h, 0);
// Use the same free rectangles and clearances as the full search.
// Compare multiple pack orders and keep a beam of competing partial layouts.
function subsetSearch(p, units, free, choices, metrics) {
  let best = { area: 0, items: [] };
  function retain(state) {
    if (
      (state.area > best.area || (state.area === best.area && state.items.length > best.items.length)) &&
      fitsSet(state.items, p.items, p)
    )
      best = state;
  }
  function put(state, c) {
    let items = shiftPieces(c.v.parts, c.x, c.y);
    return { items: state.items.concat(items), area: state.area + sum44(items), slots: subtractBlock(state.slots, c, p.g) };
  }
  let start = { items: [], area: 0, slots: free };
  let sorted = (fn) => units.slice().sort((x, y) => fn(y) - fn(x) || y.area - x.area);
  let orders = [
    ...metrics,
    (u) => sum44(u.variants[0].parts),
    (u) => -u.area,
    (u) => -choices(u, free, 0, false).length,
  ].map(sorted);
  for (let order of orders)
    for (let mode = 0; mode < 3; mode++) {
      let state = start;
      for (let u of order) {
        let c = choices(u, state.slots, mode, false)[0];
        if (c) state = put(state, c);
      }
      retain(state);
    }
  let width = units.length > 32 ? 9 : units.length > 14 ? 16 : 36;
  for (let order of [orders[0], orders[7]]) {
    let states = [start],
      rest = units.reduce((s, u) => s + sum44(u.variants[0].parts), 0);
    for (let u of order) {
      rest -= sum44(u.variants[0].parts);
      let pool = new Map();
      function keep(t) {
        if (t.area + rest < best.area - 0.0001) return;
        let sig = t.slots
          .map((f) => [f.x, f.y, f.w, f.h].join(','))
          .sort()
          .join(';');
        let old = pool.get(sig);
        if (!old || t.area > old.area || (t.area === old.area && t.items.length > old.items.length)) pool.set(sig, t);
      }
      for (let state of states) {
        keep(state);
        let opts = choices(u, state.slots, 0, true),
          unique = new Set();
        for (let c of opts) {
          let key = c.w + ',' + c.h;
          if (unique.has(key)) continue;
          unique.add(key);
          keep(put(state, c));
        }
        for (let c of opts.slice(1, units.length > 25 ? 2 : 4)) keep(put(state, c));
      }
      let sorted = [...pool.values()].sort((a, b) => b.area - a.area || a.slots.length - b.slots.length);
      // Reserve some states for combinations of smaller parts that beat a single large one.
      let high = Math.ceil(width * 0.7);
      states = sorted.slice(0, high).concat(
        sorted
          .slice(high)
          .sort((a, b) => a.slots.length - b.slots.length || b.area - a.area)
          .slice(0, width - high)
      );
      if (!states.length) break;
      retain(states[0]);
    }
  }
  // Fill any remaining holes created by skips.
  let slots = best.slots || free;
  for (let u of orders[0]) {
    if (u.variants[0].parts.some((o) => best.items.some((t) => t.i === o.i))) continue;
    let c = choices(u, slots, 0, false)[0];
    if (c) {
      let t = put({ ...best, slots }, c);
      retain(t);
      slots = best.slots || free;
    }
  }
  return { items: best.items };
}
function fitPlan(p, os) {
  let full = addToSheet(p, os);
  if (full.items) return full;
  let best = [];
  for (let t of p.items.length ? [stockOf(p.items[0])] : new Set(os.map(stockOf))) {
    let pool = blocks44(os)
      .filter((g) => g.every((o) => stockOf(o) === t && !p.items.some((b) => b.i === o.i)) && cleanGap(g, p.g))
      .flat();
    if (!pool.length) continue;
    let items = addToSheet(p, pool, null, true).items || [];
    if (sum44(items) > sum44(best) || (sum44(items) === sum44(best) && items.length > best.length)) best = items;
  }
  return { items: best, error: full.error };
}
function planPreview(p, items, labels) {
  let total = p.items.concat(items),
    area = occupied(p, total),
    risk=sheetClearance(p,labels,total),
    notes = geometryNotes(p, labels, total);
  return `<div class="plan44"><svg viewBox="0 0 ${p.w} ${p.h}"><rect width="${p.w}" height="${
    p.h
  }" fill="white" stroke="#688095" stroke-width="1" vector-effect="non-scaling-stroke"/>${total
    .map(
      (o) =>
        `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="${
          items.includes(o) ? '#c8e4ff' : '#e5e9ec'
        }" stroke="${notes.has(o.i) ? '#cf1717' : '#283a49'}" vector-effect="non-scaling-stroke" stroke-width="${
          notes.has(o.i) ? 1.7 : 0.6
        }"><title>${id(labels[o.i], labels)}${reason44(notes, o.i)}${clearanceTip(risk,o.i)}</title></rect>`
    )
    .join('')}${clearanceMarkers(risk,Math.max(p.w,p.h)/65)}</svg>
 <div><p>${risk.summary}${risk.areas.size?' · Для выборок проверена только граница':''}</p><b>Поместится ${items.length} дет. · ${m244(sum44(items))}</b><p>Заполнение ${pct44(p, occupied(p))} → <b>${pct44(
    p,
    area
  )}</b><br>Свободно ${m244(p.w * p.h - area)}</p><span class="legend44"></span> Добавляемые детали<p class="pick44">${
    items.map((o) => id(labels[o.i], labels)).join(', ') || '—'
  }</p></div></div>`;
}
let commit44 = null;
function accept44(force = false) {
  let submit = commit44;
  if (!submit) return;
  commit44 = null;
  closeDlg();
  submit(force);
}
function propose44(p, input, apply, ask = false) {
  let parts = book.parts;
  let { items, error } = fitPlan(p, input);
  if (items.length === input.length) {
    if (!ask) return apply(items);
    draw();
    commit44 = () => apply(items);
    return show(
      'Автоматическое размещение',
      planPreview(p, items, parts) +
        '<div class="hint">В выбранной точке есть препятствие. Можно разместить детали на свободных участках листа.</div>',
      '<button class="primary" id="acceptPartial" onclick="accept44()">Разместить все</button>'
    );
  }
  let left = input.filter((o) => !items.some((b) => b.i === o.i)),
    force = allowViolations ? forcedLayout(p, input, items) : null;
  if (!items.length && !force) {
    draw();
    return toast(
      error +
        (!allowViolations && new Set(input.concat(p.items).map(stockOf)).size === 1
          ? ' Для ручной правки включите «Разрешить нарушения».'
          : '')
    );
  }
  draw();
  commit44 = (forceIt) => apply(forceIt ? force : items);
  show(
    items.length ? 'Частичное заполнение листа' : 'Размещение с нарушениями',
    planPreview(p, items, parts) +
      `<div class="left44"><b>Останется ${left.length} из ${input.length}</b> · ${left
        .map((o) => id(parts[o.i],parts))
        .join(', ')}</div>
 <div class="hint">${
   new Set([...input, ...p.items].map(stockOf)).size > 1 ? 'Для разных материалов или толщин нужны отдельные листы. ' : ''
 }Уложенные детали останутся на месте.${force ? ' При принудительной вставке проверьте красные контуры.' : ''}</div>`,
    (force ? '<button id="force44" class="danger44" onclick="accept44(true)">Все с нарушениями</button>' : '') +
      (items.length
        ? `<button class="primary" id="acceptPartial" onclick="accept44()">Разместить ${items.length} из ${input.length}</button>`
        : '')
  );
}

let wizard44 = null;
function sources44(keys, to, move) {
  const selected = keys.concat(to?.keys ?? []).map(source => ({ source }));
  let used = keys.map((k) => [k, listRefs.filter((r) => r !== to && r.keys.includes(k))]).filter((t) => t[1].length);
  if (!used.length) return '';
  return `<div class="sources44"><label><input id="move44" type="checkbox" ${
    move ? 'checked' : ''
  } onchange="$('repeats44').hidden=!this.checked"> Перенести с исходных листов · ${used.length} дет.</label>
 <div class="hint">Будут сняты только добавленные детали. Снимите отметку, чтобы сохранить исходные размещения.</div>
 <div id="repeats44" ${move ? '' : 'hidden'}>${used
    .filter((t) => t[1].length > 1)
    .map(
      ([k, rs]) =>
        `<label>${id(sourcePart(k), selected)} · снять с <select data-origin="${k}">${rs
          .map((r) => opt(listRefs.indexOf(r), sheetName(r), false))
          .join('')}</select></label>`
    )
    .join('')}</div></div>`;
}
function removalPlan44(keys, to, direct) {
  let plan = new Map();
  if (!(direct ?? $('move44')?.checked)) return plan;
  for (let k of keys) {
    let rs = listRefs.filter((r) => r !== to && r.keys.includes(k));
    if (!rs.length) continue;
    if (direct && rs.length > 1) return null;
    let select = !direct && $('dlg').querySelector('[data-origin="' + k + '"]'),
      src = select ? listRefs[+select.value] : rs[0];
    if (!plan.has(src)) plan.set(src, new Set());
    plan.get(src).add(src.p.items[src.keys.indexOf(k)].i);
  }
  for (let [r, ids] of plan)
    for (let i of ids)
      if (!attached(r.p, i).every((o) => ids.has(o.i))) {
        if (!direct)
          $('jobError44').textContent =
            'Перенос разделит группу на листе ' + r.p.label + '. Выберите всю группу или сохраните прежние размещения.';
        return null;
      }
  return plan;
}
function release44(plan) {
  for (let [r, ids] of plan) r.p.items = r.p.items.filter((o) => !ids.has(o.i));
}
function newSelection44(keys, c) {
  let j = sourceOf(keys[0]),
    single = keys.every((k) => k.startsWith(j + ':' + db.docs[j].v + ':'));
  let group = single ? null : sharedDoc(keys.map(sourcePart), c);
  let target = single ? activeBook(j) : group.vs[1];
  if (group) remapGroups(target, keys);
  let ids = single ? keys.map((k) => +k.split(':')[2]) : keys.map((_, i) => i);
  let r = inBook(j, target, () => pack({ ...c, ids }));
  return { j, group, target, ids, r };
}
function jobWizard(n = -1, mode = 'new', move = false, dropped = false) {
  let to = n < 0 ? null : listRefs[n],
    repack = mode === 'repack';
  let selected = [...listSelection],
    keys = repack ? to.keys : selected.filter((k) => !to?.keys.includes(k));
  if (!keys.length) return toast(repack ? 'Лист пуст.' : 'Все отмеченные детали уже на выбранном листе.');
  if (
    !repack &&
    keys.some((k) => {
      let [j, v, i] = k.split(':').map(Number),
        g = memberGroup(i, db.docs[j].vs[v]);
      return g && g.parts.some((o) => !keys.includes([j, v, o.i].join(':')));
    })
  )
    return toast('Выберите всю группу. Часть группы отсутствует или уже размещена на листе.');
  let c = to ? params(to.p) : cfg(),
    orders = [...new Set(keys.map(orderLabel))];
  wizard44 = { to, mode, keys, c, selected, move };
  let fixed = to && !repack;
  if (fixed && valid(c)) {
    let plan = (wizard44.preview = existingPlan(to, keys));
    if (dropped && !plan.error && !plan.left.length) {
      // Move immediately for a unique source. Repeated placements need a source choice.
      let sources = removalPlan44(plan.accepted, to, move);
      if (sources) {
        wizard44.plan = plan;
        wizard44.config = c;
        return commitJob44(sources);
      }
    }
  }
  let label = repack
    ? 'Переразложить лист'
    : fixed
    ? 'На существующий лист'
    : orders.length > 1
    ? 'Общий раскрой'
    : 'Новый раскрой';
  if (wizard44.preview?.left?.length) label = 'Частичное заполнение листа';
  show(
    label,
    `<div class="job44"><div class="line44"><b>${to ? sheetName(to) : 'Заказы · ' + orders.join(', ')}</b><span>${
      keys.length
    } дет. · ${c.w} × ${c.h} мм</span></div>
 <label>Профиль раскроя <select id="jobProfile" ${fixed ? 'disabled' : ''} onchange="previewJob44()">${db.presets
      .map((t, i) => opt(i, esc(t.name), i === c.profile))
      .join('')}</select></label>
 <div id="jobDetails44"></div><div id="preview44"></div>
 ${
   fixed && keys.length < selected.length
     ? '<div class="hint">Уже есть на листе · ' + (selected.length - keys.length) + '. Повторно не добавляются.</div>'
     : ''
 }
 ${
   repack
     ? '<div class="hint">Будут заменены только позиции деталей этого листа. Если потребуется, дополнительные листы появятся сразу после него.</div>'
     : fixed
     ? '<div id="acceptedSources"></div>'
     : sources44(keys, to, move)
 }
 <div class="flag" id="jobError44"></div></div>`,
    '<button class="primary" id="submitJob44" onclick="commitJob44()">Разложить</button>'
  );
  previewJob44();
}
function sameWorkingPart(x, y) {
  return !!x && x.row === y.row && same(x, y) && (x.note || '') === (y.note || '');
}
function jobInput44(to, keys) {
  let labels = to.b.parts.slice(),
    os = [],
    index = new Map(),
    tmp = {};
  remapGroups(tmp, keys);
  let raw = keys.map((k) => sourcePart(k));
  for (let [j, k] of keys.entries()) {
    let idx = to.b.parts.findIndex((_, i) => instance(to.j, i) === k);
    if (!sameWorkingPart(to.b.parts[idx], raw[j])) idx = labels.push(raw[j]) - 1;
    let part = labels[idx],
      gr = memberGroup(j, tmp),
      unit = gr?.parts.find((o) => o.i === j);
    let obj = unit ? { ...unit, gid: -(gr.id + 1) } : { x: 0, y: 0, w: part.w, h: part.h, r: false };
    os.push({ ...obj, i: idx, s: 0, ...material(part) });
    index.set(idx, k);
  }
  return { labels, index, os };
}
// Mirror append44's source mapping for the preview only. An ordinary target
// has no source fields yet and only the accepted slots will form the shared sheet.
function previewParts(to, plan) {
  if (!workbench || !needsShared(to, plan)) return plan.labels;
  const labels = [];
  to.p.items.concat(plan.items).forEach(({ i }, z) => {
    const source = z < to.p.items.length ? to.keys[z] : plan.index.get(i);
    labels[i] = { ...plan.labels[i], source, origin: orderLabel(source) };
  });
  return labels;
}
function previewJob44() {
  let w = wizard44,
    { keys, to, mode, c } = w,
    n = +$('jobProfile').value;
  let config = n === c.profile ? c : applyProfileToSize(c, n);
  let btn = $('submitJob44'),
    el = $('preview44'),
    err = $('jobError44');
  btn.disabled = true;
  err.textContent = '';
  el.innerHTML = '';
  w.plan = null;
  w.config = config;
  $('jobDetails44').textContent =
    'Зазор ' +
    mm44(config.g) +
    ' мм · ' +
    (config.turn ? 'поворот 90°' : 'без поворота') +
    (mode === 'existing' ? ' · параметры текущего листа' : '') +
    stockWarning(config, keys.map(sourcePart));
  if (!valid(config)) {
    err.textContent = 'Проверьте размеры и поля листа.';
    return;
  }
  if (mode === 'existing') {
    let data = w.preview || existingPlan(to, keys);
    if (data.error) {
      err.textContent = data.error;
      return;
    }
    let { items, accepted, left } = data;
    const candidates = keys.concat(to.keys).map(source => ({ source }));
    w.plan = data;
    $('acceptedSources').innerHTML = sources44(accepted, to, w.move);
    el.innerHTML =
      planPreview(to.p, items, previewParts(to, data)) +
      (left.length
        ? `<div class="left44"><b>Останется ${left.length} из ${keys.length}</b> · ${left
            .map((k) => id(sourcePart(k), candidates) + ' (' + sourcePart(k).surface.t + ' мм)')
            .join(', ')}</div>`
        : '');
    btn.textContent = 'Разместить ' + items.length + ' из ' + keys.length;
    btn.disabled = false;
    return;
  }
  let repack = mode === 'repack';
  let data = repack ? { j: to.j, target: to.b, ids: to.p.items.map((o) => o.i) } : newSelection44(keys, config);
  let { target, ids, j } = data;
  let r = data.r || inBook(j, target, () => pack({ ...config, ids }));
  if (repack) {
    let fallback = r.sheetTotal > 1 || r.oversize.length ? addToSheet({ ...config, items: [] }, to.p.items) : {};
    if (fallback.items) r = { ...r, items: fallback.items, sheetTotal: 1, oversize: [] };
  }
  if (r.oversize.length) {
    err.textContent =
      'Не помещаются или нарушен зазор в группе · ' +
      r.oversize.map((i) => textId(target.parts[i], target.parts)).join(', ') +
      '. Проверьте профиль и размер листа.';
    return;
  }
  let accepted = keys.slice();
  w.plan = { ...data, r, accepted, left: [] };
  el.innerHTML = `<div class="line44"><b>Листов · ${r.sheetTotal}</b><span>Детали · ${m244(
    sum44(r.items)
  )}</span></div><div class="roll44">${Array.from({ length: r.sheetTotal }, (_, s) => {
    let os = r.items.filter((o) => o.s === s);
    const risk=sheetClearance(config,target.parts,os);
    return `<div><svg viewBox="0 0 ${config.w} ${config.h}">${os
      .map(
        (o) =>
          `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${
            o.h
          }" fill="#d9e8f7" stroke="#253749" stroke-width=".75" vector-effect="non-scaling-stroke"><title>${id(
            target.parts[o.i], target.parts
          )}${clearanceTip(risk,o.i)}</title></rect>`
      )
      .join('')}${clearanceMarkers(risk,Math.max(config.w,config.h)/50)}</svg><span>${risk.summary}${risk.areas.size?' · Выборки только по границе':''}</span><b>${s + 1} · ${target.parts[os[0].i].base}</b><span>${os.length} шт. · ${pct44(
      config,
      sum44(os)
    )}</span></div>`;
  }).join('')}</div>`;
  btn.textContent = (repack ? 'Переразложить' : 'Создать раскрой') + ' · ' + r.sheetTotal + ' л.';
  btn.disabled = false;
}
function needsShared(to, plan) {
  return plan.items.some(
    (o) =>
      o.i >= to.b.parts.length || (o.gid && to.j !== sourceOf(plan.index.get(o.i))) || (memberGroup(o.i, to.b) && !o.gid)
  );
}
function append44(to, plan) {
  let { items, index } = plan,
    p = to.p;
  if (!needsShared(to, plan)) {
    for (let o of items) if (o.gid) o.gid = memberGroup(o.i, to.b).id;
    p.items.push(...items);
    return;
  }
  // Re-index a mixed sheet without changing the source order or any other sheet.
  let mapped = p.items.concat(items).map((o) => ({ ...o })),
    parts = mapped.map((o, z) => {
      let k = z < p.items.length ? to.keys[z] : index.get(o.i);
      return transferredPart(k, plan.labels[o.i]);
    });
  let d = sharedDoc(parts, p),
    b = d.vs[1],
    ids = new Map();
  b.groups = [];
  b.groupSerial = 0;
  mapped.forEach((o, i) => {
    o.i = i;
    if (!o.gid) return;
    if (!ids.has(o.gid)) ids.set(o.gid, ++b.groupSerial);
    o.gid = ids.get(o.gid);
  });
  for (let gid of ids.values()) b.groups.push({ id: gid, parts: relative(mapped.filter((o) => o.gid === gid)) });
  to.b.pages.splice(to.n, 1);
  p.items = mapped;
  p.uid = ++b.serial;
  delete p.layout;
  b.pages.push(p);
  registerGroup(d);
}
function commitJob44(directSources) {
  let { to, mode, plan, config: c } = wizard44;
  if (!plan) return;
  if (mode === 'existing' && needsShared(to, plan) && !capacity(to.p.items.length + plan.items.length)) return;
  if (plan.group && !capacity(plan.target.parts.length)) return;
  let removals = directSources ?? (mode === 'repack' ? new Map() : removalPlan44(plan.accepted, to));
  if (!removals) return;
  const moved = [...removals.values()].reduce((n, ids) => n + ids.size, 0);
  const added = mode === 'existing' ? 0 : plan.r.sheetTotal - (mode === 'repack' ? 1 : 0);
  if (!room(added, mode === 'repack' ? 0 : plan.accepted.length - moved)) return;
  record();
  release44(removals);
  if ($('dlg').open) closeDlg();
  if (mode === 'existing') {
    append44(to, plan);
    focusSheet = to.p;
    if (plan.left.length) listSelection = new Set(plan.left);
  } else {
    let { j, group, target, r } = plan,
      repack = mode === 'repack';
    if (group) j = registerGroup(group);
    target.pages ??= [];
    target.serial ??= 0;
    target.cfg = params(c);
    db.last = c.profile;
    book.cfg = deskOptions = params(c);
    pending = null;
    let added = [];
    inBook(j, target, () => {
      for (let n = 0; n < r.sheetTotal; n++) {
        let items = r.items.filter((o) => o.s === n);
        if (repack && !n) {
          Object.assign(to.p, params(c), { items: items.map((o) => ({ ...o, s: 0 })) });
          added.push(to.p);
        } else added.push(fresh('sheet', c, items));
      }
    });
    if (repack) target.pages.splice(to.n + 1, 0, ...added.slice(1));
    else target.pages.push(...added);
    focusSheet = added[0];
  }
  previousCAD = null;
  jobPick = null;
  tab = book.pages.indexOf(focusSheet);
  sync();
  pick = pg?.items[0]?.i ?? 0;
  rememberPanel();
  render();
  focusCard(focusSheet);
  toast(
    (mode === 'repack' ? 'Переразложено' : 'Размещено') +
      ' · ' +
      plan.accepted.length +
      ' дет.' +
      (plan.left.length ? ' · осталось ' + plan.left.length : '')
  );
}
function moveJobRow(i, n) {
  if (!listSelection.size) checkJob([i], true);
  jobWizard(n, n < 0 ? 'new' : 'existing', true);
}
$('jobDesk').oncontextmenu = (e) => {
  let row = e.target.closest('[data-job]'),
    card = e.target.closest('.miniCard');
  if (!row && !card) return;
  e.preventDefault();
  let h = '';
  if (row) {
    let i = +row.dataset.job;
    const targets = listSelection.size ? listSelection : new Set(expandIds([i], k => memberGroup(k)).map(localKey));
    h = drawingButtons('part',i) +
      '<b>Перенести · ' +
      targets.size +
      ' дет.</b>' +
      textBtn('plus', 'На новый лист…', 'moveJobRow(' + i + ',-1)') +
      '<hr>';
    listRefs.forEach((r, n) => {
      let count = r.keys.filter((k) => targets.has(k)).length,
        free = r.p.w * r.p.h - occupied(r.p);
      h += textBtn(
        'right',
        sheetName(r) + (r.p.items.length ? ' · ' + r.p.items[0].t + ' мм' : ' · Пустой') + ' · свободно ' + m244(free),
        'moveJobRow(' + i + ',' + n + ')',
        count === targets.size
      );
    });
  } else {
    let n = +card.dataset.target,
      r = listRefs[n];
    h = '<b>' + sheetName(r) + '</b>' + drawingButtons('card',n,r.p.items.length) + textBtn('nest', 'Переразложить…', 'jobWizard(' + n + ",'repack')", !r.keys.length);
    if (listSelection.size)
      h += textBtn(
        'plus',
        'Добавить выбранные…',
        'jobWizard(' + n + ",'existing',false)",
        [...listSelection].every((k) => r.keys.includes(k))
      );
    h += textBtn('full', 'Открыть в CAD', 'openRef(' + n + ')');
  }
  pop(e.clientX, e.clientY, h);
};

function jobFromList() {
  jobWizard();
}

function newBlank() {
  if (!room(1)) return;
  let c = cfg();
  if (!valid(c)) return toast('Проверьте размер листа');
  record();
  book.cfg = deskOptions = params(c);
  let p = fresh('sheet', c);
  book.pages.push(p);
  focusSheet = p;
  go(book.pages.length - 1);
  focusCard(p);
}
function openRef(n, i) {
  let r = listRefs[n];
  if (r) openSheet(r.j, r.n, i);
}
function openFocused() {
  if (workbench && jobPick) return toggleView(false);
  let r = listRefs.find((t) => t.p === focusSheet);
  if (r) openSheet(r.j, r.n, chosenJobPart(r.j));
  else toggleView(false);
}
// Search the whole variant, including unplaced parts. Shared sheets use source keys.
function chosenJobPart(j) {
  if (!workbench || !jobPick) return undefined;
  const i = activeBook(j).parts.findIndex((_, index) => instance(j, index) === jobPick);
  return i < 0 ? undefined : i;
}

function requestView(view) {
  if (!workbench || !viewEnabled || !['cad', 'jobs', 'toggle'].includes(view)) return;
  toggleView(view === 'toggle' ? !listMode : view === 'jobs');
}

function canLeaveView() {
  if (input.readOnly) return false;
  if ($('dlg').open || large || drag || dragCard || document.body.classList.contains('carrying')) {
    toast('Завершите текущую операцию перед сменой режима.');
    return false;
  }
  if (pending) {
    toast('Примените параметры листа кнопкой ✓ или клавишей Enter.');
    return false;
  }
  if (!listMode && ['mx', 'my'].some((id) => $(id) && $(id).value !== $(id).defaultValue)) {
    toast('Примените координаты X и Y или верните прежние значения.');
    return false;
  }
  const field = document.activeElement;
  if (document.hasFocus() && field?.matches('input[type=number], #zoomVal') &&
      (field.validity?.badInput || field.value !== field.defaultValue)) {
    toast('Завершите ввод значения клавишей Enter или Tab.');
    return false;
  }
  return true;
}

function toggleView(next, target) {
  if (listMode === next || (workbench && !canLeaveView())) return;
  clearTransfer();
  drag = dragCard = null;
  const wasSolo = solo;
  solo = false;
  hideMenu();
  if (next) {
    jobPick = null;
    previousCAD = workbench
      ? { j: db.o, book, pg, tab, pick, activePick, clickedPick, dock, view, pan, marked: new Set(marked),
          checked: new Set(listSelection), explicit: marked === explicitMarks, solo: wasSolo }
      : { j: db.o, tab, pick };
    if (!workbench) changeSelection([...marked], true);
    focusSheet = real(pg) ? pg : null;
    listMode = true;
    if (db.o >= orderCount) {
      selectContext(sourceOf(book.parts[pick].source));
      pick = 0;
      tab = -1;
      sync();
    }
    pending = null;
    a = book.parts;
    deskOptions = null;
    deskOptions = params(cfg());
    document.body.classList.add('listing');
    if (!workbench) rememberPanel();
    render();
  } else {
    listMode = false;
    document.body.classList.remove('listing');
    if (target) {
      if (target.j !== db.o) selectContext(target.j);
      // A link opens one part. Jobs checks must never expand a subsequent Delete.
      return go(target.n, target.i);
    }
    let r = listRefs.find((t) => t.p === focusSheet);
    const prev = previousCAD;
    // The focused sheet can belong to a different order or a shared book.
    // Never leave Delete armed on an unrelated part after an explicit choice.
    const destination = r?.j ?? prev?.j ?? db.o;
    const page = r?.p ?? prev?.pg;
    // An assigned part is absent from the free area. Follow an explicit Jobs
    // choice to its sheet, preferring the current sheet for a repeated part.
    if (workbench && jobPick && sheetPage(page) &&
        !page.items.some(item => instance(destination, item.i) === jobPick)) {
      const placed = listRefs.find(ref => ref.keys.includes(jobPick));
      if (placed) {
        selectContext(placed.j);
        return go(placed.n, placed.p.items[placed.keys.indexOf(jobPick)].i);
      }
    }
    if (workbench && jobPick && db.docs[destination] &&
        chosenJobPart(destination) == null) {
      const source = sourceOf(jobPick);
      const chosen = chosenJobPart(source);
      if (chosen != null) {
        selectContext(source);
        return go(-1, chosen);
      }
    }
    // A round trip is not a page change. go() would reset search, inspector and active part.
    if (workbench && prev?.book && db.docs[prev.j] && activeBook(prev.j) === prev.book &&
        (prev.book.pages[prev.tab] || null) === prev.pg && (r?.p ?? null) === (real(prev.pg) ? prev.pg : null)) {
      selectContext(prev.j);
      ({ tab, pick, activePick, clickedPick, dock, view, pan, solo } = prev);
      sync();
      const same = prev.checked.size === listSelection.size && [...listSelection].every((k) => prev.checked.has(k));
      const chosen = chosenJobPart(db.o);
      // Restore only the original CAD manipulation selection on an unchanged round trip.
      // A different Jobs focus or checklist keeps its own checks, not a bulk Delete target.
      marked = same && chosen == null ? prev.marked : new Set();
      if (prev.explicit && marked === prev.marked) explicitMarks = marked;
      if (chosen != null) {
        pick = chosen;
        activePick = true;
        clickedPick = false;
        solo = false;
      }
      if (prev.updated && prev.j >= orderCount) persist();
      render();
      reveal();
      return;
    }
    if (r) {
      selectContext(r.j);
      tab = r.n;
      pick = r.p.items.find((o) => listSelection.has(localKey(o.i)))?.i ?? r.p.items[0]?.i ?? 0;
    } else if (previousCAD && db.o === previousCAD.j && previousCAD.tab < book.pages.length) {
      tab = previousCAD.tab;
      pick = previousCAD.pick;
    } else {
      tab = -1;
      pick = 0;
    }
    go(tab, chosenJobPart(db.o) ?? pick);
    if (!workbench) marked = new Set(all().filter((i) => listSelection.has(localKey(i))));
    render();
    reveal();
  }
}
function goCad(n = tab, i = pick) {
  openSheet(db.o, n, i);
}
function jobOrder(n) {
  jobPick = null;
  focusSheet = null;
  previousCAD = null;
  setOrder(n);
  persist();
}
function jobSelect(i, enable = !listSelection.has(localKey(i))) {
  if (workbench) jobPick = localKey(i);
  pick = i;
  checkJob([i], enable);
}
function changeSelection(ids, enable) {
  const next = new Set(listSelection);
  for (const i of ids) enable ? next.add(localKey(i)) : next.delete(localKey(i));
  if (next.size > 1000) return toast('Можно отметить до 1 000 деталей. Снимите часть отметок и повторите выбор.');
  listSelection = next;
}
function checkJob(ids, enable) {
  changeSelection(
    expandIds(ids, (i) => memberGroup(i)),
    enable
  );
  rememberPanel();
  listData();
}
// Only the direct order tab accepts ERP positions. Check the whole operation before changing views.
function applyOrderSelection({ mode, ids, variant, adding }) {
  if (!input.orderEntry || input.readOnly || orderCount !== 1) return;
  if (db.o !== 0 || variant !== doc.v || pending || drag || dragCard || large ||
      $('dlg').open || document.body.classList.contains('carrying'))
    return toast('Вернитесь к деталям заказа и завершите текущую операцию. Повторите выбор из заказа.');
  if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || new Set(ids).size !== ids.length ||
      ids.some(i => !Number.isInteger(i) || i < 0 || i >= book.parts.length)) return;
  if (input.workbench && !canLeaveView()) return;
  const first = ids[0];
  if (mode === 'focus' && ids.length === 1) {
    millFilters.cad = '';
    if (listMode) {
      focusSheet = previousCAD = null;
      toggleView(false);
    }
    const savedMarked = new Set(marked);
    const wasExplicit = input.workbench && marked === explicitMarks;
    go(-1, first);
    selectPart(first);
    // Focusing a grouped part must not add its group to the next F6 selection.
    marked = savedMarked;
    if (wasExplicit) explicitMarks = marked;
    orderFocus = first;
    render();
    reveal();
    return;
  }
  if (mode !== 'jobs') return;
  const current = new Set(listSelection);
  if (!input.workbench && !listMode) for (const i of marked) current.add(localKey(i));
  const next = new Set([...current, ...ids.map(localKey)]);
  if (current.size && next.size > current.size && !adding)
    return toast('Отметки изменились. Повторите выбор из заказа.');
  if (next.size > 1000) return toast('Можно отметить до 1 000 деталей. Снимите часть отметок и повторите выбор.');
  if (expandIds(ids, i => memberGroup(i)).some(i => !next.has(localKey(i))))
    return toast('Выбрана часть группы CAD. Выберите всю группу или разгруппируйте её.');
  orderFocus = null;
  managerFilter = 'all';
  managerQuery = millFilters.jobs = '';
  toggleView(true);
  checkJob(ids, true);
  render();
  $('jobsBody').querySelector('[data-job="' + first + '"]')?.scrollIntoView({ block: 'nearest' });
}
function resetChoice() {
  listSelection.clear();
  rememberPanel();
  listData();
}
function chooseOnMini(r, i) {
  const k = instance(r.j, i);
  if (workbench) jobPick = k;
  const [j, version, local] = k.split(':').map(Number);
  focusSheet = r.p;
  const switched = db.docs[j].v !== version;
  if (switched) {
    db.docs[j].v = version;
    previousCAD = null;
    if (j === db.o) {
      selectContext(j);
      tab = -1;
      sync();
      marked.clear();
      render();
    }
    toast('Открыт вариант «' + activeBook(j).title + '»');
  }
  if (j !== db.o) setOrder(j);
  pick = local;
  checkJob([local], !listSelection.has(k));
  $('jobsBody')
    .querySelector('[data-job="' + local + '"]')
    ?.scrollIntoView({ block: 'nearest' });
}

function switcher() {
  return `<div class="vswitch"><button class="${
    listMode ? '' : 'chosen'
  }" onclick="toggleView(false)" title="Чертёж · F6">${ic('cursor')}CAD</button><button class="${
    listMode ? 'chosen' : ''
  }" onclick="toggleView(true)" title="Заказы и листы · F6">${ic('list')}Задания</button></div>`;
}
function diagram(p) {
  if (drawing(p)?.kind !== 'assigned' || !geometryByRow[p.row]) return '';
  let w = p.w,
    h = p.h,
    f = Math.min(41 / w, 27 / h),
    x = (46 - w * f) / 2,
    y = (30 - h * f) / 2;
  return `<svg class="thumbjob" viewBox="0 0 46 30" aria-label="${name(
    p
  )}" fill="none"><g transform="translate(${x} ${y}) scale(${f})"><rect width="${w}" height="${h}" stroke="#000"/><g stroke="#0f5495">${scheme(
    p,
    w,
    h,
    true
  )}</g></g></svg>`;
}
function tinySheet(ref, n) {
  let { p, b, j, keys } = ref,
    selected = keys.filter((k) => listSelection.has(k)).length,
    sum = occupied(p),
    risk=sheetClearance(p,b.parts),
    notes = geometryNotes(p, b.parts);
  let orders = [...new Set(keys.map(orderLabel))].sort().join(' · ');
  return `<section class="miniCard ${p === focusSheet ? 'activeSheet' : ''}" data-faults="${notes.size}" data-target="${n}">
 <div class="miniHead"><button onclick="openRef(${n})" title="Открыть в CAD">${ic('nest')}<b class="ell">${sheetName(
    ref
  )}</b></button>${input.canExport ? btn('download','Скачать чертёж листа','drawingMenu(this,' + n + ')',false,!p.items.length) : ''}${btn('full', 'Открыть в CAD', 'openRef(' + n + ')')}</div>
 ${
   j >= orderCount
     ? ' <div class="miniSources ell">' + (orders.includes(' · ') ? 'Заказы' : 'Заказ') + ' · ' + (orders || '—') + '</div>'
     : ''
 }
 <div class="miniWrap"><svg class="mini" viewBox="0 0 ${p.w} ${p.h}" data-mini="${n}" aria-label="${sheetName(
    ref
  )}"><rect width="${p.w}" height="${p.h}" fill="white"/>
 ${p.items
   .map((o, z) => {
     let part = b.parts[o.i],
       sel = listSelection.has(keys[z]),
       r = Math.min(o.w / 4, o.h / 3, 120),
       origin = part.origin,
       number = posLabel(part, b.parts);
     if (number.includes(' · ')) r = Math.min(r, o.w / (number.length * 0.62));
     return `<g data-error="${notes.has(o.i)}" data-piece="${o.i}" transform="translate(${o.x} ${
       o.y
     })"><title>№ ${orderLabel(keys[z])} · ${number} · ${size(part)} · ${name(part)} · ${partMaterial(
       part,
       o.t
     )}${reason44(notes, o.i)}${clearanceTip(risk,o.i)}</title>
 <rect width="${o.w}" height="${o.h}" fill="${
       sel ? '#c3dfff' : '#fff'
     }" stroke="#000" vector-effect="non-scaling-stroke" stroke-width=".65"/>
 ${
   origin
     ? `<text x="${o.w / 2}" y="${
         o.h / 2 - r * 0.2
       }" text-anchor="middle" fill="#354655" font-size="${r}" font-weight="600">${origin}</text>`
     : ''
 }
 <text x="${o.w / 2}" y="${o.h / 2 + r * (origin ? 0.99 : 0.32)}" text-anchor="middle" fill="${
       sel ? '#03487f' : '#30414e'
     }" font-size="${r}" font-weight="${sel ? 700 : 400}">${number}</text></g>`;
   })
   .join('')}${clearanceMarkers(risk,Math.max(p.w,p.h)/60)}</svg></div>
 ${p.items.length?`<button class="cutReview" onclick="openRef(${n});showDock(1)">${risk.summary}</button>`:''}
 <div class="miniInfo"><b>${
   notes.size ? '<span class="warn44" title="Есть нарушения">! ' + notes.size + ' · </span>' : ''
 }${amount(p.items)} ${selected ? ' · выбрано ' + selected : ''}</b><span>${((sum * 100) / (p.w * p.h)).toFixed(
    1
  )}%</span></div>
 <div class="miniInfo"><span>${p.w}×${p.h}${p.items.length ? '×' + p.items[0].t : ''} мм</span><span class="ell">${esc(
    db.presets[p.profile].name
  )}</span></div></section>`;
}
function jobRows(byKey = placementIndex()) {
  return all().filter((i) => {
    let o = byKey.get(localKey(i)) || [],
      p = a[i];
    return (
      (managerFilter === 'all' ||
        (managerFilter === 'free' && !o.length) ||
        (managerFilter === 'busy' && o.length) ||
        (managerFilter === 'repeat' && o.length > 1) ||
        (managerFilter === 'chosen' && listSelection.has(localKey(i)))) &&
      millMatch(millFilters.jobs, name(p)) &&
      [id(p), size(p), name(p)].join(' ').toLowerCase().includes(managerQuery)
    );
  });
}
function listOrders() {
  $('ordersBox').innerHTML = sets
    .slice(0, orderCount)
    .map((x, j) => ({ x, j }))
    .filter(({ x }) => [x.name, x.num].join(' ').toLowerCase().includes(orderQuery))
    .map(({ x, j }) => {
      let b = activeBook(j),
        keys = b.parts.map((_, i) => instance(j, i)),
        used = keys.filter((k) => listRefs.some((t) => t.keys.includes(k))).length,
        sel = keys.filter((k) => listSelection.has(k)).length;
      return `<button data-order="${j}" class="orderItem ${j === db.o ? 'chosen' : ''}" onclick="jobOrder(${j})"><b>№ ${
        x.num
      }</b>${sel ? '<strong class="orderCheck">Выбрано ' + sel + '</strong>' : ''}<span>${x.name}</span><small>${
        b.parts.length
      } шт. · свободно ${b.parts.length - used}</small></button>`;
    })
    .join('');
}
function listData() {
  listRefs = sheetIndex();
  const byKey = placementIndex(listRefs);
  let ids = jobRows(byKey),
    nr = listSelection.size;
  $('jobsBody').innerHTML =
    ids
      .map((i) => {
        let p = a[i],
          k = localKey(i),
          links = byKey.get(k) || [],
          checked = listSelection.has(k);
        return `<tr title="${partInfo(p)}${
          checked ? ' · Перетащите отмеченные детали на лист. Ctrl — копировать.' : ''
        }${bazisTip(p)}"  data-job="${i}" class="${checked ? 'checked' : ''}" onclick="jobSelect(${i})">
 <td><input type="checkbox" aria-label="Выбрать ${id(
   p
 )}" onclick="event.stopPropagation()" onchange="${workbench ? 'jobSelect(' + i + ',this.checked)' : 'checkJob([' + i + '],this.checked)'}" ${checked ? 'checked' : ''}></td><td>${id(
          p
        )}</td>
 <td>${diagram(p)}</td><td>${bazisBadge(p)}<button class="jobLink" title="${partInfo(
          p
        )} · Показать в CAD" onclick="event.stopPropagation();${
          links.length
            ? 'openRef(' + listRefs.indexOf(links[0]) + ',' + links[0].p.items[links[0].keys.indexOf(k)].i + ')'
            : 'goCad(-1,' + i + ')'
        }">${name(p)}</button></td>
 <td>${p.w} × ${p.h}</td><td>${finish(p).t}</td>
 <td class="assignments">${
   workbench && links.length > 1 ? repeatButton(i, links.length) : ''
 }${
   links.length
     ? links
         .map(
           (r) =>
             `<button onclick="event.stopPropagation();openRef(${listRefs.indexOf(r)},${r.p.items[r.keys.indexOf(k)].i})">${
               workbench ? placementName(r) : r.j === db.o ? title(r.p) : sheetName(r)
             }</button>`
         )
         .join('')
     : '<span class="freeText">Свободна</span>'
 }</td></tr>`;
      })
      .join('') || '<tr><td colspan="7">Нет подходящих деталей</td></tr>';
  let n = ids.filter((i) => listSelection.has(localKey(i))).length;
  $('allChecks').checked = n && n === ids.length;
  $('allChecks').indeterminate = n > 0 && n < ids.length;
  let count = new Set([...listSelection].map(sourceOf)).size;
  $('formJob').textContent = (count > 1 ? 'Общий раскрой' : 'Новый раскрой') + ' · ' + nr;
  $('formJob').disabled = !nr;
  $('selectedArea').textContent =
    'Заказов ' +
    count +
    '  ·  Деталей ' +
    nr +
    '  ·  ' +
    (
      [...listSelection].reduce((z, k) => {
        let p = sourcePart(k);
        return z + p.w * p.h;
      }, 0) / 1e6
    ).toFixed(2) +
    ' м²';
  $('clearPicks').disabled = !nr;
  let matches = listRefs.filter((r) =>
    nr ? r.keys.some((k) => listSelection.has(k)) : r.j === db.o || r.keys.some((k) => sourceOf(k) === db.o)
  );
  $('sheetCount').textContent = showAllSheets
    ? 'Все листы · ' + listRefs.length
    : (nr ? 'С выбранными · ' : 'Листы заказа · ') + matches.length + ' / ' + listRefs.length;
  if (!showAllSheets && focusSheet && !matches.some((r) => r.p === focusSheet) && listRefs.some((r) => r.p === focusSheet))
    $('sheetCount').textContent += ' · + текущий';
  $('showAll').checked = showAllSheets;
  $('sheetsGrid').innerHTML =
    listRefs
      .map(
        (r, n) =>
          `<div class="cardBox ${
            matches.includes(r) || showAllSheets || r.p === focusSheet ? '' : 'filteredCard'
          }">${tinySheet(r, n)}</div>`
      )
      .join('') + `<button data-newdrop class="blankSheet" onclick="newBlank()">${ic('plus')}Пустой лист</button>`;
  $('emptyJobs').hidden = showAllSheets
    ? listRefs.length > 0
    : matches.length > 0 || listRefs.some((r) => r.p === focusSheet);
  $('emptyJobs').textContent = nr ? 'У выбранных деталей пока нет листов.' : 'Пока нет раскроев.';
  if (nr && listRefs.length)
    $('emptyJobs').textContent = 'Начните перетаскивать отмеченную строку, чтобы увидеть все листы.';
  listOrders();
}

function listRender() {
  let top = $('jobscroll')?.scrollTop || 0,
    st = $('sheetsGrid')?.scrollTop || 0;
  const heading = workbench
    ? `<span class="orderTitle" title="Заказ № ${s.num}">Заказ № ${s.num}</span><span class="variantTitle" title="${esc(book.title)}">· ${esc(book.title)}</span>`
    : `Заказ № ${s.num}<span>· ${esc(book.title)}</span>`;
  const brand = workbench ? '' : `<b class="brand">${ic('layers')} Zhihaz <em>CAD</em></b>${sep}${switcher()}${sep}`;
  $('bar').innerHTML = `${brand}${btn(
    'undo',
    'Отменить',
    'undo()',
    false,
    !undoStack.length
  )}${btn('redo', 'Повторить', 'undo(true)', false, !future.length)}${sep}<b>Задания на раскрой</b>${sep}${heading}<span class="grow"></span>${workbench
    ? `<button id="jobOptions" aria-controls="tools" aria-expanded="${jobOptionsOpen || !!pending}" onclick="toggleJobOptions()">${ic('gear')}Параметры листа</button>`
    : ''}${textBtn('cursor', 'Показать в CAD', 'openFocused()')}`;
  $('more').hidden = true;
  $('tools').innerHTML = optionsBar(cfg()) + sep + '<span class="muted">Настройки сохраняются в проекте</span>';
  $(
    'jobDesk'
  ).innerHTML = `<div class="orderPane"><div class="cap">Заказы · ${orderCount}</div><div class="find"><input type="search" placeholder="Номер, название" aria-label="Найти заказ" value="${esc(
    orderQuery
  )}" oninput="orderQuery=this.value.toLowerCase();listOrders()"></div><div id="ordersBox"></div></div>
 <div class="partsPane"><div class="cap">Детали · ${a.length}${workbench ? ' шт.' : ''} <span class="grow"></span><span>Свободно ${
    free().length
  } · в раскрое ${a.length - free().length}</span></div>
 <div class="find"><input type="search" placeholder="Номер, размер, фрезеровка" aria-label="Найти позицию" value="${esc(
   managerQuery
 )}" oninput="managerQuery=this.value.toLowerCase();listData()">
 <select aria-label="Фильтр деталей" onchange="managerFilter=this.value;listData()">${Object.entries({
   all: 'Все детали',
   free: 'Свободные',
   busy: 'В раскрое',
   repeat: 'Повторные',
   chosen: 'Выбранные',
 })
   .map(([v, n]) => opt(v, n, managerFilter === v))
   .join('')}</select>
 <button onclick="checkJob(free(),true)">+ Свободные</button><button onclick="checkJob(all(),false)" title="Снять отметки в текущем заказе">Снять в заказе</button></div>
 <select id="jobsMill" class="millFilter" aria-label="Фрезеровка в задании" onchange="millChange('jobs',this)">${millOptions(
   'jobs'
 )}</select>
 <div id="jobscroll"><table class="jobtable"><thead><tr><th><input type="checkbox" id="allChecks" aria-label="Выбрать видимые" onchange="checkJob(jobRows(),this.checked)"></th><th>Поз.</th><th>Эскиз</th><th>Фрезеровка</th><th>Ш × В, мм</th><th>Т, мм</th><th>Размещения</th></tr></thead><tbody id="jobsBody"></tbody></table></div>
 <div class="jobBottom"><b id="selectedArea"></b><span class="grow"></span><button id="clearPicks" onclick="resetChoice()">Снять все</button><button class="blue" id="formJob" onclick="jobFromList()"></button></div></div>
 <div class="sheetPane"><div class="cap"><b id="sheetCount"></b><span class="grow"></span><label><input id="showAll" type="checkbox" onchange="showAllSheets=this.checked;rememberPanel();listData()">Все</label>${btn(
   'plus',
   'Пустой лист',
   'newBlank()'
 )}</div>
 <div id="emptyJobs"></div><div id="sheetsGrid"></div>
 <div class="guide">Перетащите отмеченные строки на лист. Ctrl — копия. ПКМ по листу — переразложить.</div></div>`;
  listData();
  $('jobscroll').scrollTop = top;
  $('sheetsGrid').scrollTop = st;
  statusLine();
}
function attached(p, i) {
  let o = p.items.find((t) => t.i === i);
  return o?.gid ? p.items.filter((t) => t.gid === o.gid) : o ? [o] : [];
}
function moveInList(src, dst, i, duplicate, desired) {
  let from = listRefs[src],
    to = listRefs[dst],
    add = dst === -2;
  if (!from || (!to && !add) || src === dst) return;
  let moving = attached(from.p, i);
  if (!moving.length) return;
  if (add) {
    let c = cfg();
    if (!valid(c)) return toast('Проверьте размер листа');
    to = { j: from.j, b: from.b, p: { ...c, kind: 'sheet', items: [] }, keys: [] };
  }
  let keys = moving.map((o) => instance(from.j, o.i));
  if (keys.some((k) => to.keys.includes(k))) return toast('На листе уже есть деталь из выделения');
  let positions = keys.map((k) => to.b.parts.findIndex((_, idx) => instance(to.j, idx) === k));
  // Shared documents keep independent visual edits. Do not silently adopt
  // a different local thickness, drawing or note on the receiving sheet.
  let expand =
    positions.some((n, z) => !sameWorkingPart(to.b.parts[n], from.b.parts[moving[z].i])) ||
    (from.b !== to.b && (moving.length > 1 || positions.some((n) => memberGroup(n, to.b))));
  let test = moving.map((o, z) => ({ ...o, i: expand ? -z - 1 : positions[z], s: 0, gid: expand && o.gid ? -1 : o.gid }));
  let { items: fitted, error } = addToSheet(to.p, test, desired);
  if (!fitted) return toast(error);
  if (expand && !capacity(to.p.items.length + moving.length)) return;
  if (!room(add ? 1 : 0, duplicate ? moving.length : 0)) return;

  record();
  if (add) {
    to.p = inBook(to.j, to.b, () => fresh('sheet', to.p));
    to.b.pages.push(to.p);
  }
  if (expand) {
    let parts = [
      ...to.p.items.map((o) => transferredPart(instance(to.j, o.i), to.b.parts[o.i])),
      ...moving.map((o, z) => transferredPart(keys[z], from.b.parts[o.i])),
    ];
    let group = sharedDoc(parts, to.p),
      b = group.vs[1];
    to.b.pages.splice(to.n, 1);
    to.j = registerGroup(group);
    to.p.uid = ++b.serial;
    let mapped = [...to.p.items, ...fitted],
      gidMap = new Map();
    b.groups = [];
    b.groupSerial = 0;
    mapped.forEach((o, z) => {
      o.i = z;
      if (o.gid) {
        if (!gidMap.has(o.gid)) gidMap.set(o.gid, ++b.groupSerial);
        o.gid = gidMap.get(o.gid);
      }
    });
    for (let id of gidMap.values()) b.groups.push({ id, parts: relative(mapped.filter((o) => o.gid === id)) });
    delete to.p.layout;
    b.pages.push(to.p);
  }
  to.p.items.push(...fitted);
  if (!duplicate) from.p.items = from.p.items.filter((o) => !moving.includes(o));
  if (workbench) jobPick = instance(from.j, i);
  focusSheet = to.p;
  previousCAD = null;
  tab = book.pages.indexOf(to.p);
  sync();
  pick = tab < 0 ? 0 : fitted[0].i;
  persist();
  render();
  focusCard(to.p);
  toast((duplicate ? 'Копия' : 'Перенос') + ' · ' + amount(fitted) + ' → ' + sets[to.j].num + ' · ' + to.p.label);
}

function ghost(e, i, dupe) {
  let g = $('floatpart'),
    d = listMode ? dragCard : drag,
    ref = listMode ? listRefs[d.src] : null;
  if (!d) return;
  let p = ref ? ref.b.parts[i] : a[i],
    k = instance(ref ? ref.j : db.o, i),
    o = (ref ? ref.p : pg).items.find((t) => t.i === i);
  if (!o) return;
  if (o.gid) {
    document.body.classList.add('carrying');
    return floatSelection(e, attached(ref.p, i), dupe, ref.b.parts);
  }
  if (g.hidden || d.copy !== dupe) {
    d.copy = dupe;
    let f = Math.min(122 / o.w, 112 / o.h);
    g.innerHTML = `<svg width="${o.w * f}" height="${o.h * f}" viewBox="0 0 ${o.w} ${
      o.h
    }"><rect width="100%" height="100%" fill="#e1efff" stroke="#034c86" vector-effect="non-scaling-stroke" stroke-width="2"/><g fill="none" stroke="#000" transform="${
      o.r ? 'translate(' + p.h + ' 0) rotate(90)' : ''
    }">${scheme(p, p.w, p.h, true)}</g></svg><span>${dupe ? 'Копия · ' : ''}${orderLabel(k)} / ${posLabel(p, ref ? ref.b.parts : a)} · ${o.w} × ${
      o.h
    }</span>`;
    g.hidden = false;
    document.body.classList.add('carrying');
  }
  g.style.left = clamp(e.clientX - g.offsetWidth / 2, 1, innerWidth - g.offsetWidth - 1) + 'px';
  g.style.top = clamp(e.clientY - g.firstElementChild.clientHeight / 2, 1, innerHeight - g.offsetHeight - 1) + 'px';
}
// A checked row carries the complete selection, including other orders.
// Keep normal checkbox, link and row clicks until the pointer crosses the drag threshold.
let rowScrollFrame = 0;
function armRow(e, row) {
  if (e.button !== 0 || !e.isPrimary || dragCard || !listSelection.has(localKey(+row.dataset.job))) return;
  let key = localKey(+row.dataset.job);
  dragCard = {
    rows: true,
    ptr: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    keys: [key, ...[...listSelection].filter((k) => k !== key)],
  };
  e.target.setPointerCapture(e.pointerId);
}
function dragRows(d, e) {
  if (e.pointerId !== d.ptr) return;
  if (!d.moved) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
    d.moved = true;
    $('jobDesk').setPointerCapture(e.pointerId);
    document.body.classList.add('carrying', 'rowTransfer');
    let el = $('floatpart');
    el.innerHTML = `<div class="rowPreviews">${d.keys
      .slice(0, 3)
      .map((k) => diagram(sourcePart(k)))
      .join('')}</div><span></span>`;
    d.orders = new Set(d.keys.map(sourceOf)).size;
    el.hidden = false;
    window.getSelection()?.removeAllRanges();
  }
  e.preventDefault();
  d.point = { clientX: e.clientX, clientY: e.clientY };
  let el = $('floatpart');
  let copy = e.ctrlKey || e.metaKey;
  if (d.copy !== copy) {
    d.copy = copy;
    el.querySelector('span').textContent =
      (copy ? 'Копия' : 'Перенос') + ' · ' + d.keys.length + ' дет.' + (d.orders > 1 ? ' · заказов ' + d.orders : '');
  }
  let w = el.offsetWidth,
    h = el.offsetHeight;
  el.style.left = clamp(e.clientX + w + 18 < innerWidth ? e.clientX + 13 : e.clientX - w - 13, 1, innerWidth - w - 1) + 'px';
  el.style.top = clamp(e.clientY + 15, 1, innerHeight - h - 2) + 'px';
  transferHover(d.point);
  if (!rowScrollFrame) rowScrollFrame = requestAnimationFrame(scrollRows);
}
function scrollRows() {
  rowScrollFrame = 0;
  let d = dragCard;
  if (!d?.rows || !d.moved) return;
  let grid = $('sheetsGrid'),
    r = grid.getBoundingClientRect(),
    { clientX: x, clientY: y } = d.point;
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return;
  let dx = x < r.left + 26 ? -9 : x > r.right - 26 ? 9 : 0,
    dy = y < r.top + 28 ? -9 : y > r.bottom - 28 ? 9 : 0;
  let oldX = grid.scrollLeft,
    oldY = grid.scrollTop;
  grid.scrollBy(dx, dy);
  if (grid.scrollLeft !== oldX || grid.scrollTop !== oldY) {
    transferHover(d.point);
    rowScrollFrame = requestAnimationFrame(scrollRows);
  }
}
function releaseRows(d, e) {
  if (!d.moved) return;
  e.preventDefault();
  let dst = transferHover(e),
    move = !(e.ctrlKey || e.metaKey);
  clearTransfer();
  if (dst === null || d.keys.length !== listSelection.size || !d.keys.every((k) => listSelection.has(k))) return;
  if (dst === -2) return jobWizard(-1, 'new', move);
  jobWizard(dst, 'existing', move, true);
}
function existingPlan(to, keys) {
  let data = jobInput44(to, keys),
    result = fitPlan(to.p, data.os);
  if (!result.items.length) return { error: result.error };
  let items = result.items,
    accepted = items.map((o) => data.index.get(o.i)),
    left = keys.filter((k) => !accepted.includes(k));
  return { ...data, items, accepted, left };
}

$('jobDesk').onpointerdown = (e) => {
  let row = e.target.closest('tr.checked[data-job]');
  if (row) return armRow(e, row);
  let piece = e.target.closest('[data-piece]'),
    src = e.target.closest('[data-mini]');
  if (!piece || !src || e.button !== 0 || !e.isPrimary) return;
  e.preventDefault();
  dragCard = { i: +piece.dataset.piece, src: +src.dataset.mini, x: e.clientX, y: e.clientY, node: piece };
  $('jobDesk').setPointerCapture(e.pointerId);
};
$('jobDesk').onpointermove = (e) => {
  let d = dragCard;
  if (!d) return;
  if (d.rows) return dragRows(d, e);
  if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
  e.preventDefault();
  d.moved = true;
  ghost(e, d.i, e.ctrlKey || e.metaKey);
  for (let o of attached(listRefs[d.src].p, d.i))
    $('jobDesk')
      .querySelector('[data-mini="' + d.src + '"] [data-piece="' + o.i + '"]')
      ?.classList.toggle('pickedUp', !(e.ctrlKey || e.metaKey));
  transferHover(e);
  let r = $('sheetsGrid').getBoundingClientRect();
  if (e.clientY < r.top + 28) $('sheetsGrid').scrollTop -= 18;
  if (e.clientY > r.bottom - 28) $('sheetsGrid').scrollTop += 18;
};
$('jobDesk').onpointerup = (e) => {
  let d = dragCard;
  if (!d) return;
  if (d.rows && e.pointerId !== d.ptr) return;
  dragCard = null;
  if (d.rows) return releaseRows(d, e);
  let from = listRefs[d.src];
  if (!d.moved) {
    if (window.miniPiece === d.i && e.timeStamp - (window.lastMini || -999) < 350 && window.miniSource === d.src)
      openRef(d.src, d.i);
    else {
      window.lastMini = e.timeStamp;
      window.miniPiece = d.i;
      window.miniSource = d.src;
      chooseOnMini(from, d.i);
    }
    return;
  }
  let dst = transferHover(e),
    svg = $('jobDesk').querySelector('[data-mini="' + dst + '"]'),
    point = null;
  if (svg) {
    let p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    point = { x: p.x, y: p.y, r: from.p.items.find((o) => o.i === d.i).r };
  }
  clearTransfer();
  if (dst != null && dst !== d.src) moveInList(d.src, dst, d.i, e.ctrlKey || e.metaKey, point);
};
$('jobDesk').onpointercancel = () => {
  dragCard = null;
  clearTransfer();
};
$('jobDesk').ondblclick = (e) => {
  let m = e.target.closest('[data-mini]');
  if (m) openRef(+m.dataset.mini);
};
window.addEventListener('blur', () => {
  if (dragCard || drag) {
    dragCard = null;
    clearTransfer();
    if (!listMode) cancelMove();
  }
});

let settleModel = 0,
  modelBusy = false,
  grainTile;
function zoomPreview() {
  clearTimeout(settleModel);
  modelBusy = true;
  settleModel = setTimeout(() => {
    modelBusy = false;
    redraw();
  }, 145);
}
function grainTexture() {
  if (grainTile) return grainTile;
  const tile = (grainTile = new Float32Array(1024 * 512));
  let state = 812937,
    sin = Math.sin;
  function noise() {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state / 2147483648;
  }
  const fiber = Float32Array.from({ length: 1024 }, noise);
  for (let y = 0; y < 512; y++) {
    let t = (y * Math.PI) / 256,
      warp = 5 * sin(t) + 1.2 * sin(3 * t);
    for (let x = 0; x < 1024; x++) {
      let l = (x * Math.PI) / 512,
        r = x + warp + 3 * sin(6 * l + t) + 2 * sin(12 * l - 2 * t) + 0.6 * sin(25 * l + 5 * t);
      let w = (r * Math.PI) / 512,
        f = 2.2 * sin(6 * w) + 2 * sin(13 * w - 0.3 * sin(t));
      let band = sin(55 * w + f),
        pore = fiber[Math.floor(r * 1.93 + sin(6 * t + l)) & 1023];
      tile[y * 1024 + x] =
        f * 1.4 +
        3.6 * band -
        11 * Math.max(0, band) ** 14 +
        4 * sin(119 * w + f) +
        3.5 * sin(293 * w + f) +
        6 * pore +
        noise() * 3;
    }
  }
  return tile;
}
function wood(u, v) {
  let x = Math.floor(u),
    y = Math.floor(v),
    fx = u - x,
    fy = v - y;
  let l = x & 1023,
    r = (x + 1) & 1023,
    a = (y & 511) << 10,
    b = ((y + 1) & 511) << 10;
  return (
    (grainTile[a + l] * (1 - fx) + grainTile[a + r] * fx) * (1 - fy) +
    (grainTile[b + l] * (1 - fx) + grainTile[b + r] * fx) * fy
  );
}

// Display settings live in the parent. Never serialize them into a project.
let viewportToken = 0, sheetExpanded = false, panelDrag = null;
let panelSizes = { width: null, split: null };
function applyPanels(sizes) {
  panelSizes = sizes;
  const style = $('app').style;
  style.setProperty('--panel-width', sizes.width == null ? '' : sizes.width + 'px');
  style.setProperty('--panel-split', sizes.split == null ? '' : sizes.split + '%');
}
function setViewport({ token, expanded, sizes }) {
  if (!Number.isSafeInteger(token) || token < 0 || typeof expanded !== 'boolean' || !sizes) return;
  const { width, split } = sizes;
  if (width !== null && !(Number.isInteger(width) && width >= 270 && width <= 560)) return;
  if (split !== null && !(Number.isInteger(split) && split >= 25 && split <= 78)) return;
  cancelPanel();
  viewportToken = token;
  sheetExpanded = expanded && !!token;
  applyPanels({ width, split });
}
function commitPanels() {
  if (viewportToken && workbench && viewEnabled) {
    port.postMessage({ type: 'panelSizes', token: viewportToken, sizes: panelSizes });
  }
}
function cancelPanel() {
  if (!panelDrag) return;
  applyPanels(panelDrag.before);
  panelDrag = null;
}
function setupPanelGrip(grip, vertical) {
  const prop = vertical ? 'width' : 'split';
  const right = $('right');
  function metrics() {
    const h = Math.max(1, right.clientHeight);
    // Match the minimum pane heights in the #right grid, converted to percentages.
    const min = vertical ? 270 : Math.max(25, Math.ceil(Math.min(50, 103 * 100 / h)));
    const max = vertical ? Math.min(560, Math.floor(innerWidth * 0.48)) : Math.min(78, Math.floor(Math.max(50, 100 - 122 * 100 / h)));
    const value = vertical ? right.offsetWidth : Math.round(100 * $('objects').offsetHeight / h);
    return { min, max, value };
  }
  new ResizeObserver(() => {
    if (!workbench || !grip.offsetWidth) return;
    const { min, max, value } = metrics();
    grip.setAttribute('aria-valuemin', min);
    grip.setAttribute('aria-valuemax', max);
    grip.setAttribute('aria-valuenow', value);
    grip.setAttribute('aria-valuetext', value + (vertical ? ' px' : '%'));
  }).observe($('objects'));
  const ready = () => workbench && viewEnabled && viewportToken && !listMode && !drag && !dragCard;
  function adjust(value) {
    const { min, max } = metrics();
    applyPanels({ ...panelSizes, [prop]: value == null ? null : clamp(Math.round(value), min, max) });
  }
  grip.onpointerdown = (event) => {
    if (event.button !== 0 || !ready() || panelDrag) return;
    grip.setPointerCapture(event.pointerId);
    panelDrag = { ptr: event.pointerId, before: panelSizes, x: event.clientX, y: event.clientY, value: metrics().value };
  };
  grip.onpointermove = (event) => {
    if (!ready() || panelDrag?.ptr !== event.pointerId) return;
    const delta = vertical ? panelDrag.x - event.clientX : 100 * (event.clientY - panelDrag.y) / right.clientHeight;
    adjust(panelDrag.value + delta);
  };
  grip.onpointerup = (event) => {
    if (panelDrag?.ptr !== event.pointerId) return;
    if (panelDrag.before !== panelSizes) commitPanels();
    panelDrag = null;
  };
  grip.onlostpointercapture = grip.onpointercancel = (event) => {
    if (panelDrag?.ptr === event.pointerId) cancelPanel();
  };
  grip.ondblclick = () => {
    if (!ready()) return;
    adjust(null);
    commitPanels();
  };
  grip.onkeydown = (event) => {
    if (!ready() || panelDrag) return;
    const step = vertical ? 12 : 3;
    const { value } = metrics();
    if (event.key === 'Home') adjust(null);
    else if (event.key === (vertical ? 'ArrowLeft' : 'ArrowDown')) adjust(value + step);
    else if (event.key === (vertical ? 'ArrowRight' : 'ArrowUp')) adjust(value - step);
    else return;
    event.preventDefault();
    commitPanels();
  };
}
function escapeViewport() {
  if (!workbench) return;
  if ($('dlg').open) return closeDlg();
  if (panelDrag) return cancelPanel();
  if (!$('popup').hidden) return hideMenu();
  if (spin) { spin = null; return; }
  if (large) return enlarge();
  if (drag) return cancelMove();
  if (dragCard || document.body.classList.contains('carrying')) {
    dragCard = null;
    return clearTransfer();
  }
  const field = document.activeElement;
  if (document.hasFocus() && field?.type === 'search' && field.value) {
    field.value = '';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  if (!viewEnabled || !canLeaveView()) return;
  if (!listMode && wide) return toggleMore();
  if (listMode && jobOptionsOpen) return toggleJobOptions();
  port.postMessage({ type: 'exitExpanded', token: viewportToken });
}

if (input.externalOrderList) {
  setupPanelGrip($('panelWidth'), true);
  setupPanelGrip($('panelHeight'), false);
  window.addEventListener('blur', cancelPanel);
  document.body.classList.add('externalOrders');
  port.onmessage = ({ data }) => {
    if (data?.type === 'bazisMembership') return updateBazis(data.marks);
    if (data?.type === 'sheetViewport') return setViewport(data);
    if (data?.type === 'sheetEscape' && data.token === viewportToken && sheetExpanded) return escapeViewport();
    if (data?.type === 'sheetViewAccess') {
      if (typeof data.workbench !== 'boolean' || typeof data.enabled !== 'boolean') return;
      viewEnabled = data.enabled;
      if (workbench !== data.workbench) {
        workbench = input.workbench = data.workbench;
        document.body.classList.toggle('workbench', workbench);
        if (listMode) listRender();
        else {
          // A resize must not change draft checks, expand the Delete target or reset inspector inputs.
          bars();
          $('scope').innerHTML = '';
          tree();
          pageStrip();
          statusLine();
          draw();
          reportView();
        }
      }
      return;
    }
    if (data?.type === 'sheetView' && !panelDrag) return requestView(data.view);
    if (data?.type==='motionAccess') {
      if (input.motionAvailable !== data.allowed) {
        input.motionAvailable = data.allowed;
        hideMenu();
        render();
      }
      return;
    }
    if (data?.type === 'drawingAccess') {
      if (input.canExport !== data.allowed) {
        input.canExport = data.allowed;
        hideMenu();
        render();
      }
      return;
    }
    if (data?.type === 'drawingStatus') {
      if (data.error && !$('dlg').open) show('Чертёж не выгружен',esc(data.message));
      else toast(data.message);
      return;
    }
    if (data?.type === 'orderSelection') return applyOrderSelection(data);
    const n = data?.index;
    if (input.readOnly) {
      if (data?.type !== 'view' || !Number.isInteger(n) || !Number.isInteger(data.variant) || !Number.isInteger(data.page))
        return;
      const target = db.docs[n]?.vs[data.variant];
      if (!target || data.variant < 1 || data.page < -1 || data.page >= target.pages.length) return;
      db.o = n;
      db.docs[n].v = data.variant;
      init();
      if (data.page >= 0) go(data.page);
      return;
    }
    if (
      data?.type !== 'focus' ||
      !Number.isInteger(n) ||
      n < 0 ||
      n >= orderCount ||
      !listMode ||
      $('dlg').open ||
      drag ||
      dragCard ||
      document.body.classList.contains('carrying')
    )
      return;
    hideMenu();
    if (n !== db.o) jobOrder(n);
  };
}
init();
const restoredSelection = input.cadSelection;
if (
  restoredSelection &&
  restoredSelection.order === db.o &&
  restoredSelection.variant === doc.v &&
  Array.isArray(restoredSelection.ids)
) {
  const { page, ids } = restoredSelection;
  if (Number.isInteger(page) && page >= 0 && book.pages[page] && !book.pages[page].hidden) go(page);
  const local = Array.isArray(restoredSelection.marked) ? restoredSelection.marked : ids;
  const valid = local.filter((i) => Number.isInteger(i) && i >= 0 && i < a.length);
  if (workbench) {
    // The checklist is already in draft.checked. Do not promote it to a move/Delete selection.
    marked = new Set(valid);
    if (restoredSelection.explicit === true) explicitMarks = marked;
  } else if (valid.length) setMarks(valid, true);
  if (Number.isInteger(restoredSelection.pick) && a[restoredSelection.pick]) {
    pick = restoredSelection.pick;
    activePick = !!restoredSelection.activePick;
    clickedPick = activePick && !!restoredSelection.clickedPick;
    render();
  }
}
new ResizeObserver(() => draw()).observe(canvas);
