import {
  UNIT_TYPES, canCommand, currentWeapons, expectedDamage, hexDistance, hexKey, parseHexKey, pathTo,
  reachableHexes, stackLimit, unitType, MOVE_COST, STACK_LIMIT, TERRAIN_COVER, validateOrder, weaponsInRange,
  type GameView, type Hex, type Order, type Reachable, type ServerMessage, type SlotStatus, type TurnEvent, type TurnRecord, type Unit,
} from '@wargame/engine';
import { LocalLink, OFFLINE, ServerLink } from './net.ts';
import { hexCenter, hexCorners, mapPixelSize, symbolSvg } from './hexdraw.ts';

// ---------- Client state (never authoritative: the server decides) ----------
let view: GameView | null = null;
let slots: SlotStatus[] = [];
let mySlot: string | null = null;
let history: TurnRecord[] = [];
const lastRecord = () => history[history.length - 1] as TurnRecord | undefined;
let selectedId: string | null = null;
/** A selected hex (terrain info); mutually exclusive with selectedId. */
let selectedHex: string | null = null;
const selectUnit = (id: string | null) => { selectedId = id; selectedHex = null; };
const selectHex = (k: string | null) => { selectedHex = k; selectedId = null; };
let hoverKey: string | null = null;
let panX = 0, panY = 0, zoom = 1;
let panMoved = false;
let centred = false;
let historyLoaded = false;
/** Turn replay in progress (the map then shows replay.units instead of view.units). */
let replay: Replay | null = null;
/** Every unit we've ever seen, so the log can name destroyed or hidden units. */
const knownUnits = new Map<string, Unit>();

const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage may be unavailable */ } },
};
const token = store.get('wg-token') ?? Math.random().toString(36).slice(2) + Date.now().toString(36);
store.set('wg-token', token);
const playerName = OFFLINE ? 'Вы' : store.get('wg-name') ?? `Игрок ${token.slice(0, 4)}`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const svg = document.getElementById('map') as unknown as SVGSVGElement;

const link = new (OFFLINE ? LocalLink : ServerLink)(
  onServerMessage,
  (ok) => {
    const c = $('conn');
    c.textContent = OFFLINE ? 'офлайн-режим: сервер в этой вкладке' : ok ? 'онлайн' : 'нет связи с сервером…';
    c.className = 'conn ' + (ok ? 'ok' : 'bad');
  },
  () => link.send({ t: 'join', token, name: playerName }),
);

function onServerMessage(m: ServerMessage) {
  switch (m.t) {
    case 'welcome':
      mySlot = m.slot;
      break;
    case 'state':
      view = m.view;
      slots = m.slots;
      const newTurns = historyLoaded && m.history.length > history.length;
      history = m.history;
      historyLoaded = true;
      for (const r of history) for (const u of r.start) if (!knownUnits.has(u.id)) knownUnits.set(u.id, u);
      for (const u of view.units) knownUnits.set(u.id, u);
      if (newTurns) startReplay(lastRecord()!);
      if (selectedId && !view.units.some((u) => u.id === selectedId)) selectUnit(null);
      render();
      break;
    case 'error':
      toast(m.message);
      break;
  }
}

// ---------- Helpers ----------
const unitById = (id: string) => view?.units.find((u) => u.id === id);
const unitsAt = (k: string) => view?.units.filter((u) => hexKey(u.pos) === k) ?? [];
/** The unit drawn on top of a stack: the selected one if it is there, otherwise the last one. */
const topUnitAt = (k: string) => { const here = unitsAt(k); return here.find((u) => u.id === selectedId) ?? here[here.length - 1]; };
const mine = (u: Unit) => canCommand(u, mySlot, slots);
const myReady = () => !!slots.find((s) => s.id === mySlot)?.ready;
const canIssue = () => !!view && view.status === 'orders' && !myReady();
const selected = () => (selectedId ? unitById(selectedId) : undefined);
const label = (id: string) => {
  const u = knownUnits.get(id);
  if (!u) return 'неизвестный юнит';
  return `${UNIT_TYPES[u.type].nameRu} ${id.replace(/^\D+/, '#')}`;
};

let reachCache: { id: string; turn: number; r: Reachable } | null = null;
const reachFor = (u: Unit): Reachable => {
  if (!view) throw new Error('no view');
  if (reachCache?.id !== u.id || reachCache.turn !== view.turn) reachCache = { id: u.id, turn: view.turn, r: reachableHexes(view.map, view.units, u) };
  return reachCache.r;
};
const targetsFor = (u: Unit) =>
  view!.units.filter((t) => t.side !== u.side && weaponsInRange(u, hexDistance(u.pos, t.pos)).length > 0);

