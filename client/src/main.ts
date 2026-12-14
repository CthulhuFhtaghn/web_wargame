import {
  UNIT_TYPES, canCommand, takeForceError, validateScenario, currentWeapons, expectedDamage, hexDistance, hexKey, parseHexKey, pathTo,
  reachableHexes, stackLimit, unitType, MOVE_COST, BRIDGE_ASSAULT_PENALTY, RIVER_ASSAULT_PENALTY, RIVER_CROSSING_COST, STACK_LIMIT, TERRAIN_COVER, OVERLAY_COVER, ROAD_MOVE_COST, CITY_VEHICLE_COVER, CITY_INFANTRY_CLOSE_COMBAT_BONUS, validateOrder, weaponsInRange,
  canAttack, hasAbility, visibleHexes, bombardError, scatterAt, areaFireRange, areaWeaponsInRange, scatterChance, packedTurns, expectedShellDamage,
  whyCantEmbark, whyCantDisembark, plannedPos, isTransport, canRide, passengersOf, freeCapacity, transportCapacity, neighbors, type RoomPhase, hasLineOfFire, mustAssault, whyCantStep, stanceOf, HEAVY_ARMOR, describeObjective, heldCount, type Stance,
  type BattleObjective, type PassengerMode, BUILTIN_SCENARIOS, KEY_POINT_TYPES, capturedCount, visionOf, type GameMap, type KeyPoint,
  type ScenarioFile, type GameView, type Shell, type Hex, type Order, type Reachable, type ServerMessage, type SlotStatus, type TurnEvent, type TurnRecord, type Unit,
} from '@wargame/engine';
import { LocalLink, OFFLINE, ServerLink } from './net.ts';
import { hexCenter, hexCorners, mapPixelSize } from './map/hexdraw.ts';
import { counterSvg as drawCounter, forceTint as tintOf, hitAreasSvg, objectivesSvg, overlaysSvg, riversSvg, stackSvg, terrainSvg } from './map/render.ts';
import { MapViewport } from './map/viewport.ts';
import { CONTROL_TEXT, escapeHtml, keyPointEffectsHtml, keyPointPicture, keyPointsSvg } from './map/keyPoints.ts';

