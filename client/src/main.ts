import {
  UNIT_TYPES, canCommand, validateScenario, currentWeapons, expectedDamage, hexDistance, hexKey, parseHexKey, pathTo,
  reachableHexes, stackLimit, unitType, MOVE_COST, BRIDGE_ASSAULT_PENALTY, RIVER_ASSAULT_PENALTY, RIVER_CROSSING_COST, STACK_LIMIT, TERRAIN_COVER, validateOrder, weaponsInRange,
  canAttack, hasAbility, hasLineOfFire, mustAssault, whyCantStep, stanceOf, HEAVY_ARMOR, describeObjective, heldCount, type Stance,
  type BattleObjective,
  type GameView, type Hex, type Order, type Reachable, type ServerMessage, type SlotStatus, type TurnEvent, type TurnRecord, type Unit,
} from '@wargame/engine';
import { LocalLink, OFFLINE, ServerLink } from './net.ts';
import { edgeSegment, hexCenter, hexCorners, mapPixelSize, symbolSvg } from './hexdraw.ts';

// ---------- Client state (never authoritative: the server decides) ----------
let view: GameView | null = null;
let slots: SlotStatus[] = [];
let mySlot: string | null = null;
let history: TurnRecord[] = [];
const lastRecord = () => history[history.length - 1] as TurnRecord | undefined;
let selectedId: string | null = null;
/** A selected hex (terrain info); mutually exclusive with selectedId. */
let selectedHex: string | null = null;
const selectUnit = (id: string | null) => { selectedId = id; selectedHex = null; sheetFollowSelection(); };
const selectHex = (k: string | null) => { selectedHex = k; selectedId = null; sheetFollowSelection(); };
let hoverKey: string | null = null;
let panX = 0, panY = 0, zoom = 1;
let panMoved = false;
let centred = false;
/** The player hid the victory/defeat banner. */
let resultClosed = false;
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
const playerName = OFFLINE ? 'You' : store.get('wg-name') ?? `Player ${token.slice(0, 4)}`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const svg = document.getElementById('map') as unknown as SVGSVGElement;

const link = new (OFFLINE ? LocalLink : ServerLink)(
  onServerMessage,
  (ok) => {
    const c = $('conn');
    c.textContent = OFFLINE ? 'offline mode: server runs in this tab' : ok ? 'online' : 'no connection to server…';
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
      // A new map (restart with another scenario): fit it to the screen again.
      if (view && (view.map.width !== m.view.map.width || view.map.height !== m.view.map.height || view.name !== m.view.name)) centred = false;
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

// ---------- Device type: phones and tablets get the mobile layout and touch controls ----------
// Automatic: a touch-first device (coarse pointer, no hover) or a narrow screen. Override with ?ui=mobile / ?ui=desktop.
const uiParam = new URLSearchParams(location.search).get('ui');
const detectMobile = () =>
  uiParam === 'mobile' || (uiParam !== 'desktop' && (matchMedia('(pointer: coarse) and (hover: none)').matches || innerWidth < 760));
let isMobile = detectMobile();
document.body.classList.toggle('mobile', isMobile);
addEventListener('resize', () => {
  const m = detectMobile();
  if (m === isMobile) return;
  isMobile = m;
  document.body.classList.toggle('mobile', m);
  centred = false;
  render();
});

// Mobile bottom sheet: tabs "Selected / Battalions / Log"; tapping the open tab folds the sheet.
let sheetTab: 'unit' | 'list' | 'log' = 'list';
let sheetOpen = false;
function applySheet() {
  document.querySelectorAll<HTMLElement>('#side [data-tab]').forEach((el) => {
    const on = el.dataset.tab === sheetTab;
    if (el.tagName === 'BUTTON') el.classList.toggle('active', on && sheetOpen);
    else el.classList.toggle('tab-on', on && sheetOpen);
  });
  $('side').classList.toggle('open', sheetOpen);
}
function sheetFollowSelection() {
  if (!isMobile) return;
  if (selectedId || selectedHex) { sheetTab = 'unit'; sheetOpen = true; }
  else if (sheetTab === 'unit') sheetOpen = false;
  applySheet();
}
document.getElementById('sheet-tabs')!.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('button[data-tab]');
  if (!b) return;
  const tab = b.dataset.tab as typeof sheetTab;
  sheetOpen = !(sheetOpen && sheetTab === tab);
  sheetTab = tab;
  applySheet();
});
applySheet();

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
  if (!u) return 'unknown unit';
  return `${UNIT_TYPES[u.type].name} ${id.replace(/^\D+/, '#')}`;
};

let reachCache: { id: string; turn: number; r: Reachable } | null = null;
const reachFor = (u: Unit): Reachable => {
  if (!view) throw new Error('no view');
  if (reachCache?.id !== u.id || reachCache.turn !== view.turn) reachCache = { id: u.id, turn: view.turn, r: reachableHexes(view.map, view.units, u) };
  return reachCache.r;
};
const targetsFor = (u: Unit) => view!.units.filter((t) => t.side !== u.side && canAttack(u, t) && hasLineOfFire(view!.map, u, t));
/** Assault is the only way to attack: melee units, or a target reachable only by melee weapons. */
const assaultOnly = (u: Unit, t: Unit) => mustAssault(u) || weaponsInRange(u, hexDistance(u.pos, t.pos)).length === 0;
/** Both fire and assault are possible: the order gets an "Assault" option. */
const assaultOptional = (u: Unit, t: Unit) => hexDistance(u.pos, t.pos) === 1 && !assaultOnly(u, t) && !hasAbility(u, 'cantAssault');
const attackOrder = (targetId: string, assault: boolean): Order => (assault ? { kind: 'attack', targetId, assault: true } : { kind: 'attack', targetId });