function issue(unit: Unit, order: Order | null) {
  if (!view) return;
  if (order) {
    const check = validateOrder(view.map, view.units, new Set(view.visible), unit, order);
    if (!check.ok) return toast(check.error);
    order = check.order;
    view.orders[unit.id] = order; // optimistic; the server echoes the real state
    selectUnit(null); // order given: drop the selection
  } else delete view.orders[unit.id];
  link.send({ t: 'order', unitId: unit.id, order });
  render();
}

let toastTimer = 0;
function toast(text: string) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove('show'), 2500);
}

// ---------- Map rendering (SVG) ----------
const ns = 'http://www.w3.org/2000/svg';

function renderMap() {
  if (!view) return;
  const { w, h } = mapPixelSize(view.map.width, view.map.height);
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  if (!centred) {
    const r = $('map-wrap').getBoundingClientRect();
    zoom = Math.min(1, (r.width - 20) / w, (r.height - 40) / h);
    panX = Math.max(10, (r.width - w * zoom) / 2);
    panY = Math.max(30, (r.height - h * zoom) / 2);
    centred = true;
    applyPan();
  }
  const visible = new Set(view.visible);
  const sel = selected();
  const selMine = !replay && sel && mine(sel) && canIssue();
  const reach = selMine ? reachFor(sel) : null;
  const targets = new Set(selMine ? targetsFor(sel).map((t) => t.id) : []);

  let html = '<defs>' +
    '<marker id="arrow-move" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#f0d060"/></marker>' +
    '<marker id="arrow-attack" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#ff5a4e"/></marker>' +
    '</defs>';

  // Terrain
  for (const [k, terrain] of Object.entries(view.map.tiles)) {
    const hex = parseHexKey(k);
    html += `<polygon class="hex t-${terrain}" points="${hexCorners(hex)}"/>`;
    if (terrain === 'forest') html += forestDeco(hex);
    if (terrain === 'hills') html += hillsDeco(hex);
    if (!visible.has(k)) html += `<polygon class="fog" points="${hexCorners(hex)}"/>`;
    if (reach?.cost.has(k)) html += `<polygon class="reach" points="${hexCorners(hex)}"/>`;
    if (k === selectedHex) html += `<polygon class="hex-selected" points="${hexCorners(hex)}"/>`;
  }

  // Trails of last turn's movement
  if (!replay) for (const e of lastRecord()?.events ?? []) if (e.type === 'move') html += polyline([e.from, ...e.path], 'trail');

  // Existing orders of our side
  for (const [id, order] of replay ? [] : Object.entries(view.orders)) {
    const u = unitById(id);
    if (!u) continue;
    if (order.kind === 'move') html += polyline([u.pos, ...order.path], 'order-move', 'arrow-move');
    if (order.kind === 'attack') {
      const t = unitById(order.targetId);
      if (t) html += polyline([u.pos, t.pos], 'order-attack', 'arrow-attack', true);
    }
  }

  // Path preview under the cursor
  if (reach && hoverKey && reach.cost.has(hoverKey)) {
    const p = pathTo(reach, parseHexKey(hoverKey));
    if (p) html += polyline([sel!.pos, ...p], 'hover-path');
  }

  // Units
  // Units: stacks are drawn fanned out, the selected unit on top.
  const drawn = replay ? [...replay.units.values()] : view.units;
  const stacks = new Map<string, Unit[]>();
  for (const u of drawn) stacks.set(hexKey(u.pos), [...(stacks.get(hexKey(u.pos)) ?? []), u]);
  for (const [k, here] of stacks) {
    const ordered = [...here.filter((u) => u.id !== selectedId), ...here.filter((u) => u.id === selectedId)];
    ordered.forEach((u, i) => {
      const off = (i - (ordered.length - 1)) * 8; // top unit at the hex centre, the rest peek out up-left
      html += counterSvg(u, u.id === selectedId, targets.has(u.id), off, replay?.at.get(u.id), replay?.opacity.get(u.id));
    });
    if (here.length > 1) {
      const { x, y } = hexCenter(parseHexKey(k));
      html += `<g transform="translate(${x - 24},${y + 10})"><circle class="stack-badge" r="8"/><text class="stack-num" y="3.5">${here.length}</text></g>`;
    }
  }

  if (replay) html += replay.fx;

  // Invisible hit areas on top for clicks/hover
  for (const k of Object.keys(view.map.tiles)) html += `<polygon class="hex-hit" data-hex="${k}" points="${hexCorners(parseHexKey(k))}"/>`;

  svg.innerHTML = html;
}