/** The battle screen. Runs once per page (the map editor starts it for a test battle). */
export function startBattle() {

  // ---------- Client state (never authoritative: the server decides) ----------
  let view: GameView | null = null;
  let slots: SlotStatus[] = [];
  /** Forces this player holds (none = spectator). */
  let myForces: string[] = [];
  /** lobby: players pick forces before the battle; the battle starts once every force is taken. */
  let phase: RoomPhase = 'lobby';
  /** Max forces per player (null = no limit), set on the server, see MAX_FORCES_PER_PLAYER. */
  let forceLimit: number | null = null;
  let history: TurnRecord[] = [];
  const lastRecord = () => history[history.length - 1] as TurnRecord | undefined;
  let selectedId: string | null = null;
  /** A selected hex (terrain info); mutually exclusive with selectedId. */
  let selectedHex: string | null = null;
  const selectUnit = (id: string | null) => { selectedId = id; selectedHex = null; aimKey = null; sheetFollowSelection(); };
  const selectHex = (k: string | null) => { selectedHex = k; selectedId = null; aimKey = null; sheetFollowSelection(); };
  let hoverKey: string | null = null;
  /** Key point whose panel is open over the map (by id). */
  let openKeyPoint: string | null = null;
  /** Touch: Area Fire aims with the first tap on a hex (shows the scatter chance), fires with a second tap or the Fire button. */
  let aimKey: string | null = null;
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

  /** Test battle started from the map editor: the scenario runs in this tab, whatever the server. */
  const TEST = (globalThis as { wgTestScenario?: ScenarioFile }).wgTestScenario;
  /** "Play online" from the editor: start the server's battle on this map once connected. */
  const PLAY_ONLINE = !OFFLINE && !TEST ? store.get('wg-play-scenario') : null;
  if (PLAY_ONLINE) store.set('wg-play-scenario', '');

  const link = new (OFFLINE || TEST ? LocalLink : ServerLink)(
    onServerMessage,
    (ok) => {
      const c = $('conn');
      c.textContent = TEST ? 'test battle: runs in this tab' : OFFLINE ? 'offline mode: server runs in this tab' : ok ? 'online' : 'no connection to server…';
      c.className = 'conn ' + (ok ? 'ok' : 'bad');
    },
    () => {
      link.send({ t: 'join', token, name: playerName });
      if (PLAY_ONLINE) link.send({ t: 'restart', scenario: JSON.parse(PLAY_ONLINE) });
    },
    TEST,
  );

  // Map editor: a separate screen (#editor). From a test battle, go back to it (the draft is kept there).
  const openEditor = () => { location.hash = 'editor'; location.reload(); };
  $('to-editor').hidden = !!TEST;
  $('back-editor').hidden = !TEST;
  $('to-editor').addEventListener('click', openEditor);
  $('back-editor').addEventListener('click', openEditor);

  function onServerMessage(m: ServerMessage) {
    switch (m.t) {
      case 'state': {
        // A new map (restart with another scenario): fit it to the screen again.
        if (view && (view.map.width !== m.view.map.width || view.map.height !== m.view.map.height || view.name !== m.view.name)) vp.refit();
        view = m.view;
        slots = m.slots;
        myForces = m.myForces;
        forceLimit = m.forceLimit;
        if (m.phase !== phase) enterPhase(m.phase);
        const newTurns = historyLoaded && m.history.length > history.length;
        history = m.history;
        historyLoaded = true;
        for (const r of history) for (const u of r.start) if (!knownUnits.has(u.id)) knownUnits.set(u.id, u);
        for (const u of view.units) knownUnits.set(u.id, u);
        if (newTurns) startReplay(lastRecord()!);
        if (selectedId && !view.units.some((u) => u.id === selectedId)) selectUnit(null);
        render();
        break;
      }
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
    vp.refit();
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
  /** Units standing in a hex (passengers ride inside their transport and are not on the map). */
  const unitsAt = (k: string) => view?.units.filter((u) => hexKey(u.pos) === k && !u.carriedBy) ?? [];
  const cargoOf = (t: Unit) => (view ? passengersOf(view.units, t) : []);
  const keyPointIn = (k: string) => view?.map.keyPoints?.find((p) => hexKey(p.hex) === k);
  const keyPointName = (id: string) => view?.map.keyPoints?.find((p) => p.id === id)?.name ?? 'key point';
  /** The unit drawn on top of a stack: the selected one if it is there, otherwise the last one. */
  const topUnitAt = (k: string) => { const here = unitsAt(k); return here.find((u) => u.id === selectedId) ?? here[here.length - 1]; };
  /** In the lobby only units of forces I hold are mine; in battle also those of forces whose player left. */
  const mine = (u: Unit) => (phase === 'battle' ? canCommand(u, myForces, slots) : !!u.owner && myForces.includes(u.owner));
  const myReady = () => slots.some((s) => myForces.includes(s.id) && s.ready);
  const canIssue = () => !!view && phase === 'battle' && view.status === 'orders' && !myReady();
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
  /** Hexes a passenger may unload into: its transport's hex and the ones next to it, now or where the transport is going. */
  const unloadHexes = (p: Unit): Set<string> => {
    const t = p.carriedBy ? unitById(p.carriedBy) : undefined;
    if (!t || !view) return new Set();
    const around = [t.pos, plannedPos(t, view.orders)].flatMap((h) => [h, ...neighbors(h)]);
    return new Set(around.filter((h) => view!.map.tiles[hexKey(h)] && !whyCantDisembark(view!.map, view!.units, p, h, view!.orders)).map(hexKey));
  };
  /** Friendly transports this unit may board now (same or adjacent hex, room, the transport's setting allows it). */
  const transportsFor = (u: Unit) =>
    canRide(u) && !u.carriedBy ? view!.units.filter((t) => t.id !== u.id && isTransport(t) && !whyCantEmbark(view!.map, view!.units, u, t, view!.orders)) : [];
  /** Assault is the only way to attack: melee units, or a target reachable only by melee weapons. */
  const assaultOnly = (u: Unit, t: Unit) => mustAssault(u) || weaponsInRange(u, hexDistance(u.pos, t.pos)).length === 0;
  /** Both fire and assault are possible: the order gets an "Assault" option. */
  const assaultOptional = (u: Unit, t: Unit) => hexDistance(u.pos, t.pos) === 1 && !assaultOnly(u, t) && !hasAbility(u, 'cantAssault');
  /** Area Fire (heavy artillery): can the selected unit shell this hex now? Seen or not: the fog doesn't stop it. */
  const canBombard = (u: Unit, k: string) => hasAbility(u, 'areaFire') && !bombardError(view!.map, u, parseHexKey(k));
  const pct = (p: number) => `${Math.round(p * 100)}%`;
  /** Scatter chance and the expected result of shelling a hex, for the hover / aim preview and the current order. */
  function bombardForecast(u: Unit, k: string) {
    const h = parseHexKey(k);
    const d = hexDistance(u.pos, h);
    const shells = areaWeaponsInRange(u, d).reduce((n, w) => n + w.count, 0);
    const scatter = scatterAt(u, h) ?? 0;
    const here = unitsAt(k);
    const enemies = here.filter((t) => t.side !== u.side);
    const dealt = enemies.reduce((sum, t) => sum + expectedShellDamage(view!.map, u, t, here.length, false), 0);
    const friends = here.filter((t) => t.side === u.side).length;
    const seen = view!.visible.includes(k);
    return { d, shells, scatter, dealt, enemies: enemies.length, friends, seen };
  }
  const bombardLine = (u: Unit, k: string) => {
    const f = bombardForecast(u, k);
    return `<div>Range <b>${f.d}</b> · <b>${f.shells}</b> shell${f.shells === 1 ? '' : 's'} · scatter <b>${pct(f.scatter)}</b> per shell</div>` +
      (!f.seen ? '<div class="muted">Hex not in sight: you will see where the shells fall, but not what they hit.</div>'
        : f.enemies ? `<div>Expected on enemies here ≈ <b>${f.dealt.toFixed(1)}</b> <span class="muted">(before cover from defending)</span></div>`
        : '<div class="muted">No enemy seen in this hex.</div>') +
      (f.friends || neighbors(parseHexKey(k)).some((n) => unitsAt(hexKey(n)).some((x) => x.side === u.side))
        ? '<div class="bad">Own units at or next to the target: scattered shells can hit them.</div>' : '');
  };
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
      const check = validateOrder(view.map, view.units, new Set(view.visible), unit, order, view.orders);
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
    vp.fit(w, h, isMobile);
    // During a replay the fog follows the units as the events play, not the end-of-turn state.
    const visible = replay ? replay.visible : new Set(view.visible);
    const sel = selected();
    const selMine = !replay && sel && mine(sel) && canIssue();
    const reach = selMine ? reachFor(sel) : null;
    const unload = selMine && sel.carriedBy ? unloadHexes(sel) : null;
    const targets = new Set(selMine ? targetsFor(sel).map((t) => t.id) : []);
    const area = selMine && hasAbility(sel, 'areaFire') && !packedTurns(sel) ? sel : null;

    let html = '<defs>' +
      '<marker id="arrow-move" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#f0d060"/></marker>' +
      '<marker id="arrow-transport" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#6fd39a"/></marker>' +
      '<marker id="arrow-attack" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#ff5a4e"/></marker>' +
      '</defs>';

    html += terrainSvg(view.map);
    html += overlaysSvg(view.map);
    html += riversSvg(view.map);
    for (const k of Object.keys(view.map.tiles)) {
      const hex = parseHexKey(k);
      if (!visible.has(k)) html += `<polygon class="fog" points="${hexCorners(hex)}"/>`;
      if (reach?.cost.has(k)) html += `<polygon class="reach" points="${hexCorners(hex)}"/>`;
      if (area && canBombard(area, k)) html += `<polygon class="barrage-range" points="${hexCorners(hex)}"/>`;
      if (unload?.has(k)) html += `<polygon class="unload" points="${hexCorners(hex)}"/>`;
      if (k === selectedHex) html += `<polygon class="hex-selected" points="${hexCorners(hex)}"/>`;
    }
    html += objectivesSvg(view.victory);
    const kpMap = replay ? replayKeyPoints(replay) : view.map;
    html += keyPointsSvg(kpMap, 'tint');

    // Trails of last turn's movement
    if (!replay) for (const e of lastRecord()?.events ?? []) if (e.type === 'move') html += polyline([e.from, ...e.path], 'trail');

    // Existing orders of our side
    const aimed = new Set<string>();
    for (const [id, order] of replay ? [] : Object.entries(view.orders)) {
      const u = unitById(id);
      if (!u) continue;
      if (order.kind === 'move') html += polyline([u.pos, ...order.path], 'order-move', 'arrow-move');
      if (order.kind === 'attack') {
        const t = unitById(order.targetId);
        if (t) html += polyline([u.pos, t.pos], order.assault ? 'order-attack order-assault' : 'order-attack', 'arrow-attack', true);
      }
      if (order.kind === 'embark') {
        const t = unitById(order.transportId);
        if (t && hexKey(t.pos) !== hexKey(u.pos)) html += polyline([u.pos, plannedPos(t, view.orders)], 'order-transport', 'arrow-transport', true);
      }
      if (order.kind === 'disembark') {
        const t = u.carriedBy ? unitById(u.carriedBy) : undefined;
        const from = t ? plannedPos(t, view.orders) : u.pos;
        if (hexKey(from) !== hexKey(order.to)) html += polyline([from, order.to], 'order-transport', 'arrow-transport');
        else html += `<circle class="order-transport" cx="${hexCenter(from).x}" cy="${hexCenter(from).y}" r="27"/>`;
      }
      if (order.kind === 'bombard') {
        html += polyline([u.pos, order.hex], 'order-attack order-bombard', 'arrow-attack', true);
        // Several batteries on one hex: one mark, with the worst scatter chance among them.
        if (aimed.has(hexKey(order.hex))) continue;
        aimed.add(hexKey(order.hex));
        const worst = Math.max(...Object.entries(view.orders).flatMap(([oid, o]) => {
          const ou = unitById(oid);
          return o.kind === 'bombard' && ou && hexKey(o.hex) === hexKey(order.hex) ? [scatterAt(ou, o.hex) ?? 0] : [];
        }));
        html += aimMark(order.hex, worst, 'order');
      }
    }
    // Area Fire aim under the cursor (or the first tap on touch): target mark, the hexes a shell may scatter to, the chance.
    const aim = area && (aimKey ?? hoverKey);
    if (area && aim && canBombard(area, aim)) {
      const h = parseHexKey(aim);
      html += polyline([area.pos, h], 'hover-path');
      html += aimMark(h, scatterAt(area, h) ?? 0, 'aim');
    }

    // Path preview under the cursor
    if (reach && hoverKey && reach.cost.has(hoverKey)) {
      const p = pathTo(reach, parseHexKey(hoverKey));
      if (p) html += polyline([sel!.pos, ...p], 'hover-path');
    }

    // Units
    // Units: stacks are drawn fanned out, the selected unit on top.
    // Passengers ride inside their transport: only the transport is drawn, with a passenger count.
    const drawn = (replay ? [...replay.units.values()].filter((u) => replayOpacity(replay!, u) > 0) : view.units).filter((u) => !u.carriedBy);
    const stacks = new Map<string, Unit[]>();
    for (const u of drawn) stacks.set(hexKey(u.pos), [...(stacks.get(hexKey(u.pos)) ?? []), u]);
    for (const here of stacks.values()) {
      html += stackSvg(here, selectedId, (u, off) => counterSvg(u, u.id === selectedId, targets.has(u.id), off, replay?.at.get(u.id), replay ? replayOpacity(replay, u) : undefined));
    }

    if (replay) html += replay.fx;

    // Invisible hit areas on top for clicks/hover
    html += hitAreasSvg(view.map);
    // Key point badges on top of everything: a click on one opens its panel.
    html += keyPointsSvg(kpMap, 'badge', { interactive: true, selected: openKeyPoint });

    svg.innerHTML = html;
  }

  /** Area Fire target: a crosshair in the hex, its neighbours outlined (where scattered shells land), and the scatter chance. */
  function aimMark(h: Hex, scatter: number, cls: 'aim' | 'order') {
    const c = hexCenter(h);
    let out = `<g class="aim-mark ${cls}">`;
    for (const n of neighbors(h)) if (view!.map.tiles[hexKey(n)]) out += `<polygon class="scatter-hex" points="${hexCorners(n)}"/>`;
    out += `<circle cx="${c.x}" cy="${c.y}" r="14"/><line x1="${c.x - 20}" y1="${c.y}" x2="${c.x + 20}" y2="${c.y}"/><line x1="${c.x}" y1="${c.y - 20}" x2="${c.x}" y2="${c.y + 20}"/>`;
    out += `<text class="aim-label" x="${c.x}" y="${c.y - 24}">scatter ${pct(scatter)}</text></g>`;
    return out;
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
  const forceTint = (slotId: string | null) => tintOf(view?.slots ?? [], slotId);
  const forceDot = (slotId: string | null) => `<span class="force-dot" style="background:${forceTint(slotId)}"></span>`;

  function counterSvg(u: Unit, isSel: boolean, targetable: boolean, offset = 0, at?: { x: number; y: number }, opacity = 1) {
    const order = replay ? undefined : view!.orders[u.id];
    return drawCounter(u, {
      tint: u.side === 'players' ? forceTint(u.owner) : undefined,
      selected: isSel, targetable, locked: u.side === 'players' && !mine(u), offset, at, opacity,
      badge: !order && !replay && u.side === view!.side ? 'defend' : order ? 'order' : undefined,
      cargo: [...(replay ? replay.units.values() : view!.units)].filter((p) => p.carriedBy === u.id && p.hp > 0).map((p) => ({ unit: p, tint: forceTint(p.owner) })),
    });
  }

  const OBJ_MARK: Record<BattleObjective['status'], string> = { pending: '○', met: '✓', failed: '✗' };

  /** Objectives list (Battalions tab / side panel): text, status and current progress. */
  function renderObjectives() {
    if (!view) return;
    const v = view.victory;
    const rows = v.objectives.map((o) => {
      let progress = '';
      if (o.status === 'pending' && o.kind === 'hold') progress = ` <span class="muted">· held ${heldCount(o, view!.units)}/${o.count}</span>`;
      if (o.status === 'pending' && o.kind === 'capture') progress = ` <span class="muted">· held ${capturedCount(o, view!.map)}/${o.count}</span>`;
      if (o.status === 'pending' && o.kind === 'destroyAll') {
        const seen = view!.units.filter((u) => u.side !== view!.side).length;
        progress = seen ? ` <span class="muted">· ${seen} in sight</span>` : '';
      }
      return `<div class="obj-row obj-${o.status}"><span class="mark">${OBJ_MARK[o.status]}</span><span>${escapeHtml(describeObjective(o, v.turnLimit, view!.map))}${progress}</span></div>`;
    });
    const left = v.turnLimit !== undefined && view.status === 'orders'
      ? `<div class="muted obj-turns">Turn ${view.turn} of ${v.turnLimit}${view.turn === v.turnLimit ? ': last turn' : ''}</div>` : '';
    $('objectives').innerHTML = rows.join('') + left;
  }

  // ---------- Key point panel: picture, name, effects and what to do with it ----------
  const captureText = (e: Extract<TurnEvent, { type: 'capture' }>) =>
    e.side === view!.side ? (e.from ? 'retaken from the enemy' : 'captured') : (e.from === view!.side ? 'lost to the enemy' : 'taken by the enemy');

  const kpPanel = document.createElement('div');
  kpPanel.id = 'kp-panel';
  kpPanel.hidden = true;
  $('map-wrap').appendChild(kpPanel);

  function renderKeyPointPanel() {
    const kp = openKeyPoint ? view?.map.keyPoints?.find((k) => k.id === openKeyPoint) : undefined;
    kpPanel.hidden = !kp;
    if (!kp || !view) return;
    const type = KEY_POINT_TYPES[kp.kind];
    const k = hexKey(kp.hex);
    const control = (replay ? replay.kpControl.get(kp.id) : kp.control) ?? null;
    const ours = control === view.side;
    const here = unitsAt(k);
    const hasEffects = Object.keys(type.effects).length > 0;
    const enemySide = view.side === 'players' ? 'monsters' : 'players';
    const how: string[] = [];
    if (ours) how.push(`Yours. It stays yours until the ${enemySide} end a turn alone in this hex.`);
    else how.push(`Capture it: end a turn with your battalions alone in this hex${control ? ' (no enemy left there)' : ''}.`);
    if (hasEffects) how.push(view.side === 'players' ? 'Battalions standing here get the effects while you hold it.' : 'Monsters can take it to deny it, but get no bonus from it.');
    const sel = selected();
    let sendBtn = '';
    if (sel && mine(sel) && canIssue() && !replay) {
      if (hexKey(sel.pos) === k) how.push(`${label(sel.id)} is already here.`);
      else if (reachFor(sel).cost.has(k)) sendBtn = `<button class="primary" data-kp-act="send">Send ${label(sel.id)} here</button>`;
      else how.push(`${label(sel.id)} can't reach it this turn.`);
    } else if (canIssue() && !replay) how.push('Select one of your battalions to send it here.');
    const objNotes = objectiveNote(k);
    kpPanel.innerHTML = `<div class="kp-pic">${keyPointPicture(kp)}<button class="kp-close" data-kp-act="close" title="Close">✕</button></div>
      <div class="kp-body">
        <h2>${escapeHtml(kp.name)}</h2>
        <div class="muted">${type.name}</div>
        <span class="kp-control kp-${control ?? 'neutral'}">${ours ? 'Yours' : CONTROL_TEXT[control ?? 'none']}</span>
        <p class="kp-desc">${escapeHtml(kp.description ?? type.blurb)}</p>
        ${objNotes ? `<h3>Objective</h3>${objNotes}` : ''}
        <h3>Effects</h3><ul>${keyPointEffectsHtml(kp.kind)}</ul>
        ${hasEffects ? '<div class="muted" style="font-size:12px;margin-top:3px">For player battalions in this hex, while the players hold it.</div>' : ''}
        <h3>How to use it</h3><ul>${how.map((h) => `<li>${h}</li>`).join('')}</ul>
        ${here.length ? '<h3>In this hex</h3>' + here.map((u) => `<div class="unit-row" data-id="${u.id}"><span class="nm">${label(u.id)}</span><span class="muted">${u.hp}/${unitType(u).hp}</span></div>`).join('') : ''}
        <div class="kp-actions">${sendBtn}<button data-kp-act="hex">Hex details</button></div>
      </div>`;
  }
  kpPanel.addEventListener('click', (e) => {
    const t = e.target as Element;
    const row = t.closest<HTMLElement>('.unit-row');
    if (row) { selectUnit(row.dataset.id!); return render(); }
    const act = t.closest<HTMLElement>('[data-kp-act]')?.dataset.kpAct;
    const kp = view?.map.keyPoints?.find((k) => k.id === openKeyPoint);
    if (!act || !kp) return;
    if (act === 'close') openKeyPoint = null;
    if (act === 'hex') { selectHex(hexKey(kp.hex)); openKeyPoint = null; }
    if (act === 'send') {
      const sel = selected();
      const path = sel ? pathTo(reachFor(sel), kp.hex) : null;
      if (sel && path) return issue(sel, { kind: 'move', path });
    }
    render();
  });

  // ---------- Map input ----------
  // Left click: give the selected unit an order if this hex allows one; otherwise select what is there
  // (cycling through a stack), or drop the selection on an empty hex. Right button drags the map.
  svg.addEventListener('click', (e) => {
    const kpId = (e.target as Element).getAttribute('data-kp');
    if (kpId && view && !vp.moved) { openKeyPoint = openKeyPoint === kpId ? null : kpId; return render(); }
    const k = (e.target as Element).getAttribute('data-hex');
    if (!view || !k || vp.moved || replay) return;
    const here = unitsAt(k);
    const sel = selected();

    if (sel && mine(sel) && canIssue() && hasAbility(sel, 'areaFire') && canBombard(sel, k)) {
      // Area Fire: mouse fires at once (the hover showed the scatter chance); touch aims first, a second tap fires.
      if (isMobile && aimKey !== k) { aimKey = k; return render(); }
      return issue(sel, { kind: 'bombard', hex: parseHexKey(k) });
    }
    if (sel && mine(sel) && canIssue() && hasAbility(sel, 'areaFire') && packedTurns(sel) && here.some((u) => u.side !== sel.side))
      return toast(bombardError(view.map, sel, parseHexKey(k))!);
    if (sel && mine(sel) && canIssue() && sel.carriedBy) {
      // A passenger: a click on a highlighted hex unloads it there.
      if (unloadHexes(sel).has(k)) return issue(sel, { kind: 'disembark', to: parseHexKey(k) });
    } else if (sel && mine(sel) && canIssue()) {
      // A friendly transport in the next hex: board it.
      const ride = k !== hexKey(sel.pos) ? transportsFor(sel).find((t) => hexKey(t.pos) === k || hexKey(plannedPos(t, view!.orders)) === k) : undefined;
      if (ride) return issue(sel, { kind: 'embark', transportId: ride.id });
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

  // ---------- Pan and zoom (map/viewport.ts): right drag / one finger pans, wheel / pinch zooms ----------
  const wrap = $('map-wrap');
  const vp = new MapViewport(wrap, svg, {
    onContext: (hex, x, y) => openMenu(hex, x, y),
    onGestureStart: () => closeMenu(),
    contextBlocked: () => !!replay,
  });

  // ---------- Right-click menu: everything in a hex ----------
  const TERRAIN_NAME: Record<string, string> = { plain: 'plain', forest: 'forest', hills: 'hills', water: 'water', city: 'city', swamp: 'swamp' };
  /** Terrain with its overlays, e.g. "plain, road, village". */
  const hexName = (k: string) => [TERRAIN_NAME[view!.map.tiles[k]], ...(view!.map.overlays?.[k] ?? [])].join(', ');
  const menu = document.createElement('div');
  menu.id = 'hex-menu';
  menu.hidden = true;
  document.body.appendChild(menu);
  function closeMenu() { menu.hidden = true; }
  function openMenu(k: string, x: number, y: number) {
    if (!view) return;
    const here = unitsAt(k);
    const kp = keyPointIn(k);
    const items = [
      `<button data-hex="${k}"><span class="mi-kind">Hex</span>${hexName(k)}</button>`,
      ...(kp ? [`<button data-kp="${escapeHtml(kp.id)}"><span class="mi-kind">Key</span>${escapeHtml(kp.name)}</button>`] : []),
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
  HELP.passengers = `<div class="info"><b>Passengers</b> <span class="muted">(standing order, kept every turn)</span>
    <ul>
      <li>Who may board this transport: only battalions of its own force, or any friendly battalion (an ally's too).</li>
    </ul></div>`;
  HELP.transport = `<div class="info"><b>Transport</b>
    <ul>
      <li>A foot battalion boards a friendly transport in its own or the next hex: its order for the turn. It gets in at the end of the turn.</li>
      <li>Passengers move with the transport. They can't shoot or see, can't be targeted, and the enemy doesn't see them.</li>
      <li>When the transport takes damage, its passengers suffer too: half of the share of HP the transport lost.</li>
      <li>To get out, select the passenger and click a highlighted hex: the transport's hex or one next to it (also where the transport is going this turn). It happens at the end of the turn, after fire.</li>
      <li>If the transport is destroyed, its surviving passengers are left in its hex.</li>
    </ul></div>`;
  const PASSENGER_LABEL: Record<PassengerMode, string> = { own: 'Own force only', any: 'Any friendly unit' };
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
    else if (b.dataset.kp) openKeyPoint = b.dataset.kp;
    else if (b.dataset.hex) selectHex(b.dataset.hex);
    closeMenu();
    render();
  });
  menu.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('mousedown', (e) => { if (e.button === 0) closeMenuIfOutside(e.target as Node); });
  function closeMenuIfOutside(n: Node) { if (!menu.contains(n)) closeMenu(); }
  svg.addEventListener('mousemove', (e) => {
    const k = (e.target as Element).getAttribute('data-hex');
    if (k === hoverKey) return;
    hoverKey = k;
    renderMap();
    renderUnitPanel();
  });
  svg.addEventListener('mouseleave', () => { hoverKey = null; renderMap(); renderUnitPanel(); });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeMenu(); openKeyPoint = null; selectUnit(null); render(); }
    const sel = selected();
    if (sel && mine(sel) && canIssue()) {
      if (e.key === 'Backspace' || e.key === 'Delete') issue(sel, null);
    }
  });

  // ---------- Side panels ----------
  const BLOCK_TEXT = { zoc: 'enemy zone of control', occupied: 'path blocked by the enemy', full: 'hex is full', contact: 'enemy spotted' } as const;
  const FAIL_TEXT = { outOfRange: 'target out of range', notVisible: 'target not visible', noLineOfSight: 'no line of sight', targetGone: 'target is gone' } as const;
  const TRANSPORT_FAIL_TEXT = { tooFar: 'the transport is too far', full: 'the transport is full', notAllowed: 'the transport takes only its own force', transportGone: 'the transport is gone', blocked: 'no room to get out' } as const;
  let historyOpen = false;

  /** One line of a unit's history, written from that unit's point of view. */
  function historyLine(id: string, e: TurnEvent): string | null {
    switch (e.type) {
      case 'move': return e.unitId === id ? `moved ${e.path.length} hex${e.path.length === 1 ? '' : 'es'}` : null;
      case 'moveBlocked': return e.unitId === id ? `<span class="muted">stopped: ${BLOCK_TEXT[e.reason]}</span>` : null;
      case 'destroyed': return e.unitId === id ? '<b class="bad">destroyed</b>' : null;
      case 'advance': return e.unitId === id ? 'advanced into the captured hex' : null;
      case 'embark': return e.unitId === id ? `boarded ${label(e.transportId)}` : e.transportId === id ? `took aboard ${label(e.unitId)}` : null;
      case 'disembark': return e.unitId === id ? `got out of ${label(e.transportId)}` : e.transportId === id ? `unloaded ${label(e.unitId)}` : null;
      case 'bailOut': return e.unitId === id ? '<span class="bad">transport destroyed: bailed out</span>' : null;
      case 'passengerHit': return e.unitId === id ? `<span class="bad">took <b>${e.damage}</b> damage inside ${label(e.transportId)}</span>` : null;
      case 'transportFailed': return e.unitId === id ? `<span class="muted">${label(e.transportId)}: couldn't ${unitById(id)?.carriedBy ? 'get out' : 'board'}, ${TRANSPORT_FAIL_TEXT[e.reason]}</span>` : null;
      case 'retreat': return e.unitId === id ? '<span class="bad">retreated after losses</span>' : null;
      case 'attackFailed': return e.attackerId === id ? `<span class="muted">attack on ${label(e.targetId)} failed: ${FAIL_TEXT[e.reason]}</span>` : null;
      case 'heal': return e.unitId === id ? `<span class="good">recovered ${e.amount} HP in ${escapeHtml(keyPointName(e.keyPointId))}</span>` : null;
      case 'capture': return null;
      case 'bombard': {
        if (e.attackerId === id) return `<span class="good">shelled hex ${e.aim.q}, ${e.aim.r}: ${shellSummary(e.shells)}${e.damage ? `, dealt <b>${e.damage}</b>` : ''}</span>`;
        const mineHit = e.shells.filter((s) => s.targetId === id);
        return mineHit.length ? `<span class="bad">took <b>${mineHit.reduce((a, s) => a + s.damage, 0)}</b> damage from ${label(e.attackerId)} (${mineHit.length} shell${mineHit.length === 1 ? '' : 's'})</span>` : null;
      }
      case 'attack':
        if (e.attackerId === id)
          return `<span class="good">${e.returnFire ? 'return fire at' : e.assault ? 'assaulted' : 'attacked'} ${label(e.targetId)}: dealt <b>${e.damage}</b></span> <span class="muted">(${e.hits}/${e.shots} hits${e.rerolled ? `, ${e.rerolled} rerolled` : ''}, ${e.saved} saved)</span>`;
        if (e.targetId === id)
          return `<span class="bad">took <b>${e.damage}</b> damage from ${label(e.attackerId)}${e.returnFire ? ' (return fire)' : e.assault ? ' (assault)' : ''}</span>`;
        return null;
    }
  }

  /** "3 shells, 1 scattered, 2 hits, 1 saved by armor, 1 fell out of sight" (hits only where the result is known). */
  function shellSummary(shells: Shell[]) {
    const n = shells.length, sc = shells.filter((s) => s.scattered).length;
    const known = shells.filter((s) => s.targetId);
    const hits = known.filter((s) => s.hit).length, saved = known.filter((s) => s.saved).length;
    const unseen = shells.filter((s) => !s.targetId && !s.seen).length;
    const empty = shells.filter((s) => !s.targetId && s.seen).length;
    const parts = [`${n} shell${n === 1 ? '' : 's'}`, `${sc} scattered`];
    if (known.length) parts.push(`${hits} of ${known.length} hit`);
    if (saved) parts.push(`${saved} saved by armor`);
    if (empty) parts.push(`${empty} on empty ground`);
    if (unseen) parts.push(`${unseen} fell out of sight`);
    return parts.join(', ');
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
    if (o.kind === 'bombard') return `shell hex ${o.hex.q}, ${o.hex.r}`;
    if (o.kind === 'embark') return `board: ${label(o.transportId)}`;
    if (o.kind === 'disembark') return 'unload';
    return `${o.assault ? 'assault' : 'attack'}: ${label(o.targetId)}`;
  }

  function objectiveNote(k: string) {
    const kp = keyPointIn(k);
    const here = view!.victory.objectives.filter((o) =>
      ((o.kind === 'hold' || o.kind === 'protect') && o.hexes.some((h) => hexKey(h) === k)) || (o.kind === 'capture' && !!kp && o.keyPoints.includes(kp.id)));
    return here.map((o) => `<div class="obj-note obj-${o.kind === 'capture' ? 'hold' : o.kind}">⚑ ${escapeHtml(describeObjective(o, view!.victory.turnLimit, view!.map))}</div>`).join('');
  }

  function riverNote(k: string) {
    const m = view!.map;
    const mine = (e: string) => e.split('|').includes(k);
    const r = m.rivers.filter(mine).length, b = m.bridges.filter(mine).length;
    if (!r) return '';
    return `<div class="muted" style="margin-bottom:6px">River on ${r} edge${r > 1 ? 's' : ''}${b ? `, ${b} bridge${b > 1 ? 's' : ''}` : ''}. Crossing costs +${RIVER_CROSSING_COST} MP, vehicles only by bridge; an assault across it gets +${RIVER_ASSAULT_PENALTY} to the defender's resistance (+${BRIDGE_ASSAULT_PENALTY} over a bridge).</div>`;
  }

  /** What the terrain and the overlays of a hex do, one short line each. */
  function terrainNotes(terrain: string, overlays: string[]) {
    const notes: string[] = [];
    if (terrain === 'forest') notes.push('Blocks line of sight through it, unless one side is on hills.');
    if (terrain === 'hills') notes.push('Blocks line of sight through it. Units here see over forest, cities and villages.');
    if (terrain === 'city') notes.push(`Blocks line of sight through it. Vehicles pay +1 MP and get ${CITY_VEHICLE_COVER} cover instead of +${TERRAIN_COVER.city}. Infantry gets +${CITY_INFANTRY_CLOSE_COMBAT_BONUS} accuracy in close combat here.`);
    if (terrain === 'swamp') notes.push('No cover. Vehicles can only cross it by road.');
    if (overlays.includes('road')) notes.push(`Road: a step from one road hex to the next costs ${ROAD_MOVE_COST} MP, whatever the terrain. No cover.`);
    if (overlays.includes('fortification')) notes.push(`Fortification: +${OVERLAY_COVER.fortification} cover to units here.`);
    if (overlays.includes('village')) notes.push(`Village: +${OVERLAY_COVER.village} cover, blocks line of sight through it.`);
    return notes.map((n) => `<div class="muted" style="margin-bottom:6px">${n}</div>`).join('');
  }

  function renderHexPanel(el: HTMLElement, k: string) {
    const terrain = view!.map.tiles[k];
    const overlays = view!.map.overlays?.[k] ?? [];
    const h = parseHexKey(k);
    const here = unitsAt(k);
    const seen = view!.visible.includes(k);
    const cost = (n: number) => (Number.isFinite(n) ? String(n) : '—');
    const cover = TERRAIN_COVER[terrain] + overlays.reduce((sum, o) => sum + OVERLAY_COVER[o], 0);
    const name = hexName(k);
    el.innerHTML = `<h3>Hex</h3>
      <h2>${name[0].toUpperCase() + name.slice(1)}</h2>
      <div class="muted">Coordinates ${h.q}, ${h.r} · ${seen ? 'in sight' : 'not in sight, enemies may be hidden'}</div>
      <div class="stats">
        <div class="stat"><b>+${cover}</b><span>cover</span></div>
        <div class="stat"><b>${STACK_LIMIT[terrain]}</b><span>capacity</span></div>
        <div class="stat"><b>${here.filter((u) => u.side === view!.side).length}</b><span>own units here</span></div>
      </div>
      ${riverNote(k)}
      ${keyPointIn(k) ? `<div class="kp-note" data-act="open-kp">◆ Key point: <b>${escapeHtml(keyPointIn(k)!.name)}</b> (${KEY_POINT_TYPES[keyPointIn(k)!.kind].name}) · open</div>` : ''}
      ${objectiveNote(k)}
      ${terrainNotes(terrain, overlays)}
      <table class="weapons"><tr><th>Entry cost</th><th>foot</th><th>wheeled</th><th>tracked</th></tr>
        <tr><td>movement points</td><td>${cost(MOVE_COST[terrain].foot)}</td><td>${cost(MOVE_COST[terrain].wheeled)}</td><td>${cost(MOVE_COST[terrain].tracked)}</td></tr>
        ${overlays.includes('road') ? `<tr><td>along a road</td><td>${ROAD_MOVE_COST}</td><td>${ROAD_MOVE_COST}</td><td>${ROAD_MOVE_COST}</td></tr>` : ''}</table>
      ${here.length ? '<h3 style="margin-top:10px">Units</h3>' + here.map((u) => `<div class="unit-row" data-id="${u.id}"><span class="nm">${label(u.id)}</span><span class="muted">${u.hp}/${unitType(u).hp}</span></div>`).join('') : ''}`;
    el.querySelectorAll<HTMLElement>('.unit-row').forEach((row) => row.addEventListener('click', () => { selectUnit(row.dataset.id!); render(); }));
    el.querySelector('[data-act=open-kp]')?.addEventListener('click', () => { openKeyPoint = keyPointIn(k)?.id ?? null; render(); });
  }

  const ABILITY_NAME: Record<string, string> = { breakthrough: 'Breakthrough', disengage: 'Disengage', indirectFire: 'Indirect Fire', deploy: 'Deploy', noReturnFire: 'No Return Fire', cantCrossRivers: "Can't Cross Rivers", cantAssault: "Can't Use Assault", areaFire: 'Area Fire' };

  /** HP, stats, weapons and abilities of a unit (Selected panel and the lobby). */
  function unitStatsHtml(u: Unit) {
    const t = unitType(u);
    const weapons = currentWeapons(u)
      .map(({ weapon, count, max }) => `<tr><td>${weapon.name}</td><td>${count}/${max}</td><td>${weapon.minRange > 1 ? weapon.minRange + '–' : ''}${weapon.maxRange}</td><td>${weapon.accuracy}</td><td>${weapon.penetration}</td><td>${weapon.damage}</td></tr>`)
      .join('');
    return `<div class="hpbar"><div style="width:${(100 * u.hp) / t.hp}%"></div></div><div class="muted">HP ${u.hp} / ${t.hp}</div>
      <div class="stats">
        <div class="stat"><b>${t.mp}</b><span>MP (${t.moveType})</span></div>
        <div class="stat"><b>${t.armor || '—'}</b><span>armor</span></div>
        <div class="stat"><b>${t.defence}</b><span>defence</span></div>
        <div class="stat"><b>${t.damageCap}</b><span>damage cap</span></div>
        <div class="stat"><b>${visionOf(view!.map, u)}</b><span>vision${visionOf(view!.map, u) > t.vision ? ' (key point)' : ''}</span></div>
        ${isTransport(u) ? `<div class="stat"><b>${transportCapacity(u) - freeCapacity(view!.units, u)}/${transportCapacity(u)}</b><span>passengers</span></div>` : ''}
        <div class="stat"><b>${hexName(hexKey(u.pos))} ${unitsAt(hexKey(u.pos)).filter((x) => x.side === u.side).length}/${stackLimit(view!.map, u.pos)}</b><span>terrain · units in hex</span></div>
      </div>
      <table class="weapons"><tr><th>Weapon</th><th>qty</th><th>range</th><th>acc.</th><th>pen.</th><th>dmg</th></tr>${weapons}</table>
      ${t.abilities.map((a) => `<span class="abil">${ABILITY_NAME[a]}${a === 'deploy' && t.deployTurns ? ` (${t.deployTurns} turns)` : ''}</span>`).join('')}
      ${areaFireHtml(u)}`;
  }

  /** Area Fire units: range, scatter chance by distance, deploy state. */
  function areaFireHtml(u: Unit) {
    const r = areaFireRange(u);
    if (!r) return '';
    const sc = currentWeapons(u).find((w) => w.weapon.scatter)!.weapon.scatter!;
    const at = (d: number) => `${d}: <b>${pct(scatterChance(sc, d))}</b>`;
    const mid = Math.round((r.min + r.max) / 2);
    const packed = packedTurns(u);
    const t = unitType(u);
    return `<div class="area-info"><div><b>Area Fire</b> at a hex ${r.min}–${r.max} away, seen or not. Each shell may scatter into a neighbouring hex.</div>
      <div class="muted">Scatter by range: ${[r.min, mid, r.max].map(at).join(' · ')}</div>
      ${t.deployTurns ? `<div class="${packed ? 'bad' : 'good'}">${packed ? `Deploying: can fire in ${packed} turn${packed === 1 ? '' : 's'} if it stands still` : `Deployed. Moving packs it up for ${t.deployTurns} turns.`}</div>` : ''}</div>`;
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
    const slot = slots.find((s) => s.id === u.owner);
    let html = `<h3>${own ? (mine(u) ? 'Your battalion' : slot?.player ? 'Ally: ' + slot.player : 'Free force') : 'Enemy'}</h3>
      <h2>${label(u.id)}</h2>
      <div class="muted">${t.name}${slot && own ? ' · ' + slot.name : ''}</div>
      ${unitStatsHtml(u)}`;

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
      if (o?.kind === 'bombard') html += `<div class="order-sum">${bombardLine(u, hexKey(o.hex))}</div>`;
      html += transportHtml(u, o);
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
        ${isTransport(u) ? `<div class="st-row"><span>Passengers</span><select data-act="passengers" ${dis}>${(Object.keys(PASSENGER_LABEL) as PassengerMode[])
          .map((m) => `<option value="${m}" ${st.passengers === m ? 'selected' : ''}>${PASSENGER_LABEL[m]}</option>`).join('')}</select><button class="help" data-help="passengers" title="What is this?">?</button></div>` : ''}
      </div>`;
      const aimAt = aimKey ?? hoverKey;
      if (mine(u) && canIssue() && hasAbility(u, 'areaFire') && aimAt && aimAt !== hexKey(u.pos)) {
        const err = bombardError(view.map, u, parseHexKey(aimAt));
        html += err ? `<div class="preview">${err}</div>`
          : `<div class="preview"><div class="muted">Shell this hex${aimKey ? '' : ' (click to order)'}:</div>${bombardLine(u, aimAt)}${aimKey ? '<button class="primary" data-act="fire">Fire</button> <span class="muted">or tap the hex again</span>' : ''}</div>`;
      } else if (mine(u)) {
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
    el.querySelector('[data-act=fire]')?.addEventListener('click', () => { if (aimKey) issue(u, { kind: 'bombard', hex: parseHexKey(aimKey) }); });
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
    el.querySelector<HTMLSelectElement>('[data-act=passengers]')?.addEventListener('change', (ev) => setStance(u, { passengers: (ev.target as HTMLSelectElement).value as PassengerMode }));
    el.querySelectorAll<HTMLElement>('[data-board]').forEach((b) => b.addEventListener('click', () => issue(u, { kind: 'embark', transportId: b.dataset.board! })));
    el.querySelector('[data-act=unload-here]')?.addEventListener('click', () => {
      const t = u.carriedBy ? unitById(u.carriedBy) : undefined;
      if (t) issue(u, { kind: 'disembark', to: plannedPos(t, view!.orders) });
    });
    el.querySelectorAll<HTMLElement>('[data-select]').forEach((b) => b.addEventListener('click', () => { selectUnit(b.dataset.select!); render(); }));
    el.querySelector<HTMLSelectElement>('[data-act=rf]')?.addEventListener('change', (ev) => setStance(u, { returnFire: (ev.target as HTMLSelectElement).value as Stance['returnFire'] }));
    const slider = el.querySelector<HTMLInputElement>('[data-act=retreat]');
    // Update the label while dragging; send only on release (a re-render mid-drag would drop the slider).
    slider?.addEventListener('input', () => { el.querySelector('.st-val')!.textContent = +slider.value ? `HP ≤ ${slider.value}%` : 'Off'; });
    slider?.addEventListener('change', () => setStance(u, { retreatAt: +slider.value }));
    const det = el.querySelector('details');
    det?.addEventListener('toggle', () => { historyOpen = det.open; });
  }

  /** Transport block of the unit panel: who rides in a transport, where a passenger is, which transports a unit can board. */
  function transportHtml(u: Unit, o: Order | undefined): string {
    const can = mine(u) && canIssue();
    const help = '<button class="help" data-help="transport" title="How does transport work?">?</button>';
    const row = (x: Unit) => `<div class="unit-row" data-select="${x.id}"><span class="nm">${forceDot(x.owner)}${label(x.id)}</span><span class="muted">${x.hp}/${unitType(x).hp}</span></div>`;
    if (u.carriedBy) {
      const t = unitById(u.carriedBy);
      let html = `<div class="transport"><h3>Aboard ${help}</h3>${t ? row(t) : ''}`;
      if (can && o?.kind !== 'disembark') html += `<div class="order-sum muted">${isMobile ? 'Tap' : 'Click'} a green hex to get out there, or</div><button data-act="unload-here">Get out in the transport's hex</button>`;
      return html + '</div>';
    }
    if (isTransport(u)) {
      const cargo = cargoOf(u);
      return `<div class="transport"><h3>Passengers ${cargo.length}/${transportCapacity(u)} ${help}</h3>${cargo.length ? cargo.map(row).join('') : '<div class="muted">Empty</div>'}</div>`;
    }
    const rides = can && o?.kind !== 'embark' ? transportsFor(u) : [];
    if (!rides.length) return '';
    return `<div class="transport"><h3>Transport ${help}</h3>${rides.map((t) => `<button data-board="${t.id}">Board ${label(t.id)}</button>`).join(' ')}</div>`;
  }

  function renderUnitList() {
    if (!view) return;
    const own = view.units.filter((u) => u.side === view!.side);
    $('unit-list').innerHTML = own
      .map((u) => {
        const o = view!.orders[u.id];
        const t = unitType(u);
        return `<div class="unit-row ${u.id === selectedId ? 'sel' : ''} ${mine(u) ? '' : 'locked'}" data-id="${u.id}">
          <span class="nm">${forceDot(u.owner)}${label(u.id)}${u.carriedBy ? ' <span class="muted">(aboard)</span>' : ''}</span><span class="muted">${u.hp}/${t.hp}</span>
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
          case 'bombard': return `<div class="${ownSide(e.attackerId) ? 'good' : 'bad'}">${label(e.attackerId)} shells hex ${e.aim.q}, ${e.aim.r}: ${shellSummary(e.shells)}, damage <b>${e.damage}</b></div>`;
          case 'advance': return `<div>${label(e.unitId)}: advanced into the captured hex</div>`;
          case 'embark': return `<div>${label(e.unitId)}: boarded ${label(e.transportId)}</div>`;
          case 'disembark': return `<div>${label(e.unitId)}: got out of ${label(e.transportId)}</div>`;
          case 'bailOut': return `<div class="${ownSide(e.unitId) ? 'bad' : 'good'}">${label(e.unitId)}: bailed out of the destroyed ${label(e.transportId)}</div>`;
          case 'passengerHit': return `<div class="${ownSide(e.unitId) ? 'bad' : 'good'}">${label(e.unitId)}: hit inside ${label(e.transportId)}, damage <b>${e.damage}</b></div>`;
          case 'transportFailed': return `<div class="muted">${label(e.unitId)}: ${label(e.transportId)}, ${TRANSPORT_FAIL_TEXT[e.reason]}</div>`;
          case 'retreat': return `<div class="${ownSide(e.unitId) ? 'bad' : 'good'}">${label(e.unitId)}: retreated after losses</div>`;
          case 'attackFailed': return `<div class="muted">${label(e.attackerId)}: attack failed, ${FAIL_TEXT[e.reason]}</div>`;
          case 'destroyed': return `<div class="${ownSide(e.unitId) ? 'bad' : 'good'}"><b>${label(e.unitId)}: destroyed</b></div>`;
          case 'heal': return `<div class="good">${label(e.unitId)}: recovered ${e.amount} HP in ${escapeHtml(keyPointName(e.keyPointId))}</div>`;
          case 'capture': return `<div class="${e.side === view!.side ? 'good' : 'bad'}"><b>${escapeHtml(keyPointName(e.keyPointId))}</b> ${captureText(e)}</div>`;
        }
      })
      .join('');
  }

  function renderTopbar() {
    if (!view) return;
    const limit = view.victory.turnLimit ? ` / ${view.victory.turnLimit}` : '';
    $('turn').textContent = phase === 'lobby' ? (isMobile ? 'Choose forces' : '· choosing forces') : isMobile ? `Turn ${view.turn}${limit}` : `· turn ${view.turn}${limit}`;
    $('slots').innerHTML = slots
      .map((s) => {
        const free = !s.player && canTake(s.id);
        const me = myForces.includes(s.id);
        return `<span class="chip ${me ? 'me' : ''} ${s.ready ? 'ready' : ''} ${free ? 'free' : ''}" ${free ? `data-force="${s.id}" title="Take this force"` : ''}>${forceDot(s.id)}${s.name}: ${me ? 'you' : s.player ?? 'free'}${s.ready ? ' ✓' : ''}</span>`;
      })
      .join('');
    document.title = `Wargame: ${view.name}`;
    $('battle-name').textContent = view.name;
    renderForces();
    renderLobby();
    const btn = $<HTMLButtonElement>('ready');
    btn.disabled = !myForces.length || phase !== 'battle' || view.status !== 'orders';
    btn.textContent = myReady() ? (isMobile ? 'Waiting… (cancel)' : 'Waiting for others… (cancel)') : 'End orders';
    btn.classList.toggle('waiting', myReady());
    const sel = selected();
    const free = slots.filter((s) => !s.player).length;
    $('hint').textContent = phase === 'lobby'
      ? `Map preview (${free} force${free === 1 ? '' : 's'} still free). ${isMobile ? 'Tap' : 'Click'} a battalion to see it.`
      : isMobile
      ? (!myForces.length ? 'Spectator' : myReady() ? 'Orders sent. Waiting for others.' : sel && mine(sel) ? (hasAbility(sel, 'areaFire') ? 'Tap a hex in range to aim, tap again to fire. Long press: hex menu' : 'Tap a hex to move, an enemy to attack. Long press: hex menu') : 'Tap: select. Long press: hex menu. Drag: pan, pinch: zoom')
      : !myForces.length ? 'You hold no force: you are a spectator. Take a free force in the top bar if a player has left.' : myReady() ? 'Orders sent. The turn runs when everyone is ready.' : sel && mine(sel) && hasAbility(sel, 'areaFire') ? 'Left click a hex in the shaded range to shell it (fog too), an adjacent hex to move; no order = defend. Del cancels, Esc deselects' : sel && mine(sel) ? 'Left click a hex to move, an enemy to attack; no order = defend. Del cancels the order, Esc deselects. Right click: hex menu, right drag: pan, wheel: zoom' : 'Left click: select. Right click: hex menu, right drag: pan, wheel: zoom';
    const ov = $('overlay');
    // The result is a small banner, not a modal: the battlefield stays visible and can still be inspected.
    if (view.status === 'orders') resultClosed = false;
    ov.hidden = phase === 'lobby' || view.status === 'orders' || resultClosed || !!replay;
    if (!ov.hidden) {
      ov.innerHTML = `<div class="box"><button class="x" id="result-close" title="Hide">✕</button><h1>${view.status === 'won' ? 'Victory!' : 'Defeat'}</h1>${view.victory.reason ? `<p class="reason">${view.victory.reason}</p>` : ''}<button class="primary" id="again">New battle</button></div>`;
      document.getElementById('again')!.addEventListener('click', () => link.send({ t: 'restart' }));
      document.getElementById('result-close')!.addEventListener('click', () => { resultClosed = true; renderTopbar(); });
    }
  }

  /** May I take this force now? (free, and under the per-player limit) */
  const canTake = (id: string) => !takeForceError(id, slots, myForces, forceLimit);
  const holderText = (s: SlotStatus) => (myForces.includes(s.id) ? 'you' : s.player ?? 'free');

  /** Forces block in the Battalions tab (mobile, where the top bar has no room for the force chips). */
  function renderForces() {
    $('forces').innerHTML = slots
      .map((s) => `<div class="force-row ${myForces.includes(s.id) ? 'me' : ''}">${forceDot(s.id)}<span class="nm">${s.name}</span>
        <span class="muted">${holderText(s)}${s.ready ? ' ✓' : ''}</span>
        ${!s.player && canTake(s.id) ? `<button data-force="${s.id}">Take</button>` : ''}</div>`)
      .join('');
  }

  /**
   * Lobby: a card per force over the map, with an icon per battalion (taken forces too); clicking an icon
   * shows the battalion's properties in the card. "View map" hides the cards to look at the map, "Back" returns.
   */
  function renderLobby() {
    const ov = $('lobby');
    ov.hidden = phase !== 'lobby' || lobbyPreview;
    $('lobby-back').hidden = phase !== 'lobby' || !lobbyPreview;
    if (ov.hidden || !view) return;
    ov.style.top = `${$('topbar').getBoundingClientRect().bottom}px`;
    const taken = slots.filter((s) => s.player).length;
    const limitText = forceLimit === null ? 'You may take as many forces as you like.' : `You may hold up to ${forceLimit} force${forceLimit === 1 ? '' : 's'} (${myForces.length}/${forceLimit}).`;
    const freeToTake = slots.filter((s) => !s.player && canTake(s.id));
    const goals = view.victory.objectives.map((o) => `<li>${escapeHtml(describeObjective(o, view!.victory.turnLimit, view!.map))}</li>`).join('');
    const inspected = lobbyUnit ? unitById(lobbyUnit) : undefined;
    const card = (s: SlotStatus) => {
      const me = myForces.includes(s.id);
      const units = view!.units.filter((u) => u.side === 'players' && u.owner === s.id);
      const btn = me
        ? '<button data-release="' + s.id + '">Give back</button>'
        : !s.player ? `<button class="primary" data-force="${s.id}" ${canTake(s.id) ? '' : 'disabled title="Limit reached"'}>Take</button>` : '';
      const icons = units.map((u) => `<button class="unit-icon ${u.id === lobbyUnit ? 'sel' : ''}" data-unit="${u.id}" title="${label(u.id)}">
          <svg viewBox="-25 -21 50 40">${drawCounter(u, { at: { x: 0, y: 0 }, tint: forceTint(s.id) })}</svg><span>${UNIT_TYPES[u.type].short}</span></button>`).join('');
      const details = inspected?.owner === s.id
        ? `<div class="lobby-unit"><div class="lobby-unit-head"><h2>${label(inspected.id)}</h2><button class="ghost" data-show="${inspected.id}">Show on map</button><button class="x" data-unit="${inspected.id}" title="Close">✕</button></div>
            <div class="muted">${UNIT_TYPES[inspected.type].name}</div>${unitStatsHtml(inspected)}</div>`
        : '';
      return `<div class="lobby-card ${me ? 'me' : ''} ${s.player && !me ? 'taken' : ''}" style="--tint:${forceTint(s.id)}">
        <div class="lobby-card-head">${forceDot(s.id)}<b>${s.name}</b><span class="muted">${holderText(s)} · ${units.length} battalion${units.length === 1 ? '' : 's'}</span>${btn}</div>
        <div class="unit-icons">${icons}</div>${details}</div>`;
    };
    const html = `<div class="lobby-box">
      <div class="lobby-top"><div><h1>${view.name}</h1><div class="muted">Choose your forces. The battle starts when every force is taken: <b>${taken} of ${slots.length}</b>. ${limitText}</div></div>
        <div class="lobby-actions"><select id="lobby-builtin" title="Start the lobby on a built-in map">${builtinOptions(view.name)}</select><button id="lobby-map" class="ghost">View map</button></div></div>
      ${goals ? `<div class="lobby-goals"><span class="muted">Objectives:</span><ul>${goals}</ul></div>` : ''}
      ${freeToTake.length > 1 && (forceLimit === null || forceLimit - myForces.length > 1) ? '<button class="lobby-all" data-take-all>Take all free forces</button>' : ''}
      <div class="lobby-cards">${slots.map(card).join('')}</div>
      <div class="muted lobby-tip">${isMobile ? 'Tap' : 'Click'} a battalion icon to see its properties.</div></div>`;
    if (html !== lastLobbyHtml) { ov.innerHTML = html; lastLobbyHtml = html; }
  }
  /** Options of the built-in maps menu in the lobby; a loaded file shows as "Custom map". */
  const builtinOptions = (current: string) => {
    const known = Object.values(BUILTIN_SCENARIOS).some((sc) => sc.name === current);
    return (known ? '' : '<option value="" selected disabled>Custom map</option>')
      + Object.entries(BUILTIN_SCENARIOS).map(([id, sc]) => `<option value="${id}" ${sc.name === current ? 'selected' : ''}>${sc.name}</option>`).join('');
  };
  // Picking a built-in map restarts the room on it (back to an empty lobby for everyone).
  $('lobby').addEventListener('change', (e) => {
    const el = e.target as HTMLSelectElement;
    if (el.id !== 'lobby-builtin') return;
    const sc = BUILTIN_SCENARIOS[el.value];
    if (sc) link.send({ t: 'restart', scenario: sc });
  });
  let lobbyPreview = false;
  /** Battalion whose properties are open in the lobby. */
  let lobbyUnit: string | null = null;
  let lastLobbyHtml = '';
  $('lobby').addEventListener('click', (e) => {
    const el = e.target as Element;
    const release = el.closest<HTMLElement>('[data-release]');
    if (release) return link.send({ t: 'takeForce', force: release.dataset.release!, take: false });
    if (el.closest('[data-take-all]')) {
      let room = forceLimit === null ? Infinity : forceLimit - myForces.length;
      for (const s of slots) if (!s.player && room-- > 0) link.send({ t: 'takeForce', force: s.id, take: true });
      return;
    }
    if (el.closest('#lobby-map')) { lobbyPreview = true; return render(); }
    const show = el.closest<HTMLElement>('[data-show]');
    if (show) { lobbyPreview = true; selectUnit(show.dataset.show!); return render(); }
    const icon = el.closest<HTMLElement>('[data-unit]');
    if (icon) { lobbyUnit = lobbyUnit === icon.dataset.unit ? null : icon.dataset.unit!; render(); }
  });
  $('lobby-back').addEventListener('click', () => { lobbyPreview = false; render(); });

  /** Switching between the lobby and the battle. */
  function enterPhase(p: RoomPhase) {
    phase = p;
    lobbyPreview = false;
    lobbyUnit = null;
    document.body.classList.toggle('lobby', p === 'lobby');
    selectUnit(null);
    if (isMobile) {
      sheetTab = p === 'lobby' ? 'unit' : 'list';
      sheetOpen = false;
      applySheet();
    }
  }
  enterPhase('lobby');

  // Taking a free force: a chip in the top bar, a button in the Forces block or in the lobby.
  document.addEventListener('click', (e) => {
    const el = (e.target as Element).closest<HTMLElement>('[data-force]');
    if (el) link.send({ t: 'takeForce', force: el.dataset.force!, take: true });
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
    /** Hexes our side sees right now in the replay (updated as units move or are removed). */
    visible: Set<string>;
    /** Units sliding between hexes: the hex being entered and how far along (0..1), for fading enemies in and out of the fog. */
    entering: Map<string, { to: Hex; t: number }>;
    /** Extra SVG drawn on top of units for the current frame (lines, damage numbers). */
    fx: string;
    /** Who holds each key point at this moment of the replay (they change hands at the end of the turn). */
    kpControl: Map<string, KeyPoint['control']>;
    raf: number;
  }
  interface Step { dur: number; caption: string; frame?: (t: number) => void; end?: () => void }

  const lerp = (a: { x: number; y: number }, b: { x: number; y: number }, t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

  function floater(p: { x: number; y: number }, text: string, cls: string, t: number, dy = 0) {
    const op = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
    return `<text class="fl ${cls}" x="${p.x.toFixed(1)}" y="${(p.y - 26 + dy - 16 * t).toFixed(1)}" opacity="${op.toFixed(2)}">${text}</text>`;
  }

  /**
   * Hexes our side sees with the replay's units where they stand now. A unit keeps its vision until its counter is removed
   * (the destroyed step), even if its hit points already dropped to 0 in the attack before.
   */
  function replayVision(units: Map<string, Unit>): Set<string> {
    const own = [...units.values()].filter((u) => u.side === view!.side).map((u) => (u.hp > 0 ? u : { ...u, hp: 1 }));
    return visibleHexes(view!.map, own, view!.side);
  }

  /** How opaque a unit's counter is in this replay frame: enemies show only inside our vision and fade in/out as they cross its edge. */
  function replayOpacity(r: Replay, u: Unit): number {
    const base = r.opacity.get(u.id) ?? 1;
    if (u.side === view!.side) return base;
    const here = r.visible.has(hexKey(u.pos));
    const step = r.entering.get(u.id);
    if (!step) return here ? base : 0;
    const there = r.visible.has(hexKey(step.to));
    if (here === there) return here ? base : 0;
    return base * (there ? step.t : 1 - step.t);
  }

  /**
   * One frame of an assault: no projectile. The attacker's counter draws back, lunges into the target hex, strikes
   * (the target shakes, damage lands) and returns home. `hit` applies the damage once, at the moment of contact.
   */
  function assaultFrame(r: Replay, e: Extract<TurnEvent, { type: 'attack' }>, t: number, hit: () => void, shown: (id: string) => boolean): string {
    const att = r.units.get(e.attackerId), tgt = r.units.get(e.targetId);
    if (!att || !tgt) { r.at.delete(e.attackerId); r.at.delete(e.targetId); return ''; }
    const a = hexCenter(att.pos), b = hexCenter(tgt.pos);
    const WIND = 0.2, STRIKE = 0.38, HOLD = 0.62;
    // How far along the line to the target the attacker's counter stands: back a little, then deep into the target hex.
    let k: number;
    if (t < WIND) k = -0.12 * ease(t / WIND);
    else if (t < STRIKE) k = -0.12 + 0.77 * ((t - WIND) / (STRIKE - WIND)) ** 2;
    else if (t < HOLD) k = 0.65 - 0.05 * ((t - STRIKE) / (HOLD - STRIKE));
    else k = 0.6 * (1 - ease((t - HOLD) / (1 - HOLD)));
    if (t >= 1) r.at.delete(e.attackerId);
    else r.at.set(e.attackerId, lerp(a, b, k));
    if (t < STRIKE) return '';
    hit();
    const tt = (t - STRIKE) / (1 - STRIKE);
    // The defender's counter is jolted away from the blow and settles.
    if (t < HOLD && e.damage > 0) {
      const amp = 4 * (1 - (t - STRIKE) / (HOLD - STRIKE)) * Math.sin((t - STRIKE) * 90);
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      r.at.set(e.targetId, { x: b.x + ((b.x - a.x) / d) * amp, y: b.y + ((b.y - a.y) / d) * amp });
    } else r.at.delete(e.targetId);
    // Clash marks where the counters meet.
    const c = lerp(a, b, 0.62);
    const op = Math.max(0, 1 - tt * 1.6);
    const len = 7 + 8 * Math.min(1, tt * 3);
    let fx = `<g class="clash ${knownUnits.get(e.attackerId)?.side === view?.side ? 'own' : 'enemy'}" opacity="${op.toFixed(2)}">`;
    for (const ang of [Math.PI / 4, -Math.PI / 4, 0]) {
      const dx = Math.cos(ang) * len, dy = Math.sin(ang) * len;
      fx += `<line x1="${(c.x - dx).toFixed(1)}" y1="${(c.y - dy).toFixed(1)}" x2="${(c.x + dx).toFixed(1)}" y2="${(c.y + dy).toFixed(1)}"/>`;
    }
    fx += '</g>';
    fx += floater(b, e.damage > 0 ? `−${e.damage}` : 'miss', e.damage > 0 ? 'fl-dmg' : 'fl-miss', tt);
    if (e.damage > 0 && shown(e.attackerId)) fx += floater(a, `dealt ${e.damage}`, 'fl-dealt', tt, -4);
    return fx;
  }

  function startReplay(rec: TurnRecord) {
    stopReplay();
    const units = new Map(rec.start.map((u) => [u.id, structuredClone(u)]));
    const kpControl = new Map((view!.map.keyPoints ?? []).map((k) => [k.id, k.control]));
    // Roll the key points back to how they stood before this turn's captures.
    for (const e of [...rec.events].reverse()) if (e.type === 'capture') kpControl.set(e.keyPointId, e.from);
    const r: Replay = { units, at: new Map(), opacity: new Map(), visible: replayVision(units), entering: new Map(), fx: '', raf: 0, kpControl };
    const seeAgain = () => { r.visible = replayVision(r.units); };
    /** Slide a unit between two hexes; on arrival it stands in the new hex and our vision is recomputed. */
    const slide = (id: string, from: Hex, to: Hex) => ({
      frame: (t: number) => { r.at.set(id, lerp(hexCenter(from), hexCenter(to), ease(t))); r.entering.set(id, { to, t }); },
      end: () => { const u = r.units.get(id); if (u) u.pos = to; r.at.delete(id); r.entering.delete(id); seeAgain(); },
    });
    /** Is this unit's counter on screen now (hidden enemies get no floating text that would give them away)? */
    const shown = (id: string) => { const u = r.units.get(id); return !!u && replayOpacity(r, u) > 0; };
    const posOf = (id: string) => r.at.get(id) ?? (r.units.get(id) ? hexCenter(r.units.get(id)!.pos) : null);
    const steps: Step[] = [];

    for (const e of rec.events) {
      switch (e.type) {
        case 'move': {
          let prev = e.from;
          for (const h of e.path) {
            const from = prev;
            prev = h;
            steps.push({ dur: 230, caption: `${label(e.unitId)}: moving`, ...slide(e.unitId, from, h) });
          }
          steps.push({ dur: 150, caption: `${label(e.unitId)}: moving` });
          break;
        }
        case 'moveBlocked':
          steps.push({
            dur: 700, caption: `${label(e.unitId)}: stopped, ${BLOCK_TEXT[e.reason]}`,
            frame: (t) => { const p = shown(e.unitId) ? posOf(e.unitId) : null; r.fx = p ? floater(p, 'stop', 'fl-stop', t) : ''; },
          });
          break;
        case 'advance':
        case 'retreat': {
          steps.push({
            dur: 400, caption: `${label(e.unitId)}: ${e.type === 'advance' ? 'advances into the captured hex' : 'retreats after losses'}`,
            ...slide(e.unitId, e.from, e.to),
          });
          break;
        }
        case 'attack': {
          let applied = false;
          const own = knownUnits.get(e.attackerId)?.side === view?.side;
          const verb = e.returnFire ? 'returns fire at' : e.assault ? 'assaults' : '→';
          const hit = () => {
            if (applied) return;
            applied = true;
            const u = r.units.get(e.targetId);
            if (u) u.hp = Math.max(0, u.hp - e.damage);
          };
          const caption = `${label(e.attackerId)} ${verb} ${label(e.targetId)}: ${e.hits} of ${e.shots} hit${e.rerolled ? ` (${e.rerolled} misses rerolled)` : ''}, ${e.saved} saved by armor, damage ${e.damage}`;
          if (e.assault) {
            steps.push({ dur: 1300, caption, frame: (t) => { r.fx = assaultFrame(r, e, t, hit, shown); }, end: () => { hit(); r.at.delete(e.attackerId); r.at.delete(e.targetId); r.fx = ''; } });
            break;
          }
          steps.push({
            dur: 1100,
            caption,
            frame: (t) => {
              const a = posOf(e.attackerId), b = posOf(e.targetId);
              if (!a || !b) { r.fx = ''; return; }
              let fx = `<line class="fire-line ${own ? 'own' : 'enemy'}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" opacity="${t < 0.8 ? 0.9 : (1 - t) * 4.5}"/>`;
              if (t < 0.35) { const p = lerp(a, b, t / 0.35); fx += `<circle class="shell" cx="${p.x}" cy="${p.y}" r="4"/>`; }
              else {
                const tt = (t - 0.35) / 0.65;
                hit();
                fx += `<circle class="burst" cx="${b.x}" cy="${b.y}" r="${(8 + 18 * tt).toFixed(1)}" opacity="${(1 - tt).toFixed(2)}"/>`;
                fx += floater(b, e.damage > 0 ? `−${e.damage}` : 'miss', e.damage > 0 ? 'fl-dmg' : 'fl-miss', tt);
                if (e.damage > 0 && shown(e.attackerId)) fx += floater(a, `dealt ${e.damage}`, 'fl-dealt', tt, -4);
              }
              r.fx = fx;
            },
            end: () => { hit(); r.fx = ''; },
          });
          break;
        }
        case 'bombard': {
          // Shells fly one after another from the guns to where each fell; scattered ones veer off to a neighbouring hex.
          const own = knownUnits.get(e.attackerId)?.side === view?.side;
          const applied = new Set<number>();
          const land = (i: number) => {
            if (applied.has(i)) return;
            applied.add(i);
            const s = e.shells[i];
            const u = s.targetId ? r.units.get(s.targetId) : undefined;
            if (u) u.hp = Math.max(0, u.hp - s.damage);
          };
          const n = e.shells.length;
          const FLIGHT = 0.5;
          steps.push({
            dur: 900 + 350 * n,
            caption: `${label(e.attackerId)} shells hex ${e.aim.q}, ${e.aim.r}: ${shellSummary(e.shells)}, damage ${e.damage}`,
            frame: (t) => {
              const a = posOf(e.attackerId) ?? hexCenter(e.aim);
              const aimC = hexCenter(e.aim);
              let fx = `<g class="aim-mark replay"><circle cx="${aimC.x}" cy="${aimC.y}" r="14"/></g>`;
              e.shells.forEach((s, i) => {
                const start = (i / n) * (1 - FLIGHT);
                const k = (t - start) / FLIGHT;
                if (k <= 0) return;
                const b = hexCenter(s.at);
                if (k < 0.55) {
                  // Arc: rises toward the aimed hex, the scattered shell bends to where it really lands.
                  const kk = k / 0.55;
                  const p = lerp(a, lerp(aimC, b, kk * kk), kk);
                  fx += `<circle class="shell" cx="${p.x}" cy="${(p.y - Math.sin(Math.PI * kk) * 40).toFixed(1)}" r="4"/>`;
                  return;
                }
                land(i);
                const tt = Math.min(1, (k - 0.55) / 0.45);
                fx += `<circle class="burst ${s.scattered ? 'scattered' : ''}" cx="${b.x}" cy="${b.y}" r="${(8 + 22 * tt).toFixed(1)}" opacity="${(1 - tt).toFixed(2)}"/>`;
                const text = s.targetId ? (s.damage > 0 ? `−${s.damage}` : s.hit ? 'saved' : 'miss') : s.scattered ? 'scatter' : '';
                if (text) fx += floater(b, text, s.damage > 0 ? 'fl-dmg' : 'fl-miss', tt, -14 * (i % 2));
              });
              if (t > 0.6 && e.damage > 0 && own && shown(e.attackerId)) fx += floater(a, `dealt ${e.damage}`, 'fl-dealt', (t - 0.6) / 0.4, -4);
              r.fx = fx;
            },
            end: () => { e.shells.forEach((_, i) => land(i)); r.fx = ''; },
          });
          break;
        }
        case 'embark': {
          const sl = slide(e.unitId, e.from, e.to);
          steps.push({
            dur: 450, caption: `${label(e.unitId)}: boards ${label(e.transportId)}`, frame: sl.frame,
            end: () => { sl.end(); const u = r.units.get(e.unitId); if (u) u.carriedBy = e.transportId; seeAgain(); },
          });
          break;
        }
        case 'disembark': {
          const sl = slide(e.unitId, e.from, e.to);
          const out = () => { const u = r.units.get(e.unitId); if (u?.carriedBy) { delete u.carriedBy; u.pos = e.from; } };
          steps.push({ dur: 450, caption: `${label(e.unitId)}: gets out of ${label(e.transportId)}`, frame: (t) => { out(); sl.frame(t); }, end: () => { out(); sl.end(); } });
          break;
        }
        case 'passengerHit': {
          let applied = false;
          const hit = () => { if (applied) return; applied = true; const u = r.units.get(e.unitId); if (u) u.hp = Math.max(0, u.hp - e.damage); };
          // The passenger has no counter: the number floats over its transport (or where it stood).
          const at = () => (r.units.get(e.transportId) ? posOf(e.transportId) : r.units.get(e.unitId) ? hexCenter(r.units.get(e.unitId)!.pos) : null);
          steps.push({
            dur: 700, caption: `${label(e.unitId)}: hit inside ${label(e.transportId)}, damage ${e.damage}`,
            frame: (t) => { hit(); const p = at(); r.fx = p ? floater(p, `−${e.damage} aboard`, 'fl-dmg', t, 14) : ''; },
            end: () => { hit(); r.fx = ''; },
          });
          break;
        }
        case 'bailOut': {
          const out = () => { const u = r.units.get(e.unitId); if (u?.carriedBy) { delete u.carriedBy; u.pos = e.at; seeAgain(); } };
          steps.push({
            dur: 600, caption: `${label(e.unitId)}: bails out of the destroyed ${label(e.transportId)}`,
            frame: (t) => { out(); const p = shown(e.unitId) ? posOf(e.unitId) : null; r.fx = p ? floater(p, 'bailed out', 'fl-stop', t) : ''; },
            end: () => { out(); r.fx = ''; },
          });
          break;
        }
        case 'transportFailed':
          steps.push({
            dur: 600, caption: `${label(e.unitId)}: ${label(e.transportId)}, ${TRANSPORT_FAIL_TEXT[e.reason]}`,
            frame: (t) => { const u = r.units.get(e.unitId); const p = u && !u.carriedBy && shown(e.unitId) ? posOf(e.unitId) : r.units.get(e.transportId) ? posOf(e.transportId) : null; r.fx = p ? floater(p, 'no', 'fl-stop', t) : ''; },
          });
          break;
        case 'attackFailed':
          steps.push({
            dur: 700, caption: `${label(e.attackerId)}: attack failed, ${FAIL_TEXT[e.reason]}`,
            frame: (t) => { const p = shown(e.attackerId) ? posOf(e.attackerId) : null; r.fx = p ? floater(p, 'no target', 'fl-stop', t) : ''; },
          });
          break;
        case 'capture': {
          const kp = view!.map.keyPoints?.find((k) => k.id === e.keyPointId);
          steps.push({
            dur: 900, caption: `${keyPointName(e.keyPointId)} ${captureText(e)}`,
            frame: (t) => { if (t >= 0.3) r.kpControl.set(e.keyPointId, e.side); r.fx = kp ? floater(hexCenter(kp.hex), e.side === view!.side ? 'captured' : 'lost', e.side === view!.side ? 'fl-dealt' : 'fl-dmg', t) : ''; },
            end: () => { r.kpControl.set(e.keyPointId, e.side); r.fx = ''; },
          });
          break;
        }
        case 'heal':
          steps.push({
            dur: 700, caption: `${label(e.unitId)}: recovers ${e.amount} HP in ${keyPointName(e.keyPointId)}`,
            frame: (t) => { const p = shown(e.unitId) ? posOf(e.unitId) : null; r.fx = p ? floater(p, `+${e.amount} HP`, 'fl-dealt', t) : ''; },
            end: () => { const u = r.units.get(e.unitId); if (u) u.hp += e.amount; r.fx = ''; },
          });
          break;
        case 'destroyed':
          steps.push({
            dur: 900, caption: `${label(e.unitId)}: destroyed`,
            frame: (t) => { r.opacity.set(e.unitId, 1 - t); const p = shown(e.unitId) ? posOf(e.unitId) : null; r.fx = p ? floater(p, 'destroyed', 'fl-dmg', t) : ''; },
            end: () => { r.units.delete(e.unitId); r.fx = ''; seeAgain(); },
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

  /** The map's key points with the control they have at this moment of the replay. */
  function replayKeyPoints(r: Replay): Pick<GameMap, 'keyPoints'> {
    return { keyPoints: view!.map.keyPoints?.map((k) => ({ ...k, control: r.kpControl.has(k.id) ? r.kpControl.get(k.id)! : k.control })) };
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
    renderKeyPointPanel();
    renderUnitPanel();
    renderObjectives();
    renderUnitList();
    renderLog();
  }
}