/** Expected outcome of an attack, as a range: the low end if the target defends (no order), the high end if it does not. */
function attackForecast(u: Unit, t: Unit, assault: boolean) {
  const m = view!.map;
  const dealt = [expectedDamage(u, t, m, true, assault), expectedDamage(u, t, m, false, assault)];
  // Return fire: an assault always draws it (melee weapons included); ordinary fire only if the target can shoot back.
  const noRet = hasAbility(u, 'noReturnFire') || hasAbility(t, 'noReturnFire');
  const taken = noRet ? 0 : assault ? expectedDamage(t, u, m, false, false, true) : expectedDamage(t, u, m, false);
  const rng = ([a, b]: number[]) => (Math.abs(a - b) < 0.05 ? b.toFixed(1) : `${a.toFixed(1)}–${b.toFixed(1)}`);
  return { dealt: rng(dealt), taken: taken.toFixed(1), returnNote: assault ? 'before your attack' : 'at the same time' };
}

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
    // On a phone the whole map would be too small to tap: keep hexes large and start at the players' (west) side.
    if (isMobile) zoom = Math.max(zoom, 0.6);
    panX = Math.max(10, (r.width - w * zoom) / 2);
    panY = isMobile ? 34 : Math.max(30, (r.height - h * zoom) / 2);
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
  }
  html += riversSvg();
  for (const k of Object.keys(view.map.tiles)) {
    const hex = parseHexKey(k);
    if (!visible.has(k)) html += `<polygon class="fog" points="${hexCorners(hex)}"/>`;
    if (reach?.cost.has(k)) html += `<polygon class="reach" points="${hexCorners(hex)}"/>`;
    if (k === selectedHex) html += `<polygon class="hex-selected" points="${hexCorners(hex)}"/>`;
  }
  html += objectivesSvg();

  // Trails of last turn's movement
  if (!replay) for (const e of lastRecord()?.events ?? []) if (e.type === 'move') html += polyline([e.from, ...e.path], 'trail');

  // Existing orders of our side
  for (const [id, order] of replay ? [] : Object.entries(view.orders)) {
    const u = unitById(id);
    if (!u) continue;
    if (order.kind === 'move') html += polyline([u.pos, ...order.path], 'order-move', 'arrow-move');
    if (order.kind === 'attack') {
      const t = unitById(order.targetId);
      if (t) html += polyline([u.pos, t.pos], order.assault ? 'order-attack order-assault' : 'order-attack', 'arrow-attack', true);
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

// ---------- Forces: each player force gets its own tint of the players' counter colour ----------
const FORCE_TINTS = ['#c9dcf5', '#cdebc6', '#f1e3a6', '#dccff4', '#bfe9e4', '#f4d2b5', '#e9c9e6', '#d9dde3'];
const forceTint = (slotId: string | null) => {
  const i = view?.slots.findIndex((s) => s.id === slotId) ?? -1;
  return FORCE_TINTS[(i < 0 ? 0 : i) % FORCE_TINTS.length];
};
const forceDot = (slotId: string | null) => `<span class="force-dot" style="background:${forceTint(slotId)}"></span>`;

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
  s += `<rect class="body" x="-22" y="-18" width="44" height="34" rx="4"${u.side === 'players' ? ` style="fill:${forceTint(u.owner)}"` : ''}/>`;
  s += `<g transform="translate(0,-6)">${symbolSvg(t.symbol)}</g>`;
  s += `<text class="lbl" y="11">${t.short}</text>`;
  s += `<rect x="-20" y="12.5" width="40" height="3" fill="#3a1d1d"/><rect x="-20" y="12.5" width="${(40 * hpFrac).toFixed(1)}" height="3" fill="${hpColor}"/>`;
  if (!order && !replay && u.side === view!.side) s += '<path class="order-badge" transform="translate(16,-17)" d="M0,-6 L6,-3 L5,4 L0,8 L-5,4 L-6,-3 Z"/>';
  else if (order) s += '<circle class="order-badge" cx="18" cy="-15" r="4"/>';
  return s + '</g>';
}

/** Objective hexes: a dashed outline and a flag (gold = hold, blue = protect; grey once failed). */
function objectivesSvg() {
  let s = '';
  for (const o of view!.victory.objectives) {
    if (o.kind !== 'hold' && o.kind !== 'protect') continue;
    const cls = `obj obj-${o.kind} obj-${o.status}`;
    for (const h of o.hexes) {
      const { x, y } = hexCenter(h);
      s += `<g class="${cls}" pointer-events="none"><polygon class="obj-outline" points="${hexCorners(h)}"/>` +
        `<path class="obj-pole" d="M${x + 12},${y - 4} v-22"/><path class="obj-flag" d="M${x + 12},${y - 26} h12 l-4,5 l4,5 h-12 z"/></g>`;
    }
  }
  return s;
}

const OBJ_MARK: Record<BattleObjective['status'], string> = { pending: '○', met: '✓', failed: '✗' };

/** Objectives list (Battalions tab / side panel): text, status and current progress. */
function renderObjectives() {
  if (!view) return;
  const v = view.victory;
  const rows = v.objectives.map((o) => {
    let progress = '';
    if (o.status === 'pending' && o.kind === 'hold') progress = ` <span class="muted">· held ${heldCount(o, view!.units)}/${o.count}</span>`;
    if (o.status === 'pending' && o.kind === 'destroyAll') {
      const seen = view!.units.filter((u) => u.side !== view!.side).length;
      progress = seen ? ` <span class="muted">· ${seen} in sight</span>` : '';
    }
    return `<div class="obj-row obj-${o.status}"><span class="mark">${OBJ_MARK[o.status]}</span><span>${describeObjective(o, v.turnLimit)}${progress}</span></div>`;
  });
  const left = v.turnLimit !== undefined && view.status === 'orders'
    ? `<div class="muted obj-turns">Turn ${view.turn} of ${v.turnLimit}${view.turn === v.turnLimit ? ': last turn' : ''}</div>` : '';
  $('objectives').innerHTML = rows.join('') + left;
}

function riversSvg() {
  const m = view!.map;
  let s = '';
  for (const e of m.rivers) {
    const [a, b] = e.split('|').map(parseHexKey);
    const seg = edgeSegment(a, b);
    if (seg) s += `<line class="river" x1="${seg[0].x.toFixed(1)}" y1="${seg[0].y.toFixed(1)}" x2="${seg[1].x.toFixed(1)}" y2="${seg[1].y.toFixed(1)}"/>`;
  }
  for (const e of m.bridges) {
    const [a, b] = e.split('|').map(parseHexKey);
    const ca = hexCenter(a), cb = hexCenter(b);
    const mx = (ca.x + cb.x) / 2, my = (ca.y + cb.y) / 2;
    const len = Math.hypot(cb.x - ca.x, cb.y - ca.y);
    const dx = ((cb.x - ca.x) / len) * 15, dy = ((cb.y - ca.y) / len) * 15;
    s += `<line class="bridge" x1="${(mx - dx).toFixed(1)}" y1="${(my - dy).toFixed(1)}" x2="${(mx + dx).toFixed(1)}" y2="${(my + dy).toFixed(1)}"/>`;
    s += `<line class="bridge-deck" x1="${(mx - dx).toFixed(1)}" y1="${(my - dy).toFixed(1)}" x2="${(mx + dx).toFixed(1)}" y2="${(my + dy).toFixed(1)}"/>`;
  }
  return s;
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
    const enemies = here.filter((u) => u.side !== sel.side && canAttack(sel, u) && hasLineOfFire(view!.map, sel, u));
    if (enemies.length) {
      // In an enemy stack, aim at the target we expect to hurt most.
      const dmg = (t: Unit) => expectedDamage(sel, t, view!.map, false, assaultOnly(sel, t));
      enemies.sort((a, b) => dmg(b) - dmg(a));
      const t = enemies[0];
      return issue(sel, attackOrder(t.id, assaultOnly(sel, t)));
    }
    if (k !== hexKey(sel.pos) && reachFor(sel).cost.has(k)) return issue(sel, { kind: 'move', path: [parseHexKey(k)] });
    // An adjacent hex the unit can't enter: say why (river, zone of control, MP…), keep the unit selected.
    // (Only for an empty hex: a click on a hex with units still selects them.)
    const why = here.length ? null : whyCantStep(view.map, view.units, sel, parseHexKey(k));
    if (why) return toast(why);
  }
  // No order possible here: select something in this hex instead.
  // Repeated clicks cycle through the hex's units and then the hex itself; a click on the selected empty hex clears it.
  // Selection priority in a stack: own units without an order, then own units with one, then the rest.
  const rank = (u: Unit) => (mine(u) ? (view!.orders[u.id] ? 1 : 0) : 2);
  here.sort((a, b) => rank(a) - rank(b));
  if (!here.length) selectHex(selectedHex === k ? null : k);
  else if (selectedHex === k) selectUnit(here[0].id);
  else {
    const i = here.findIndex((u) => u.id === selectedId);
    if (i < 0) selectUnit(here[0].id);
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
const TERRAIN_NAME: Record<string, string> = { plain: 'plain', forest: 'forest', hills: 'hills', water: 'water' };
const menu = document.createElement('div');
menu.id = 'hex-menu';
menu.hidden = true;
document.body.appendChild(menu);
function closeMenu() { menu.hidden = true; }
function openMenu(k: string, x: number, y: number) {
  if (!view) return;
  const here = unitsAt(k);
  const items = [
    `<button data-hex="${k}"><span class="mi-kind">Hex</span>${TERRAIN_NAME[view.map.tiles[k]]}</button>`,
    ...here.map((u) => `<button data-unit="${u.id}" class="${u.side === view!.side ? 'own' : 'enemy'}"><span class="mi-kind">${u.side === view!.side ? 'Own' : 'Enemy'}</span>${label(u.id)} <span class="muted">${u.hp}/${unitType(u).hp}</span></button>`),
  ];
  menu.innerHTML = items.join('');
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, innerHeight - r.height - 8)}px`;
}
const HELP: Record<string, string> = {
  contact: `<div class="info"><b>Stop on contact</b>
  <ul>
    <li>The unit stops as soon as an enemy it didn't see at the start of the turn comes into its sight.</li>
    <li>It keeps the part of the move already made.</li>
  </ul></div>`,
  returnFire: `<div class="info"><b>Return fire</b> <span class="muted">(standing order, kept every turn)</span>
  <ul>
    <li>Whom the unit fires back at when attacked: anyone, only light targets (armor below ${HEAVY_ARMOR}, soft included), only heavy ones, or never.</li>
  </ul></div>`,
  retreat: `<div class="info"><b>Retreat on losses</b> <span class="muted">(standing order, kept every turn)</span>
  <ul>
    <li>If the unit takes losses and its HP falls to this level, it falls back one hex away from the enemy at the end of the turn.</li>
    <li>Off: the unit holds its ground.</li>
  </ul></div>`,
};
const RF_LABEL: Record<Stance['returnFire'], string> = { any: 'Any targets', light: 'Light armor only', heavy: 'Heavy armor only', never: 'Never' };

function setStance(u: Unit, patch: Partial<Stance>) {
  u.stance = { ...stanceOf(u), ...patch }; // optimistic; the server echoes the real state
  link.send({ t: 'stance', unitId: u.id, stance: u.stance });
}

function setStopOnContact(u: Unit, on: boolean) {
  const o = view?.orders[u.id];
  if (o?.kind !== 'move') return;
  const keep = selectedId;
  issue(u, on ? { kind: 'move', path: o.path, stopOnContact: true } : { kind: 'move', path: o.path });
  if (keep === u.id) selectUnit(u.id);
  render();
}

const ASSAULT_HELP = `<div class="info"><b>Assault</b>
  <ul>
    <li>Both sides use their melee weapons.</li>
    <li>The defender fires first; the attacker takes those losses, then attacks.</li>
    <li>If the hex is cleared, the attacker moves into it.</li>
  </ul></div>`;

/** A small info popup (reuses the hex menu box). */
function openInfo(html: string, x: number, y: number) {
  menu.innerHTML = html;
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - r.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - r.height - 8))}px`;
}