function polyline(hexes: Hex[], cls: string, marker?: string, shorten = false) {
  const pts = hexes.map(hexCenter);
  if (shorten && pts.length === 2) {
    // Stop the arrow at the target's edge so it doesn't hide the counter.
    const [a, b] = pts;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const k = Math.max(0, (len - 22) / len);
    pts[1] = { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  }
  const d = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  return `<polyline class="${cls}" points="${d}" ${marker ? `marker-end="url(#${marker})"` : ''}/>`;
}

function counterSvg(u: Unit, isSel: boolean, targetable: boolean, offset = 0, at?: { x: number; y: number }, opacity = 1) {
  const t = unitType(u);
  const c = at ?? hexCenter(u.pos);
  const x = c.x + (at ? 0 : offset), y = c.y + (at ? 0 : offset);
  const hpFrac = u.hp / t.hp;
  const hpColor = hpFrac > 0.6 ? '#5fbf6a' : hpFrac > 0.3 ? '#e3b341' : '#d9534f';
  const order = replay ? undefined : view!.orders[u.id];
  const cls = ['counter', u.side, isSel ? 'selected' : '', u.side === 'players' && !mine(u) ? 'locked' : ''].join(' ');
  let s = `<g class="${cls}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})" opacity="${opacity.toFixed(2)}">`;
  if (targetable) s += '<circle class="targetable" r="28"/>';
  s += '<rect class="body" x="-22" y="-18" width="44" height="34" rx="4"/>';
  s += `<g transform="translate(0,-6)">${symbolSvg(t.symbol)}</g>`;
  s += `<text class="lbl" y="11">${t.short}</text>`;
  s += `<rect x="-20" y="12.5" width="40" height="3" fill="#3a1d1d"/><rect x="-20" y="12.5" width="${(40 * hpFrac).toFixed(1)}" height="3" fill="${hpColor}"/>`;
  if (!order && !replay && u.side === view!.side) s += '<path class="order-badge" transform="translate(16,-17)" d="M0,-6 L6,-3 L5,4 L0,8 L-5,4 L-6,-3 Z"/>';
  else if (order) s += '<circle class="order-badge" cx="18" cy="-15" r="4"/>';
  return s + '</g>';
}

function forestDeco(h: Hex) {
  const { x, y } = hexCenter(h);
  return [[-10, -4], [8, -8], [0, 8], [12, 8], [-12, 10]]
    .map(([dx, dy]) => `<path d="M${x + dx},${y + dy - 7} l5,9 h-10 z" fill="#27401f" opacity=".8" pointer-events="none"/>`)
    .join('');
}
function hillsDeco(h: Hex) {
  const { x, y } = hexCenter(h);
  return `<path d="M${x - 16},${y + 8} q8,-14 16,0 q8,-12 16,0" fill="none" stroke="#5d5136" stroke-width="2" pointer-events="none"/>`;
}

// ---------- Map input ----------
// Left click: give the selected unit an order if this hex allows one; otherwise select what is there
// (cycling through a stack), or drop the selection on an empty hex. Right button drags the map.
svg.addEventListener('click', (e) => {
  const k = (e.target as Element).getAttribute('data-hex');
  if (!view || !k || panMoved || replay) return;
  const here = unitsAt(k);
  const sel = selected();

  if (sel && mine(sel) && canIssue()) {
    const enemies = here.filter((u) => u.side !== sel.side && weaponsInRange(sel, hexDistance(sel.pos, u.pos)).length);
    if (enemies.length) {
      // In an enemy stack, aim at the target we expect to hurt most.
      enemies.sort((a, b) => expectedDamage(sel, b, view!.map, false) - expectedDamage(sel, a, view!.map, false));
      return issue(sel, { kind: 'attack', targetId: enemies[0].id });
    }
    if (k !== hexKey(sel.pos) && reachFor(sel).cost.has(k)) return issue(sel, { kind: 'move', path: [parseHexKey(k)] });
  }
  // No order possible here: select something in this hex instead.
  // Repeated clicks cycle through the hex's units and then the hex itself; a click on the selected empty hex clears it.
  if (!here.length) selectHex(selectedHex === k ? null : k);
  else if (selectedHex === k) selectUnit(here.find(mine)?.id ?? here[here.length - 1].id);
  else {
    const i = here.findIndex((u) => u.id === selectedId);
    if (i < 0) selectUnit((here.find(mine) ?? here[here.length - 1]).id);
    else if (i === here.length - 1) selectHex(k);
    else selectUnit(here[i + 1].id);
  }
  render();
});

// ---------- Pan (right mouse drag) and zoom (wheel) ----------
const wrap = $('map-wrap');
function applyPan() {
  svg.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
}
let drag: { x: number; y: number; px: number; py: number; hex: string | null } | null = null;
wrap.addEventListener('contextmenu', (e) => e.preventDefault());
wrap.addEventListener('mousedown', (e) => {
  if (e.button !== 2) return;
  e.preventDefault();
  closeMenu();
  drag = { x: e.clientX, y: e.clientY, px: panX, py: panY, hex: (e.target as Element).getAttribute('data-hex') };
  panMoved = false;
});
window.addEventListener('mousemove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (Math.hypot(dx, dy) > 3) { panMoved = true; wrap.classList.add('panning'); }
  panX = drag.px + dx;
  panY = drag.py + dy;
  applyPan();
});
window.addEventListener('mouseup', (e) => {
  if (e.button !== 2 || !drag) return;
  // A right click without dragging opens the hex menu.
  if (!panMoved && drag.hex) openMenu(drag.hex, e.clientX, e.clientY);
  drag = null;
  wrap.classList.remove('panning');
  setTimeout(() => (panMoved = false));
});

// ---------- Right-click menu: everything in a hex ----------
const TERRAIN_RU: Record<string, string> = { plain: 'равнина', forest: 'лес', hills: 'холмы', water: 'вода' };
const menu = document.createElement('div');
menu.id = 'hex-menu';
menu.hidden = true;
document.body.appendChild(menu);
function closeMenu() { menu.hidden = true; }
function openMenu(k: string, x: number, y: number) {
  if (!view) return;
  const here = unitsAt(k);
  const items = [
    `<button data-hex="${k}"><span class="mi-kind">Гекс</span>${TERRAIN_RU[view.map.tiles[k]]}</button>`,
    ...here.map((u) => `<button data-unit="${u.id}" class="${u.side === view!.side ? 'own' : 'enemy'}"><span class="mi-kind">${u.side === view!.side ? 'Свой' : 'Враг'}</span>${label(u.id)} <span class="muted">${u.hp}/${unitType(u).hp}</span></button>`),
  ];
  menu.innerHTML = items.join('');
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
}
menu.addEventListener('click', (e) => {
  const b = (e.target as Element).closest('button');
  if (!b) return;
  if (b.dataset.unit) selectUnit(b.dataset.unit);
  else if (b.dataset.hex) selectHex(b.dataset.hex);
  closeMenu();
  render();
});
menu.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('mousedown', (e) => { if (!menu.contains(e.target as Node) && e.button === 0) closeMenu(); });
wrap.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = wrap.getBoundingClientRect();
  const mx = e.clientX - r.left, my = e.clientY - r.top;
  const wx = (mx - panX) / zoom, wy = (my - panY) / zoom;
  zoom = Math.min(2.5, Math.max(0.4, zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
  panX = mx - wx * zoom;
  panY = my - wy * zoom;
  applyPan();
}, { passive: false });

svg.addEventListener('mousemove', (e) => {
  const k = (e.target as Element).getAttribute('data-hex');
  if (k === hoverKey) return;
  hoverKey = k;
  renderMap();
  renderUnitPanel();
});
svg.addEventListener('mouseleave', () => { hoverKey = null; renderMap(); renderUnitPanel(); });

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeMenu(); selectUnit(null); render(); }
  const sel = selected();
  if (sel && mine(sel) && canIssue()) {
    if (e.key === 'Backspace' || e.key === 'Delete') issue(sel, null);
  }
});

// ---------- Side panels ----------
const BLOCK_RU = { zoc: 'зона контроля противника', occupied: 'путь перекрыт противником', full: 'гекс переполнен' } as const;
const FAIL_RU = { outOfRange: 'цель вне досягаемости', notVisible: 'цель не видна', targetGone: 'цели больше нет' } as const;
let historyOpen = false;

/** One line of a unit's history, written from that unit's point of view. */
function historyLine(id: string, e: TurnEvent): string | null {
  switch (e.type) {
    case 'move': return e.unitId === id ? `движение на ${e.path.length} гекс.` : null;
    case 'moveBlocked': return e.unitId === id ? `<span class="muted">остановлен: ${BLOCK_RU[e.reason]}</span>` : null;
    case 'destroyed': return e.unitId === id ? '<b class="bad">уничтожен</b>' : null;
    case 'attackFailed': return e.attackerId === id ? `<span class="muted">атака по «${label(e.targetId)}» сорвана: ${FAIL_RU[e.reason]}</span>` : null;
    case 'attack':
      if (e.attackerId === id)
        return `<span class="good">${e.returnFire ? 'ответный огонь' : 'атака'} по «${label(e.targetId)}»: нанёс <b>${e.damage}</b></span> <span class="muted">(${e.hits}/${e.shots} попад., ${e.saved} отбито)</span>`;
      if (e.targetId === id)
        return `<span class="bad">получил <b>${e.damage}</b> урона от «${label(e.attackerId)}»${e.returnFire ? ' (ответный огонь)' : ''}</span>`;
      return null;
  }
}