function setAssault(u: Unit, assault: boolean) {
  const o = view?.orders[u.id];
  if (o?.kind !== 'attack') return;
  const keep = selectedId;
  issue(u, attackOrder(o.targetId, assault));
  if (keep === u.id) selectUnit(u.id); // toggled from the unit panel: keep the unit selected
  render();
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
document.addEventListener('mousedown', (e) => { if (e.button === 0) closeMenuIfOutside(e.target as Node); });
function closeMenuIfOutside(n: Node) { if (!menu.contains(n)) closeMenu(); }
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

// ---------- Touch: one finger drags the map, two fingers pinch-zoom, a long press opens the hex menu ----------
// A tap stays a normal click (the browser sends it), so orders and selection work as with a mouse.
{
  let t1: { x: number; y: number; px: number; py: number; hex: string | null; timer: number } | null = null;
  let pinch: { d: number; zoom: number; wx: number; wy: number } | null = null;
  let longPressed = false;
  const pt = (t: Touch) => { const r = wrap.getBoundingClientRect(); return { x: t.clientX - r.left, y: t.clientY - r.top }; };
  // Touch events keep going to the element the finger first touched, even if the map is redrawn and that
  // hex is no longer in the page. So move/end handlers are attached to that element itself, not to the map box
  // (otherwise dragging that starts on a hex can stop working; only the empty background would pan).
  const bound = new Set<EventTarget>();
  const bind = (t: EventTarget) => {
    if (bound.has(t)) return;
    bound.add(t);
    t.addEventListener('touchmove', move as EventListener, { passive: false });
    t.addEventListener('touchend', end as EventListener, { passive: false });
    t.addEventListener('touchcancel', end as EventListener, { passive: false });
  };
  const unbindAll = () => {
    for (const t of bound) {
      t.removeEventListener('touchmove', move as EventListener);
      t.removeEventListener('touchend', end as EventListener);
      t.removeEventListener('touchcancel', end as EventListener);
    }
    bound.clear();
  };
  wrap.addEventListener('touchstart', (e) => {
    bind(e.target!);
    closeMenuIfOutside(e.target as Node);
    if (e.touches.length === 1) {
      const t = e.touches[0];
      longPressed = false;
      panMoved = false;
      const hex = (e.target as Element).getAttribute('data-hex');
      t1 = {
        x: t.clientX, y: t.clientY, px: panX, py: panY, hex,
        timer: window.setTimeout(() => {
          if (!t1 || panMoved || !t1.hex || replay) return;
          longPressed = true;
          navigator.vibrate?.(15);
          openMenu(t1.hex, t1.x, t1.y);
        }, 500),
      };
    } else if (e.touches.length === 2) {
      if (t1) clearTimeout(t1.timer);
      t1 = null;
      panMoved = true;
      const a = pt(e.touches[0]), b = pt(e.touches[1]);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom, wx: (mx - panX) / zoom, wy: (my - panY) / zoom };
    }
  }, { passive: true });
  const move = (e: TouchEvent) => {
    e.preventDefault();
    if (pinch && e.touches.length >= 2) {
      const a = pt(e.touches[0]), b = pt(e.touches[1]);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      zoom = Math.min(2.5, Math.max(0.3, pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d)));
      panX = mx - pinch.wx * zoom;
      panY = my - pinch.wy * zoom;
      applyPan();
    } else if (t1 && e.touches.length === 1) {
      const t = e.touches[0];
      const dx = t.clientX - t1.x, dy = t.clientY - t1.y;
      if (!panMoved && Math.hypot(dx, dy) > 8) { panMoved = true; clearTimeout(t1.timer); }
      if (panMoved) { panX = t1.px + dx; panY = t1.py + dy; applyPan(); }
    }
  };
  const end = (e: TouchEvent) => {
    if (t1) clearTimeout(t1.timer);
    if (e.touches.length === 0) {
      unbindAll();
      t1 = null;
      pinch = null;
      // A drag, pinch or long press must not turn into a click on the map.
      if (panMoved || longPressed) { e.preventDefault(); setTimeout(() => (panMoved = false), 50); }
    }
  };
}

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
const BLOCK_TEXT = { zoc: 'enemy zone of control', occupied: 'path blocked by the enemy', full: 'hex is full', contact: 'enemy spotted' } as const;
const FAIL_TEXT = { outOfRange: 'target out of range', notVisible: 'target not visible', noLineOfSight: 'no line of sight', targetGone: 'target is gone' } as const;
let historyOpen = false;