function unitHistoryHtml(id: string): string {
  const turns = history
    .map((r) => ({ turn: r.turn, lines: r.events.map((e) => historyLine(id, e)).filter((x): x is string => !!x) }))
    .filter((t) => t.lines.length)
    .reverse();
  const block = (t: { turn: number; lines: string[] }) => `<div class="hist-turn"><div class="hist-h">Ход ${t.turn}</div>${t.lines.map((l) => `<div>${l}</div>`).join('')}</div>`;
  const last = lastRecord();
  let html = '<h3 class="hist-title">История</h3>';
  if (!last) return html + '<div class="muted">Пока ходов не было.</div>';
  html += turns[0]?.turn === last.turn ? block(turns[0]) : `<div class="muted">Ход ${last.turn}: без событий (оборона на месте)</div>`;
  const older = turns.filter((t) => t.turn !== last.turn);
  if (older.length) html += `<details ${historyOpen ? 'open' : ''}><summary>Вся история (${older.length} ${older.length === 1 ? 'ход' : 'ходов'} ранее)</summary>${older.map(block).join('')}</details>`;
  return html;
}
function orderText(o: Order | undefined): string {
  if (!o) return 'оборона';
  if (o.kind === 'move') return `движение на ${o.path.length} гекс.`;
  return `атака: ${label(o.targetId)}`;
}

function renderHexPanel(el: HTMLElement, k: string) {
  const terrain = view!.map.tiles[k];
  const h = parseHexKey(k);
  const here = unitsAt(k);
  const seen = view!.visible.includes(k);
  const cost = (n: number) => (Number.isFinite(n) ? String(n) : '—');
  el.innerHTML = `<h3>Гекс</h3>
    <h2>${TERRAIN_RU[terrain][0].toUpperCase() + TERRAIN_RU[terrain].slice(1)}</h2>
    <div class="muted">Координаты ${h.q}, ${h.r} · ${seen ? 'в зоне видимости' : 'не виден, противник может быть скрыт'}</div>
    <div class="stats">
      <div class="stat"><b>+${TERRAIN_COVER[terrain]}</b><span>укрытие</span></div>
      <div class="stat"><b>${STACK_LIMIT[terrain]}</b><span>вместимость</span></div>
      <div class="stat"><b>${here.filter((u) => u.side === view!.side).length}</b><span>своих в гексе</span></div>
    </div>
    <table class="weapons"><tr><th>Стоимость входа</th><th>пеший</th><th>колёсный</th><th>гусеничный</th></tr>
      <tr><td>очки движения</td><td>${cost(MOVE_COST[terrain].foot)}</td><td>${cost(MOVE_COST[terrain].wheeled)}</td><td>${cost(MOVE_COST[terrain].tracked)}</td></tr></table>
    ${here.length ? '<h3 style="margin-top:10px">Юниты</h3>' + here.map((u) => `<div class="unit-row" data-id="${u.id}"><span class="nm">${label(u.id)}</span><span class="muted">${u.hp}/${unitType(u).hp}</span></div>`).join('') : ''}`;
  el.querySelectorAll<HTMLElement>('.unit-row').forEach((row) => row.addEventListener('click', () => { selectUnit(row.dataset.id!); render(); }));
}

function renderUnitPanel() {
  const el = $('unit-panel');
  const u = selected();
  if (selectedHex && view) return renderHexPanel(el, selectedHex);
  if (!u || !view) {
    el.innerHTML = '<h3>Батальон</h3><div class="muted">Выберите свой батальон на карте. Кликните по подсвеченному гексу, чтобы двигаться, или по врагу в красном кольце, чтобы атаковать.</div>';
    return;
  }
  const t = unitType(u);
  const own = u.side === view.side;
  const weapons = currentWeapons(u)
    .map(({ weapon, count, max }) => `<tr><td>${weapon.name}</td><td>${count}/${max}</td><td>${weapon.minRange > 1 ? weapon.minRange + '–' : ''}${weapon.maxRange}</td><td>${weapon.accuracy}</td><td>${weapon.penetration}</td><td>${weapon.damage}</td></tr>`)
    .join('');
  const abilityRu: Record<string, string> = { breakthrough: 'Прорыв', disengage: 'Выход из боя', indirectFire: 'Непрямой огонь', deploy: 'Развёртывание', noReturnFire: 'Без ответного огня' };
  const slot = slots.find((s) => s.id === u.owner);
  let html = `<h3>${own ? (mine(u) ? 'Ваш батальон' : 'Союзник: ' + (slot?.player ?? slot?.name)) : 'Противник'}</h3>
    <h2>${label(u.id)}</h2>
    <div class="muted">${t.name}${slot && own ? ' · ' + slot.name : ''}</div>
    <div class="hpbar"><div style="width:${(100 * u.hp) / t.hp}%"></div></div><div class="muted">HP ${u.hp} / ${t.hp}</div>
    <div class="stats">
      <div class="stat"><b>${t.mp}</b><span>ОД (${{ foot: 'пеший', wheeled: 'колёсный', tracked: 'гусеничный' }[t.moveType]})</span></div>
      <div class="stat"><b>${t.armor || '—'}</b><span>броня</span></div>
      <div class="stat"><b>${t.defence}</b><span>защита</span></div>
      <div class="stat"><b>${t.damageCap}</b><span>damage cap</span></div>
      <div class="stat"><b>${t.vision}</b><span>обзор</span></div>
      <div class="stat"><b>${{ plain: 'равнина', forest: 'лес', hills: 'холмы', water: 'вода' }[view.map.tiles[hexKey(u.pos)]]} ${unitsAt(hexKey(u.pos)).filter((x) => x.side === u.side).length}/${stackLimit(view.map, u.pos)}</b><span>местность · в гексе</span></div>
    </div>
    <table class="weapons"><tr><th>Оружие</th><th>шт.</th><th>дальн.</th><th>точн.</th><th>проб.</th><th>урон</th></tr>${weapons}</table>
    ${t.abilities.map((a) => `<span class="abil">${abilityRu[a]}</span>`).join('')}`;

  if (own) {
    const o = view.orders[u.id];
    const cancel = o && mine(u) && canIssue() ? ' <button class="x" data-act="clear" title="Отменить приказ (Del), юнит останется в обороне">✕</button>' : '';
    html += `<div class="order-line">Приказ: <b>${orderText(o)}</b>${cancel}</div>`;
    if (mine(u)) {
      // Attack preview when hovering an enemy
      const hovered = hoverKey ? topUnitAt(hoverKey) : undefined;
      if (hovered && hovered.side !== u.side) {
        const inRange = weaponsInRange(u, hexDistance(u.pos, hovered.pos)).length > 0;
        html += inRange
          ? `<div class="preview">Атака по «${label(hovered.id)}»: ожидаемый урон ≈ <b>${expectedDamage(u, hovered, view.map, false).toFixed(1)}</b> HP за ход</div>`
          : `<div class="preview">«${label(hovered.id)}» вне досягаемости (${hexDistance(u.pos, hovered.pos)} гекс.)</div>`;
      }
    }
  }
  html += unitHistoryHtml(u.id);
  el.innerHTML = html;
  el.querySelector('[data-act=clear]')?.addEventListener('click', () => issue(u, null));
  const det = el.querySelector('details');
  det?.addEventListener('toggle', () => { historyOpen = det.open; });
}

function renderUnitList() {
  if (!view) return;
  const own = view.units.filter((u) => u.side === view!.side);
  $('unit-list').innerHTML = own
    .map((u) => {
      const o = view!.orders[u.id];
      const t = unitType(u);
      return `<div class="unit-row ${u.id === selectedId ? 'sel' : ''} ${mine(u) ? '' : 'locked'}" data-id="${u.id}">
        <span class="nm">${label(u.id)}</span><span class="muted">${u.hp}/${t.hp}</span>
        <span class="ord ${o ? 'has' : ''}">${o ? '✓ ' + orderText(o).split(':')[0] : 'оборона'}</span></div>`;
    })
    .join('');
  $('unit-list').querySelectorAll<HTMLElement>('.unit-row').forEach((row) =>
    row.addEventListener('click', () => { selectUnit(row.dataset.id!); render(); }),
  );
}

function renderLog() {
  const el = $('log');
  const rec = lastRecord();
  $('replay-btn').hidden = !rec || !!replay;
  if (!rec) { el.innerHTML = '<div class="muted">Пока ходов не было.</div>'; return; }
  if (replay) { el.innerHTML = '<div class="muted">Идёт повтор хода…</div>'; return; }
  if (!rec.events.length) { el.innerHTML = '<div class="muted">Ничего не произошло.</div>'; return; }
  const ownSide = (id: string) => knownUnits.get(id)?.side === view?.side;
  el.innerHTML = rec.events
    .map((e) => {
      switch (e.type) {
        case 'move': return `<div>${label(e.unitId)}: движение на ${e.path.length} гекс.</div>`;
        case 'moveBlocked': return `<div class="muted">${label(e.unitId)}: движение остановлено, ${BLOCK_RU[e.reason]}</div>`;
        case 'attack': return `<div class="${ownSide(e.attackerId) ? 'good' : 'bad'}">${label(e.attackerId)} → ${label(e.targetId)}${e.returnFire ? ' (ответный огонь)' : ''}: ${e.shots} выстр., ${e.hits} попад., ${e.saved} отбито бронёй, урон <b>${e.damage}</b></div>`;
        case 'attackFailed': return `<div class="muted">${label(e.attackerId)}: атака сорвана, ${FAIL_RU[e.reason]}</div>`;
        case 'destroyed': return `<div class="${ownSide(e.unitId) ? 'bad' : 'good'}"><b>${label(e.unitId)}: уничтожен</b></div>`;
      }
    })
    .join('');
}