/** One line of a unit's history, written from that unit's point of view. */
function historyLine(id: string, e: TurnEvent): string | null {
  switch (e.type) {
    case 'move': return e.unitId === id ? `moved ${e.path.length} hex${e.path.length === 1 ? '' : 'es'}` : null;
    case 'moveBlocked': return e.unitId === id ? `<span class="muted">stopped: ${BLOCK_TEXT[e.reason]}</span>` : null;
    case 'destroyed': return e.unitId === id ? '<b class="bad">destroyed</b>' : null;
    case 'advance': return e.unitId === id ? 'advanced into the captured hex' : null;
    case 'retreat': return e.unitId === id ? '<span class="bad">retreated after losses</span>' : null;
    case 'attackFailed': return e.attackerId === id ? `<span class="muted">attack on ${label(e.targetId)} failed: ${FAIL_TEXT[e.reason]}</span>` : null;
    case 'attack':
      if (e.attackerId === id)
        return `<span class="good">${e.returnFire ? 'return fire at' : e.assault ? 'assaulted' : 'attacked'} ${label(e.targetId)}: dealt <b>${e.damage}</b></span> <span class="muted">(${e.hits}/${e.shots} hits${e.rerolled ? `, ${e.rerolled} rerolled` : ''}, ${e.saved} saved)</span>`;
      if (e.targetId === id)
        return `<span class="bad">took <b>${e.damage}</b> damage from ${label(e.attackerId)}${e.returnFire ? ' (return fire)' : e.assault ? ' (assault)' : ''}</span>`;
      return null;
  }
}