function renderTopbar() {
  if (!view) return;
  $('turn').textContent = `· ход ${view.turn}`;
  $('slots').innerHTML = slots
    .map((s) => `<span class="chip ${s.id === mySlot ? 'me' : ''} ${s.ready ? 'ready' : ''}">${s.name}: ${s.player ?? 'свободно'}${s.ready ? ' ✓' : ''}</span>`)
    .join('');
  const btn = $<HTMLButtonElement>('ready');
  btn.disabled = !mySlot || view.status !== 'orders';
  btn.textContent = myReady() ? 'Ждём остальных… (отменить)' : 'Завершить приказы';
  btn.classList.toggle('waiting', myReady());
  const sel = selected();
  $('hint').textContent = !mySlot ? 'Все места заняты: вы наблюдатель.' : myReady() ? 'Приказы отправлены. Ход выполнится, когда все будут готовы.' : sel && mine(sel) ? 'ЛКМ по гексу — движение, по врагу — атака, без приказа юнит в обороне, Del — отменить приказ, Esc — снять выбор. ПКМ — меню гекса, перетаскивание ПКМ — карта, колесо — масштаб' : 'ЛКМ — выбрать, ПКМ — меню гекса, перетаскивание ПКМ — карта, колесо — масштаб';
  const ov = $('overlay');
  ov.hidden = view.status === 'orders';
  if (view.status !== 'orders') ov.innerHTML = `<div class="box"><h1>${view.status === 'won' ? 'Победа!' : 'Поражение'}</h1><button class="primary" id="again">Новый бой</button></div>`;
  document.getElementById('again')?.addEventListener('click', () => link.send({ t: 'restart' }));
}

$('ready').addEventListener('click', () => link.send({ t: 'ready', ready: !myReady() }));
// Two-click confirmation (browser confirm() is blocked in some embeds).
let restartArmed = 0;
$('restart').addEventListener('click', () => {
  const btn = $('restart');
  if (Date.now() - restartArmed < 3000) {
    restartArmed = 0;
    btn.textContent = 'Новый бой';
    link.send({ t: 'restart' });
  } else {
    restartArmed = Date.now();
    btn.textContent = 'Точно? Нажмите ещё раз';
    setTimeout(() => { if (restartArmed && Date.now() - restartArmed >= 3000) { restartArmed = 0; btn.textContent = 'Новый бой'; } }, 3100);
  }
});

// ---------- Turn replay ----------
// The server sends the resolved turn as an event log; the client only plays it back, one event at a time.
interface Replay {
  units: Map<string, Unit>;
  /** Pixel positions overriding hex positions (units in motion). */
  at: Map<string, { x: number; y: number }>;
  opacity: Map<string, number>;
  /** Extra SVG drawn on top of units for the current frame (lines, damage numbers). */
  fx: string;
  raf: number;
}
interface Step { dur: number; caption: string; frame?: (t: number) => void; end?: () => void }

const lerp = (a: { x: number; y: number }, b: { x: number; y: number }, t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

function floater(p: { x: number; y: number }, text: string, cls: string, t: number, dy = 0) {
  const op = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
  return `<text class="fl ${cls}" x="${p.x.toFixed(1)}" y="${(p.y - 26 + dy - 16 * t).toFixed(1)}" opacity="${op.toFixed(2)}">${text}</text>`;
}

function startReplay(rec: TurnRecord) {
  stopReplay();
  const r: Replay = { units: new Map(rec.start.map((u) => [u.id, structuredClone(u)])), at: new Map(), opacity: new Map(), fx: '', raf: 0 };
  const posOf = (id: string) => r.at.get(id) ?? (r.units.get(id) ? hexCenter(r.units.get(id)!.pos) : null);
  const steps: Step[] = [];

  for (const e of rec.events) {
    switch (e.type) {
      case 'move': {
        let prev = e.from;
        for (const h of e.path) {
          const from = prev;
          prev = h;
          steps.push({
            dur: 230, caption: `${label(e.unitId)}: движение`,
            frame: (t) => r.at.set(e.unitId, lerp(hexCenter(from), hexCenter(h), ease(t))),
            end: () => { const u = r.units.get(e.unitId); if (u) u.pos = h; r.at.delete(e.unitId); },
          });
        }
        steps.push({ dur: 150, caption: `${label(e.unitId)}: движение` });
        break;
      }
      case 'moveBlocked':
        steps.push({
          dur: 700, caption: `${label(e.unitId)}: движение остановлено, ${BLOCK_RU[e.reason]}`,
          frame: (t) => { const p = posOf(e.unitId); r.fx = p ? floater(p, 'стоп', 'fl-stop', t) : ''; },
        });
        break;
      case 'attack': {
        let applied = false;
        const own = knownUnits.get(e.attackerId)?.side === view?.side;
        steps.push({
          dur: 1100,
          caption: `${label(e.attackerId)} ${e.returnFire ? 'отвечает огнём по' : '→'} ${label(e.targetId)}: ${e.hits} попад. из ${e.shots}, ${e.saved} отбито бронёй, урон ${e.damage}`,
          frame: (t) => {
            const a = posOf(e.attackerId), b = posOf(e.targetId);
            if (!a || !b) { r.fx = ''; return; }
            let fx = `<line class="fire-line ${own ? 'own' : 'enemy'}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" opacity="${t < 0.8 ? 0.9 : (1 - t) * 4.5}"/>`;
            if (t < 0.35) { const p = lerp(a, b, t / 0.35); fx += `<circle class="shell" cx="${p.x}" cy="${p.y}" r="4"/>`; }
            else {
              const tt = (t - 0.35) / 0.65;
              if (!applied) { applied = true; const u = r.units.get(e.targetId); if (u) u.hp = Math.max(0, u.hp - e.damage); }
              fx += `<circle class="burst" cx="${b.x}" cy="${b.y}" r="${(8 + 18 * tt).toFixed(1)}" opacity="${(1 - tt).toFixed(2)}"/>`;
              fx += floater(b, e.damage > 0 ? `−${e.damage}` : 'мимо', e.damage > 0 ? 'fl-dmg' : 'fl-miss', tt);
              if (e.damage > 0) fx += floater(a, `нанёс ${e.damage}`, 'fl-dealt', tt, -4);
            }
            r.fx = fx;
          },
          end: () => {
            if (!applied) { const u = r.units.get(e.targetId); if (u) u.hp = Math.max(0, u.hp - e.damage); }
            r.fx = '';
          },
        });
        break;
      }
      case 'attackFailed':
        steps.push({
          dur: 700, caption: `${label(e.attackerId)}: атака сорвана, ${FAIL_RU[e.reason]}`,
          frame: (t) => { const p = posOf(e.attackerId); r.fx = p ? floater(p, 'нет цели', 'fl-stop', t) : ''; },
        });
        break;
      case 'destroyed':
        steps.push({
          dur: 900, caption: `${label(e.unitId)}: уничтожен`,
          frame: (t) => { r.opacity.set(e.unitId, 1 - t); const p = posOf(e.unitId); r.fx = p ? floater(p, 'уничтожен', 'fl-dmg', t) : ''; },
          end: () => { r.units.delete(e.unitId); r.fx = ''; },
        });
        break;
    }
  }

  // Keep long turns watchable: speed up so the whole replay takes at most ~25 s.
  const total = steps.reduce((a, s) => a + s.dur, 0);
  const speed = Math.max(1, total / 25000);
  let i = 0;
  let stepStart = performance.now();
  replay = r;
  selectUnit(null);
  $('replay-bar').hidden = false;
  render();
  const tick = (now: number) => {
    if (replay !== r) return;
    while (i < steps.length && now - stepStart >= steps[i].dur / speed) {
      steps[i].frame?.(1);
      steps[i].end?.();
      stepStart += steps[i].dur / speed;
      i++;
    }
    if (i >= steps.length) return stopReplay();
    const step = steps[i];
    step.frame?.(Math.min(1, (now - stepStart) / (step.dur / speed)));
    $('replay-caption').textContent = `Ход ${rec.turn}: ${step.caption}`;
    renderMap();
    r.raf = requestAnimationFrame(tick);
  };
  r.raf = requestAnimationFrame(tick);
}

function stopReplay() {
  if (!replay) return;
  cancelAnimationFrame(replay.raf);
  replay = null;
  $('replay-bar').hidden = true;
  render();
}

$('replay-skip').addEventListener('click', stopReplay);
$('replay-btn').addEventListener('click', () => { const r = lastRecord(); if (r) startReplay(r); });

function render() {
  renderTopbar();
  renderMap();
  renderUnitPanel();
  renderUnitList();
  renderLog();
}