function unitHistoryHtml(id: string): string {
  const turns = history
    .map((r) => ({ turn: r.turn, lines: r.events.map((e) => historyLine(id, e)).filter((x): x is string => !!x) }))
    .filter((t) => t.lines.length)
    .reverse();
  const block = (t: { turn: number; lines: string[] }) => `<div class="hist-turn"><div class="hist-h">Turn ${t.turn}</div>${t.lines.map((l) => `<div>${l}</div>`).join('')}</div>`;
  const last = lastRecord();
  let html = '<h3 class="hist-title">History</h3>';
  if (!last) return html + '<div class="muted">No turns played yet.</div>';
  html += turns[0]?.turn === last.turn ? block(turns[0]) : `<div class="muted">Turn ${last.turn}: nothing happened (held position in defence)</div>`;
  const older = turns.filter((t) => t.turn !== last.turn);
  if (older.length) html += `<details ${historyOpen ? 'open' : ''}><summary>Full history (${older.length} earlier turn${older.length === 1 ? '' : 's'})</summary>${older.map(block).join('')}</details>`;
  return html;
}
function orderText(o: Order | undefined): string {
  if (!o) return 'defend';
  if (o.kind === 'move') return `move ${o.path.length} hex${o.path.length === 1 ? '' : 'es'}`;
  return `${o.assault ? 'assault' : 'attack'}: ${label(o.targetId)}`;
}

function objectiveNote(k: string) {
  const here = view!.victory.objectives.filter((o) => (o.kind === 'hold' || o.kind === 'protect') && o.hexes.some((h) => hexKey(h) === k));
  return here.map((o) => `<div class="obj-note obj-${o.kind}">⚑ ${describeObjective(o, view!.victory.turnLimit)}</div>`).join('');
}

function riverNote(k: string) {
  const m = view!.map;
  const mine = (e: string) => e.split('|').includes(k);
  const r = m.rivers.filter(mine).length, b = m.bridges.filter(mine).length;
  if (!r) return '';
  return `<div class="muted" style="margin-bottom:6px">River on ${r} edge${r > 1 ? 's' : ''}${b ? `, ${b} bridge${b > 1 ? 's' : ''}` : ''}. Crossing costs +${RIVER_CROSSING_COST} MP, vehicles only by bridge; an assault across it gets +${RIVER_ASSAULT_PENALTY} to the defender's resistance (+${BRIDGE_ASSAULT_PENALTY} over a bridge).</div>`;
}

function renderHexPanel(el: HTMLElement, k: string) {
  const terrain = view!.map.tiles[k];
  const h = parseHexKey(k);
  const here = unitsAt(k);
  const seen = view!.visible.includes(k);
  const cost = (n: number) => (Number.isFinite(n) ? String(n) : '—');
  el.innerHTML = `<h3>Hex</h3>
    <h2>${TERRAIN_NAME[terrain][0].toUpperCase() + TERRAIN_NAME[terrain].slice(1)}</h2>
    <div class="muted">Coordinates ${h.q}, ${h.r} · ${seen ? 'in sight' : 'not in sight, enemies may be hidden'}</div>
    <div class="stats">
      <div class="stat"><b>+${TERRAIN_COVER[terrain]}</b><span>cover</span></div>
      <div class="stat"><b>${STACK_LIMIT[terrain]}</b><span>capacity</span></div>
      <div class="stat"><b>${here.filter((u) => u.side === view!.side).length}</b><span>own units here</span></div>
    </div>
    ${riverNote(k)}
    ${objectiveNote(k)}
    ${terrain === 'forest' ? '<div class="muted" style="margin-bottom:6px">Blocks line of sight through it, unless one side is on hills.</div>' : terrain === 'hills' ? '<div class="muted" style="margin-bottom:6px">Blocks line of sight through it. Units here see over forest.</div>' : ''}
    <table class="weapons"><tr><th>Entry cost</th><th>foot</th><th>wheeled</th><th>tracked</th></tr>
      <tr><td>movement points</td><td>${cost(MOVE_COST[terrain].foot)}</td><td>${cost(MOVE_COST[terrain].wheeled)}</td><td>${cost(MOVE_COST[terrain].tracked)}</td></tr></table>
    ${here.length ? '<h3 style="margin-top:10px">Units</h3>' + here.map((u) => `<div class="unit-row" data-id="${u.id}"><span class="nm">${label(u.id)}</span><span class="muted">${u.hp}/${unitType(u).hp}</span></div>`).join('') : ''}`;
  el.querySelectorAll<HTMLElement>('.unit-row').forEach((row) => row.addEventListener('click', () => { selectUnit(row.dataset.id!); render(); }));
}

function renderUnitPanel() {
  const el = $('unit-panel');
  const u = selected();
  if (selectedHex && view) return renderHexPanel(el, selectedHex);
  if (!u || !view) {
    el.innerHTML = '<h3>Battalion</h3><div class="muted">Select one of your battalions on the map. Click a highlighted hex to move, or an enemy in a red ring to attack.</div>';
    return;
  }
  const t = unitType(u);
  const own = u.side === view.side;
  const weapons = currentWeapons(u)
    .map(({ weapon, count, max }) => `<tr><td>${weapon.name}</td><td>${count}/${max}</td><td>${weapon.minRange > 1 ? weapon.minRange + '–' : ''}${weapon.maxRange}</td><td>${weapon.accuracy}</td><td>${weapon.penetration}</td><td>${weapon.damage}</td></tr>`)
    .join('');
  const abilityName: Record<string, string> = { breakthrough: 'Breakthrough', disengage: 'Disengage', indirectFire: 'Indirect Fire', deploy: 'Deploy', noReturnFire: 'No Return Fire', cantCrossRivers: "Can't Cross Rivers", cantAssault: "Can't Use Assault" };
  const slot = slots.find((s) => s.id === u.owner);
  let html = `<h3>${own ? (mine(u) ? 'Your battalion' : 'Ally: ' + (slot?.player ?? slot?.name)) : 'Enemy'}</h3>
    <h2>${label(u.id)}</h2>
    <div class="muted">${t.name}${slot && own ? ' · ' + slot.name : ''}</div>
    <div class="hpbar"><div style="width:${(100 * u.hp) / t.hp}%"></div></div><div class="muted">HP ${u.hp} / ${t.hp}</div>
    <div class="stats">
      <div class="stat"><b>${t.mp}</b><span>MP (${t.moveType})</span></div>
      <div class="stat"><b>${t.armor || '—'}</b><span>armor</span></div>
      <div class="stat"><b>${t.defence}</b><span>defence</span></div>
      <div class="stat"><b>${t.damageCap}</b><span>damage cap</span></div>
      <div class="stat"><b>${t.vision}</b><span>vision</span></div>
      <div class="stat"><b>${TERRAIN_NAME[view.map.tiles[hexKey(u.pos)]]} ${unitsAt(hexKey(u.pos)).filter((x) => x.side === u.side).length}/${stackLimit(view.map, u.pos)}</b><span>terrain · units in hex</span></div>
    </div>
    <table class="weapons"><tr><th>Weapon</th><th>qty</th><th>range</th><th>acc.</th><th>pen.</th><th>dmg</th></tr>${weapons}</table>
    ${t.abilities.map((a) => `<span class="abil">${abilityName[a]}</span>`).join('')}`;

  if (own) {
    const o = view.orders[u.id];
    const cancel = o && mine(u) && canIssue() ? ' <button class="x" data-act="clear" title="Cancel order (Del), the unit will defend">✕</button>' : '';
    html += `<div class="order-line">Order: <b>${orderText(o)}</b>${cancel}</div>`;
    // Current attack order: its forecast and its parameters (Assault) live right here.
    const tgt = o?.kind === 'attack' ? unitById(o.targetId) : undefined;
    if (o?.kind === 'attack' && tgt) {
      const f = attackForecast(u, tgt, !!o.assault);
      html += `<div class="order-sum">Expected: deal ≈ <b>${f.dealt}</b>, take ≈ <b>${f.taken}</b> <span class="muted">${f.returnNote}</span></div>`;
      if (mine(u) && canIssue() && assaultOptional(u, tgt))
        html += `<div class="order-opt"><label><input type="checkbox" data-act="assault" ${o.assault ? 'checked' : ''}> Assault</label><button class="help" data-act="assault-help" title="What does an assault do?">?</button></div>`;
    }
    if (o?.kind === 'move' && mine(u) && canIssue())
      html += `<div class="order-opt"><label><input type="checkbox" data-act="contact" ${o.stopOnContact ? 'checked' : ''}> Stop on contact</label><button class="help" data-help="contact" title="What is this?">?</button></div>`;
    else if (o?.kind === 'move' && o.stopOnContact) html += '<div class="order-sum muted">Stops on contact</div>';
    // Standing orders: not part of the turn order, kept until changed.
    const st = stanceOf(u);
    const editable = mine(u) && canIssue();
    const dis = editable ? '' : 'disabled';
    const retreatLabel = (v: number) => (v ? `HP ≤ ${v}%` : 'Off');
    html += `<div class="standing"><h3>Standing orders</h3>
      <div class="st-row"><span>Return fire</span><select data-act="rf" ${dis}>${(Object.keys(RF_LABEL) as Stance['returnFire'][])
        .map((m) => `<option value="${m}" ${st.returnFire === m ? 'selected' : ''}>${RF_LABEL[m]}</option>`).join('')}</select><button class="help" data-help="returnFire" title="What is this?">?</button></div>
      <div class="st-row"><span>Retreat</span><input type="range" min="0" max="90" step="10" value="${st.retreatAt}" data-act="retreat" ${dis}><b class="st-val">${retreatLabel(st.retreatAt)}</b><button class="help" data-help="retreat" title="What is this?">?</button></div>
    </div>`;
    if (mine(u)) {
      // Attack preview when hovering an enemy: expected damage both ways (target defending – not defending).
      const hovered = hoverKey ? topUnitAt(hoverKey) : undefined;
      if (hovered && hovered.side !== u.side) {
        if (canAttack(u, hovered) && !hasLineOfFire(view.map, u, hovered)) {
          html += `<div class="preview">No line of sight to ${label(hovered.id)}: forest or hills in between</div>`;
        } else if (canAttack(u, hovered)) {
          const line = (assault: boolean) => {
            const f = attackForecast(u, hovered, assault);
            return `<div>${assault ? 'Assault' : 'Fire'}: deal ≈ <b>${f.dealt}</b>, take ≈ <b>${f.taken}</b> <span class="muted">${f.returnNote}</span></div>`;
          };
          html += `<div class="preview"><div class="muted">Attack on ${label(hovered.id)} (low value if it defends):</div>${
            assaultOnly(u, hovered) ? line(true) : line(false) + (assaultOptional(u, hovered) ? line(true) : '')}</div>`;
        } else html += `<div class="preview">${label(hovered.id)} is out of range (${hexDistance(u.pos, hovered.pos)} hexes)</div>`;
      }
    }
  }
  html += unitHistoryHtml(u.id);
  el.innerHTML = html;
  el.querySelector('[data-act=clear]')?.addEventListener('click', () => issue(u, null));
  el.querySelector<HTMLElement>('[data-act=assault-help]')?.addEventListener('click', (ev) => {
    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    openInfo(ASSAULT_HELP, r.left, r.bottom + 6);
  });
  el.querySelector<HTMLInputElement>('[data-act=assault]')?.addEventListener('change', (ev) => setAssault(u, (ev.target as HTMLInputElement).checked));
  el.querySelector<HTMLInputElement>('[data-act=contact]')?.addEventListener('change', (ev) => setStopOnContact(u, (ev.target as HTMLInputElement).checked));
  el.querySelectorAll<HTMLElement>('[data-help]').forEach((b) => b.addEventListener('click', () => {
    const r = b.getBoundingClientRect();
    openInfo(HELP[b.dataset.help!], r.left, r.bottom + 6);
  }));
  el.querySelector<HTMLSelectElement>('[data-act=rf]')?.addEventListener('change', (ev) => setStance(u, { returnFire: (ev.target as HTMLSelectElement).value as Stance['returnFire'] }));
  const slider = el.querySelector<HTMLInputElement>('[data-act=retreat]');
  // Update the label while dragging; send only on release (a re-render mid-drag would drop the slider).
  slider?.addEventListener('input', () => { el.querySelector('.st-val')!.textContent = +slider.value ? `HP ≤ ${slider.value}%` : 'Off'; });
  slider?.addEventListener('change', () => setStance(u, { retreatAt: +slider.value }));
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
        <span class="nm">${forceDot(u.owner)}${label(u.id)}</span><span class="muted">${u.hp}/${t.hp}</span>
        <span class="ord ${o ? 'has' : ''}">${o ? '✓ ' + orderText(o).split(':')[0] : 'defend'}</span></div>`;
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
  if (!rec) { el.innerHTML = '<div class="muted">No turns played yet.</div>'; return; }
  if (replay) { el.innerHTML = '<div class="muted">Replaying the turn…</div>'; return; }
  if (!rec.events.length) { el.innerHTML = '<div class="muted">Nothing happened.</div>'; return; }
  const ownSide = (id: string) => knownUnits.get(id)?.side === view?.side;
  el.innerHTML = rec.events
    .map((e) => {
      switch (e.type) {
        case 'move': return `<div>${label(e.unitId)}: moved ${e.path.length} hex${e.path.length === 1 ? '' : 'es'}</div>`;
        case 'moveBlocked': return `<div class="muted">${label(e.unitId)}: stopped, ${BLOCK_TEXT[e.reason]}</div>`;
        case 'attack': return `<div class="${ownSide(e.attackerId) ? 'good' : 'bad'}">${label(e.attackerId)} ${e.assault ? 'assaults' : '→'} ${label(e.targetId)}${e.returnFire ? ' (return fire)' : ''}: ${e.shots} shots, ${e.hits} hits${e.rerolled ? ` (${e.rerolled} misses rerolled)` : ''}, ${e.saved} saved by armor, damage <b>${e.damage}</b></div>`;
        case 'advance': return `<div>${label(e.unitId)}: advanced into the captured hex</div>`;
        case 'retreat': return `<div class="${ownSide(e.unitId) ? 'bad' : 'good'}">${label(e.unitId)}: retreated after losses</div>`;
        case 'attackFailed': return `<div class="muted">${label(e.attackerId)}: attack failed, ${FAIL_TEXT[e.reason]}</div>`;
        case 'destroyed': return `<div class="${ownSide(e.unitId) ? 'bad' : 'good'}"><b>${label(e.unitId)}: destroyed</b></div>`;
      }
    })
    .join('');
}

function renderTopbar() {
  if (!view) return;
  const limit = view.victory.turnLimit ? ` / ${view.victory.turnLimit}` : '';
  $('turn').textContent = isMobile ? `Turn ${view.turn}${limit}` : `· turn ${view.turn}${limit}`;
  $('slots').innerHTML = slots
    .map((s) => {
      const free = !s.player;
      return `<span class="chip ${s.id === mySlot ? 'me' : ''} ${s.ready ? 'ready' : ''} ${free ? 'free' : ''}" ${free ? `data-force="${s.id}" title="Take this force"` : ''}>${forceDot(s.id)}${s.name}: ${s.player ?? 'free'}${s.ready ? ' ✓' : ''}</span>`;
    })
    .join('');
  document.title = `Wargame: ${view.name}`;
  $('battle-name').textContent = view.name;
  renderForces();
  const btn = $<HTMLButtonElement>('ready');
  btn.disabled = !mySlot || view.status !== 'orders';
  btn.textContent = myReady() ? (isMobile ? 'Waiting… (cancel)' : 'Waiting for others… (cancel)') : 'End orders';
  btn.classList.toggle('waiting', myReady());
  const sel = selected();
  $('hint').textContent = isMobile
    ? (!mySlot ? 'Spectator' : myReady() ? 'Orders sent. Waiting for others.' : sel && mine(sel) ? 'Tap a hex to move, an enemy to attack. Long press: hex menu' : 'Tap: select. Long press: hex menu. Drag: pan, pinch: zoom')
    : !mySlot ? 'All seats are taken: you are a spectator.' : myReady() ? 'Orders sent. The turn runs when everyone is ready.' : sel && mine(sel) ? 'Left click a hex to move, an enemy to attack; no order = defend. Del cancels the order, Esc deselects. Right click: hex menu, right drag: pan, wheel: zoom' : 'Left click: select. Right click: hex menu, right drag: pan, wheel: zoom';
  const ov = $('overlay');
  // The result is a small banner, not a modal: the battlefield stays visible and can still be inspected.
  if (view.status === 'orders') resultClosed = false;
  ov.hidden = view.status === 'orders' || resultClosed || !!replay;
  if (!ov.hidden) {
    ov.innerHTML = `<div class="box"><button class="x" id="result-close" title="Hide">✕</button><h1>${view.status === 'won' ? 'Victory!' : 'Defeat'}</h1>${view.victory.reason ? `<p class="reason">${view.victory.reason}</p>` : ''}<button class="primary" id="again">New battle</button></div>`;
    document.getElementById('again')!.addEventListener('click', () => link.send({ t: 'restart' }));
    document.getElementById('result-close')!.addEventListener('click', () => { resultClosed = true; renderTopbar(); });
  }
}

/** Forces block in the Battalions tab (mobile, where the top bar has no room for the force chips). */
function renderForces() {
  $('forces').innerHTML = slots
    .map((s) => `<div class="force-row ${s.id === mySlot ? 'me' : ''}">${forceDot(s.id)}<span class="nm">${s.name}</span>
      <span class="muted">${s.id === mySlot ? 'you' : s.player ?? 'free'}${s.ready ? ' ✓' : ''}</span>
      ${!s.player ? `<button data-force="${s.id}">Take</button>` : ''}</div>`)
    .join('');
}
// Taking a free force: a chip in the top bar or a button in the Forces block.
document.addEventListener('click', (e) => {
  const el = (e.target as Element).closest<HTMLElement>('[data-force]');
  if (el) link.send({ t: 'takeForce', force: el.dataset.force! });
});

// Load a scenario file (*.wgmap.json) and restart the battle on it. The server checks it again.
$('load-map').addEventListener('click', () => $<HTMLInputElement>('map-file').click());
$<HTMLInputElement>('map-file').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  let json: unknown;
  try {
    json = JSON.parse(await file.text());
  } catch {
    return toast(`${file.name}: not a JSON file`);
  }
  const res = validateScenario(json);
  if (!res.ok) return toast(`${file.name}: ${res.errors.slice(0, 3).join('; ')}${res.errors.length > 3 ? ` (+${res.errors.length - 3} more)` : ''}`);
  link.send({ t: 'restart', scenario: res.scenario });
});

$('ready').addEventListener('click', () => link.send({ t: 'ready', ready: !myReady() }));
// Two-click confirmation (browser confirm() is blocked in some embeds).
let restartArmed = 0;
$('restart').addEventListener('click', () => {
  const btn = $('restart');
  if (Date.now() - restartArmed < 3000) {
    restartArmed = 0;
    btn.textContent = 'New battle';
    link.send({ t: 'restart' });
  } else {
    restartArmed = Date.now();
    btn.textContent = 'Sure? Click again';
    setTimeout(() => { if (restartArmed && Date.now() - restartArmed >= 3000) { restartArmed = 0; btn.textContent = 'New battle'; } }, 3100);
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
            dur: 230, caption: `${label(e.unitId)}: moving`,
            frame: (t) => r.at.set(e.unitId, lerp(hexCenter(from), hexCenter(h), ease(t))),
            end: () => { const u = r.units.get(e.unitId); if (u) u.pos = h; r.at.delete(e.unitId); },
          });
        }
        steps.push({ dur: 150, caption: `${label(e.unitId)}: moving` });
        break;
      }
      case 'moveBlocked':
        steps.push({
          dur: 700, caption: `${label(e.unitId)}: stopped, ${BLOCK_TEXT[e.reason]}`,
          frame: (t) => { const p = posOf(e.unitId); r.fx = p ? floater(p, 'stop', 'fl-stop', t) : ''; },
        });
        break;
      case 'advance':
      case 'retreat': {
        steps.push({
          dur: 400, caption: `${label(e.unitId)}: ${e.type === 'advance' ? 'advances into the captured hex' : 'retreats after losses'}`,
          frame: (t) => r.at.set(e.unitId, lerp(hexCenter(e.from), hexCenter(e.to), ease(t))),
          end: () => { const u = r.units.get(e.unitId); if (u) u.pos = e.to; r.at.delete(e.unitId); },
        });
        break;
      }
      case 'attack': {
        let applied = false;
        const own = knownUnits.get(e.attackerId)?.side === view?.side;
        const verb = e.returnFire ? 'returns fire at' : e.assault ? 'assaults' : '→';
        steps.push({
          dur: e.assault ? 1300 : 1100,
          caption: `${label(e.attackerId)} ${verb} ${label(e.targetId)}: ${e.hits} of ${e.shots} hit${e.rerolled ? ` (${e.rerolled} misses rerolled)` : ''}, ${e.saved} saved by armor, damage ${e.damage}`,
          frame: (t) => {
            const home = r.units.get(e.attackerId) ? hexCenter(r.units.get(e.attackerId)!.pos) : null;
            if (e.assault && home) {
              // Assault: the attacker lunges into the target hex and falls back.
              const b0 = posOf(e.targetId);
              if (b0) r.at.set(e.attackerId, lerp(home, b0, 0.55 * Math.sin(Math.PI * Math.min(1, t / 0.7))));
              if (t >= 1) r.at.delete(e.attackerId);
            }
            const a = posOf(e.attackerId), b = posOf(e.targetId);
            if (!a || !b) { r.fx = ''; return; }
            let fx = `<line class="fire-line ${own ? 'own' : 'enemy'}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" opacity="${t < 0.8 ? 0.9 : (1 - t) * 4.5}"/>`;
            if (t < 0.35) { const p = lerp(a, b, t / 0.35); fx += `<circle class="shell" cx="${p.x}" cy="${p.y}" r="4"/>`; }
            else {
              const tt = (t - 0.35) / 0.65;
              if (!applied) { applied = true; const u = r.units.get(e.targetId); if (u) u.hp = Math.max(0, u.hp - e.damage); }
              fx += `<circle class="burst" cx="${b.x}" cy="${b.y}" r="${(8 + 18 * tt).toFixed(1)}" opacity="${(1 - tt).toFixed(2)}"/>`;
              fx += floater(b, e.damage > 0 ? `−${e.damage}` : 'miss', e.damage > 0 ? 'fl-dmg' : 'fl-miss', tt);
              if (e.damage > 0) fx += floater(a, `dealt ${e.damage}`, 'fl-dealt', tt, -4);
            }
            r.fx = fx;
          },
          end: () => {
            if (!applied) { const u = r.units.get(e.targetId); if (u) u.hp = Math.max(0, u.hp - e.damage); }
            if (e.assault) r.at.delete(e.attackerId);
            r.fx = '';
          },
        });
        break;
      }
      case 'attackFailed':
        steps.push({
          dur: 700, caption: `${label(e.attackerId)}: attack failed, ${FAIL_TEXT[e.reason]}`,
          frame: (t) => { const p = posOf(e.attackerId); r.fx = p ? floater(p, 'no target', 'fl-stop', t) : ''; },
        });
        break;
      case 'destroyed':
        steps.push({
          dur: 900, caption: `${label(e.unitId)}: destroyed`,
          frame: (t) => { r.opacity.set(e.unitId, 1 - t); const p = posOf(e.unitId); r.fx = p ? floater(p, 'destroyed', 'fl-dmg', t) : ''; },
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
    $('replay-caption').textContent = `Turn ${rec.turn}: ${step.caption}`;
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
  renderObjectives();
  renderUnitList();
  renderLog();
}
