// Map editor: paint terrain, draw rivers and bridges on hex edges, place units of every force,
// mark objectives, save and open scenario files, and start a test battle. Plan: docs/map-editor-plan.md.
import {
  BUILTIN_SCENARIOS, DEFAULT_SCENARIO, FORCE_TEMPLATES, FORCE_TEMPLATE_KINDS, OVERLAYS, STACK_LIMIT, UNIT_TYPES, addForce, addObjective, brushCells, cellToHex, changeForce, edgeKey,
  edgeKeyToRef, fillTerrain, hasRiver, hexKey, hexToCell, moveUnit, newScenario, paintTerrain, parseHexKey, placeTemplate, placeUnit, removeForce,
  removeUnit, resizeMap, scenarioMapToGameMap, setRiver, terrainOf, toBattleVictory, toggleBridge, toggleObjectiveHex, unitAt,
  unitsIn, validateScenario, describeObjective, hasOverlayAt, overlaysOf, setOverlay,
  addMonsterGroup, addSpawnZone, groupSize, removeMonsterGroup, removeSpawnZone, setGroupUnits, setZoneHex, zoneAt,
  KEY_POINT_KINDS, KEY_POINT_TYPES, KEY_POINT_IMAGE_MAX, keyPointAtCell, moveKeyPoint, placeKeyPoint, removeKeyPoint, toggleCaptureKeyPoint, type KeyPointKind,
  type Cell, type EdgeRef, type Objective, type ScenarioFile, type TemplateLayout, type Overlay, type Terrain, type Unit, type UnitOwner, type UnitRef,
} from '@wargame/engine';
import { edgeAtPixel, edgeSegment, hexCenter, hexCorners, mapPixelSize, pixelToHex, symbolSvg } from '../map/hexdraw.ts';
import { counterSvg, forceTint, hitAreasSvg, objectivesSvg, overlaysSvg, riversSvg, stackSvg, terrainSvg } from '../map/render.ts';
import { MapViewport } from '../map/viewport.ts';
import { keyPointEffectsHtml, keyPointGlyph, keyPointPicture, keyPointsSvg } from '../map/keyPoints.ts';
import './editor.css';

type Tool = 'terrain' | 'fill' | 'overlay' | 'river' | 'bridge' | 'keypoint' | 'unit' | 'template' | 'spawn' | 'erase' | 'objective' | 'select' | 'pan';

const TOOLS: { id: Tool; name: string; hint: string; mobileOnly?: boolean }[] = [
  { id: 'terrain', name: 'Terrain', hint: 'Paint hexes: click or drag.' },
  { id: 'fill', name: 'Fill', hint: 'Fill the connected area of the same terrain.' },
  { id: 'overlay', name: 'Overlays', hint: 'Roads, fortifications and villages lie on top of the terrain. Click or drag to add the chosen one; start on a hex that has it to remove instead.' },
  { id: 'river', name: 'River', hint: 'Click near a hex side to add or remove a river; drag along the sides to draw one.' },
  { id: 'bridge', name: 'Bridge', hint: 'Click a river to add or remove a bridge.' },
  { id: 'keypoint', name: 'Key points', hint: 'Special buildings and mission sites. Click an empty hex to add the chosen kind; click a key point to edit it, drag it to move it.' },
  { id: 'unit', name: 'Units', hint: 'Click a hex to place the chosen unit.' },
  { id: 'template', name: 'Templates', hint: 'Click a hex to place a whole ready-made force around it.' },
  { id: 'spawn', name: 'Spawn zones', hint: 'Random monster groups: each battle every group takes a random zone no other group took and spreads over it. Click or drag hexes to add them to the chosen zone, or take them out. Players never see groups or zones.' },
  { id: 'erase', name: 'Erase', hint: 'Click or drag over units to delete them.' },
  { id: 'objective', name: 'Objective', hint: 'Click hexes to add them to the chosen objective, or take them out.' },
  { id: 'select', name: 'Select', hint: 'Click a hex to see and edit it; drag a unit to move it.' },
  { id: 'pan', name: 'Hand', hint: 'Drag to move the map.', mobileOnly: true },
];
const TERRAINS: { id: Terrain; name: string }[] = [
  { id: 'plain', name: 'Plain' }, { id: 'forest', name: 'Forest' }, { id: 'hills', name: 'Hills' }, { id: 'water', name: 'Water' },
  { id: 'city', name: 'City' }, { id: 'swamp', name: 'Swamp' },
];
const OVERLAY_NAME: Record<Overlay, string> = { road: 'Road', fortification: 'Fortification', village: 'Village' };
const DRAFT_KEY = 'wg-editor-draft';
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage may be unavailable */ } },
};
/** Colours of spawn zones in the editor (cycled). */
const ZONE_COLORS = ['#e0559b', '#3fb6c9', '#e8a33d', '#9b7be0', '#68c25b', '#e06a4f', '#4f86e0', '#c9c24a'];
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ownerKey = (o: UnitOwner) => (o === 'monsters' ? 'monsters' : o.force);
const ownerOf = (key: string): UnitOwner => (key === 'monsters' ? 'monsters' : { force: key });
const sameRef = (a: UnitRef | null, b: UnitRef | null) => !!a && !!b && a.index === b.index && ownerKey(a.owner) === ownerKey(b.owner);

export function startEditor(battleHtml: string, startBattle: () => void) {
  document.title = 'Wargame: map editor';
  document.body.innerHTML = `
    <header id="topbar">
      <div class="title">Map editor<span class="long-title" id="ed-title"></span></div>
      <div class="spacer"></div>
      <button id="ed-undo" title="Undo (Ctrl+Z)">↶ <span class="long">Undo</span></button>
      <button id="ed-redo" title="Redo (Ctrl+Shift+Z)">↷ <span class="long">Redo</span></button>
      <button id="ed-exit" class="ghost" title="Back to the battle">Battle</button>
      <button id="ed-test" class="primary" title="Play this map here, in this tab">Test <span class="long">battle</span></button>
    </header>
    <main>
      <section id="map-wrap"><svg id="map"></svg><div id="toast"></div><div id="hint"></div></section>
      <aside id="side">
        <nav id="sheet-tabs"><button data-tab="tools">Tools</button><button data-tab="map">Map</button><button data-tab="file">File</button></nav>
        <div class="panel" data-tab="tools"><div id="ed-tools"></div><div id="ed-options"></div></div>
        <div class="panel" data-tab="map" id="ed-map"></div>
        <div class="panel" data-tab="file" id="ed-file"></div>
      </aside>
    </main>`;
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  // Page-wide listeners are dropped when a test battle replaces the editor in this page.
  const life = new AbortController();
  const signal = life.signal;
  const svg = $('map') as unknown as SVGSVGElement;

  // ---------- State ----------
  const loadDraft = (): ScenarioFile => {
    const raw = store.get(DRAFT_KEY);
    if (raw) {
      try { return JSON.parse(raw); } catch { /* broken draft: start from the built-in map */ }
    }
    return structuredClone(DEFAULT_SCENARIO);
  };
  let doc: ScenarioFile = loadDraft();
  let tool: Tool = 'terrain';
  let terrain: Terrain = 'forest';
  let brush: 1 | 3 = 1;
  let overlay: Overlay = 'road';
  let placeOwner = doc.forces[0]?.id ?? 'monsters';
  let placeType = 'infantry';
  let templateId = FORCE_TEMPLATES[0]?.id ?? '';
  let templateTo = 'new';
  let templateLayout: TemplateLayout = 'stack';
  let activeObjective = (doc.victory?.objectives ?? []).findIndex((o) => o.kind === 'hold' || o.kind === 'protect');
  let activeZone = doc.spawnZones?.[0]?.id ?? '';
  let groupAddType = 'crawlers';
  let selectedCell: Cell | null = null;
  let kpKind: KeyPointKind = 'command';
  /** Key point being edited (its hex). */
  let selectedKp: Cell | null = null;
  let selectedUnit: UnitRef | null = null;
  let hoverEdge: string | null = null;
  const undo: string[] = [];
  const redo: string[] = [];

  /** Record an undo step (the state before a change) and save the draft. */
  const commit = (before: string) => {
    if (before === JSON.stringify(doc)) return;
    undo.push(before);
    if (undo.length > 100) undo.shift();
    redo.length = 0;
    changed();
  };
  /** One change done right away (not a stroke). */
  const change = (fn: () => void) => {
    const before = JSON.stringify(doc);
    fn();
    commit(before);
  };
  const changed = () => {
    store.set(DRAFT_KEY, JSON.stringify(doc));
    if (!doc.forces.some((f) => f.id === placeOwner)) placeOwner = doc.forces[0]?.id ?? 'monsters';
    if (selectedUnit && !unitAt(doc, selectedUnit)) selectedUnit = null;
    render();
  };
  const restore = (from: string[], to: string[]) => {
    const prev = from.pop();
    if (!prev) return;
    to.push(JSON.stringify(doc));
    doc = JSON.parse(prev);
    selectedUnit = null;
    vp.refit();
    changed();
  };

  // ---------- Device type and the mobile bottom sheet (same rules as the battle screen) ----------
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
    if (!m && tool === 'pan') tool = 'terrain';
    vp.refit();
    render();
  }, { signal });
  let sheetTab = 'tools';
  let sheetOpen = true;
  const applySheet = () => {
    document.querySelectorAll<HTMLElement>('#side [data-tab]').forEach((el) => {
      const on = el.dataset.tab === sheetTab;
      if (el.tagName === 'BUTTON') el.classList.toggle('active', on && sheetOpen);
      else el.classList.toggle('tab-on', on && sheetOpen);
    });
  };
  $('sheet-tabs').addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('button[data-tab]');
    if (!b) return;
    sheetOpen = !(sheetOpen && sheetTab === b.dataset.tab);
    sheetTab = b.dataset.tab!;
    applySheet();
  });
  const showTab = (tab: string) => { sheetTab = tab; sheetOpen = true; applySheet(); };

  let toastTimer = 0;
  const toast = (text: string) => {
    const t = $('toast');
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => t.classList.remove('show'), 2600);
  };

  // ---------- Map: pointer → hex / edge ----------
  const toMapPixel = (x: number, y: number) => {
    const r = svg.getBoundingClientRect();
    return { px: (x - r.left) / vp.zoom, py: (y - r.top) / vp.zoom };
  };
  const cellOf = (hex: string | null): Cell | null => (hex ? hexToCell(parseHexKey(hex)) : null);
  /** River edge under a screen point, if both of its hexes are on the map. */
  const edgeAt = (x: number, y: number): EdgeRef | null => {
    const { px, py } = toMapPixel(x, y);
    const [a, b] = edgeAtPixel(px, py);
    const ca = hexToCell(a), cb = hexToCell(b);
    const inside = (c: Cell) => c[0] >= 0 && c[1] >= 0 && c[0] < doc.map.width && c[1] < doc.map.height;
    return inside(ca) && inside(cb) ? edgeKeyToRef(edgeKey(a, b)) : null;
  };
  const cellAt = (x: number, y: number): Cell | null => {
    const { px, py } = toMapPixel(x, y);
    const c = hexToCell(pixelToHex(px, py));
    return c[0] >= 0 && c[1] >= 0 && c[0] < doc.map.width && c[1] < doc.map.height ? c : null;
  };

  // ---------- Strokes: one press-drag-release is one undo step ----------
  let stroke: { before: string; last: string; mode: boolean; grab: UnitRef | null; cell: Cell | null; grabKp?: Cell } | null = null;
  let lastStrokeEnd = 0;
  const topUnit = (c: Cell) => unitsIn(doc, c).pop() ?? null;

  const applyAt = (phase: 'start' | 'move', x: number, y: number) => {
    if (!stroke) return;
    if (tool === 'river' || tool === 'bridge') {
      const e = edgeAt(x, y);
      if (!e || e.join() === stroke.last) return;
      stroke.last = e.join();
      if (tool === 'bridge') {
        if (phase === 'start') { const err = toggleBridge(doc, e); if (err) toast(err); }
      } else {
        if (phase === 'start') stroke.mode = !hasRiver(doc, e);
        setRiver(doc, e, stroke.mode);
      }
      return renderMap();
    }
    const c = cellAt(x, y);
    if (!c || c.join() === stroke.last) return;
    stroke.last = c.join();
    stroke.cell = c;
    switch (tool) {
      case 'terrain':
        for (const b of brushCells(doc, c, brush)) paintTerrain(doc, b, terrain);
        break;
      case 'fill':
        if (phase === 'start') fillTerrain(doc, c, terrain);
        break;
      case 'overlay': {
        if (phase === 'start') stroke.mode = !hasOverlayAt(doc, c, overlay);
        const err = setOverlay(doc, c, overlay, stroke.mode);
        if (err && phase === 'start') toast(err);
        break;
      }
      case 'unit':
        if (phase === 'start') {
          const err = placeUnit(doc, ownerOf(placeOwner), placeType, c);
          if (err) toast(err);
        }
        break;
      case 'template':
        if (phase === 'start') {
          const res = placeTemplate(doc, templateId, c, templateTo, templateLayout);
          if ('error' in res) toast(res.error);
          else {
            const f = doc.forces.find((x) => x.id === res.force)!;
            toast(`Placed ${f.units.length} units in force "${f.name}"`);
            placeOwner = res.force;
          }
        }
        break;
      case 'keypoint':
        if (phase === 'start') {
          if (keyPointAtCell(doc, c)) stroke.grabKp = c;
          else {
            const err = placeKeyPoint(doc, c, kpKind);
            if (err) toast(err);
          }
          if (keyPointAtCell(doc, c)) selectedKp = c;
          if (isMobile) showTab('tools');
        }
        break;
      case 'erase': {
        const u = topUnit(c);
        if (u) removeUnit(doc, u);
        break;
      }
      case 'spawn': {
        if (phase === 'start') {
          if (!doc.spawnZones?.some((z) => z.id === activeZone)) activeZone = addSpawnZone(doc);
          stroke.mode = zoneAt(doc, c)?.id !== activeZone;
        }
        const err = setZoneHex(doc, activeZone, c, stroke.mode);
        if (err && phase === 'start') toast(err);
        break;
      }
      case 'objective': {
        if (phase === 'start') {
          const o = doc.victory?.objectives[activeObjective];
          if (!o || (o.kind !== 'hold' && o.kind !== 'protect')) activeObjective = addObjective(doc, 'hold');
          stroke.mode = !objectiveHas(activeObjective, c);
        }
        if (objectiveHas(activeObjective, c) !== stroke.mode) toggleObjectiveHex(doc, activeObjective, c);
        break;
      }
      case 'select':
        if (phase === 'start') {
          selectedCell = c;
          stroke.grab = topUnit(c);
          selectedUnit = stroke.grab;
          if (isMobile) showTab('tools');
        }
        break;
    }
    renderMap();
  };
  const objectiveHas = (i: number, c: Cell) => {
    const o = doc.victory?.objectives[i];
    return !!o && (o.kind === 'hold' || o.kind === 'protect') && o.hexes.some((h) => h[0] === c[0] && h[1] === c[1]);
  };
  const endStroke = () => {
    if (!stroke) return;
    const s = stroke;
    stroke = null;
    lastStrokeEnd = Date.now();
    if (tool === 'keypoint' && s.grabKp && s.cell && s.cell.join() !== s.grabKp.join()) {
      const err = moveKeyPoint(doc, s.grabKp, s.cell);
      if (err) toast(err);
      else selectedKp = s.cell;
    }
    if (tool === 'select' && s.grab && s.cell && unitAt(doc, s.grab)) {
      const u = unitAt(doc, s.grab)!;
      if (u.at.join() !== s.cell.join()) {
        const err = moveUnit(doc, s.grab, s.cell);
        if (err) toast(err);
        else selectedCell = s.cell;
      }
    }
    commit(s.before);
    render();
  };
  const startStroke = (x: number, y: number) => {
    stroke = { before: JSON.stringify(doc), last: '', mode: true, grab: null, cell: null };
    applyAt('start', x, y);
  };

  const wrap = $('map-wrap');
  const vp = new MapViewport(wrap, svg, {
    strokeMode: () => tool !== 'pan',
    onStroke: (phase, _hex, p) => {
      if (phase === 'start') startStroke(p.x, p.y);
      else if (phase === 'move') applyAt('move', p.x, p.y);
      else endStroke();
    },
    onContext: (hex) => {
      // Right click / long press: look at the hex, whatever the tool.
      selectedCell = cellOf(hex);
      selectedUnit = selectedCell ? topUnit(selectedCell) : null;
      setTool('select');
    },
    minZoom: 0.2,
  });
  // A tap on a touch screen is a click (strokes start only when the finger moves).
  svg.addEventListener('click', (e) => {
    if (Date.now() - lastStrokeEnd < 300 || vp.moved || tool === 'pan') return;
    startStroke(e.clientX, e.clientY);
    endStroke();
  });
  // Desktop: show the hex side a river/bridge click would change.
  wrap.addEventListener('mousemove', (e) => {
    if (tool !== 'river' && tool !== 'bridge') return;
    const ed = edgeAt(e.clientX, e.clientY);
    const k = ed ? ed.join() : null;
    if (k !== hoverEdge) { hoverEdge = k; renderHover(); }
  });
  wrap.addEventListener('mouseleave', () => { hoverEdge = null; renderHover(); });

  // ---------- Rendering ----------
  const docUnits = (): Unit[] => [
    ...doc.forces.flatMap((f) => f.units.map((u, i) => ({ id: `${f.id}:${i}`, type: u.type, side: 'players' as const, owner: f.id, pos: cellToHex(u.at), hp: u.hp ?? UNIT_TYPES[u.type]?.hp ?? 1 }))),
    ...doc.monsters.map((u, i) => ({ id: `monsters:${i}`, type: u.type, side: 'monsters' as const, owner: null, pos: cellToHex(u.at), hp: u.hp ?? UNIT_TYPES[u.type]?.hp ?? 1 })),
  ].filter((u) => UNIT_TYPES[u.type]);
  const slots = () => doc.forces.map((f) => ({ id: f.id, name: f.name }));

  function renderMap() {
    const map = scenarioMapToGameMap(doc.map);
    const { w, h } = mapPixelSize(map.width, map.height);
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(h));
    vp.fit(w, h, isMobile);
    let html = terrainSvg(map) + overlaysSvg(map) + riversSvg(map);
    const victory = toBattleVictory(doc.victory, []);
    html += objectivesSvg(victory);
    html += zonesSvg();
    if (tool === 'objective') {
      const o = victory.objectives[activeObjective];
      if (o && (o.kind === 'hold' || o.kind === 'protect')) for (const hx of o.hexes) html += `<polygon class="ed-active-obj" points="${hexCorners(hx)}"/>`;
    }
    html += keyPointsSvg(map, 'tint');
    if (selectedCell) html += `<polygon class="hex-selected" points="${hexCorners(cellToHex(selectedCell))}"/>`;
    const units = docUnits();
    const stacks = new Map<string, Unit[]>();
    for (const u of units) stacks.set(hexKey(u.pos), [...(stacks.get(hexKey(u.pos)) ?? []), u]);
    const selId = selectedUnit ? `${ownerKey(selectedUnit.owner)}:${selectedUnit.index}` : null;
    for (const here of stacks.values()) {
      html += stackSvg(here, selId, (u, offset) => counterSvg(u, { tint: u.side === 'players' ? forceTint(slots(), u.owner) : undefined, selected: u.id === selId, offset }));
    }
    html += hitAreasSvg(map);
    const selKp = tool === 'keypoint' && selectedKp ? keyPointAtCell(doc, selectedKp)?.id ?? null : null;
    html += keyPointsSvg(map, 'badge', { selected: selKp });
    html += '<g id="ed-hover"></g>';
    svg.innerHTML = html;
    renderHover();
  }
  /** Spawn zones: tinted hexes with the zone's name; strong with the Spawn zones tool, faint otherwise. */
  function zonesSvg() {
    const zones = doc.spawnZones ?? [];
    if (!zones.length) return '';
    const strong = tool === 'spawn';
    let out = `<g class="ed-zones ${strong ? 'strong' : ''}" pointer-events="none">`;
    zones.forEach((z, i) => {
      const color = ZONE_COLORS[i % ZONE_COLORS.length];
      const active = strong && z.id === activeZone;
      for (const c of z.hexes) out += `<polygon class="ed-zone ${active ? 'active' : ''}" style="--zc:${color}" points="${hexCorners(cellToHex(c))}"/>`;
      if (z.hexes.length) {
        const top = [...z.hexes].sort((a, b) => a[1] - b[1] || a[0] - b[0])[0];
        const { x, y } = hexCenter(cellToHex(top));
        out += `<text class="ed-zone-label" x="${x}" y="${y - 22}" style="--zc:${color}">${esc(z.name)}</text>`;
      }
    });
    return out + '</g>';
  }
  function renderHover() {
    const g = document.getElementById('ed-hover');
    if (!g) return;
    if (!hoverEdge) { g.innerHTML = ''; return; }
    const [c, r, d] = hoverEdge.split(',');
    const ref: EdgeRef = [+c, +r, d as EdgeRef[2]];
    const [ka, kb] = (edgeFromRef(ref)).map(parseHexKey);
    const seg = edgeSegment(ka, kb);
    g.innerHTML = seg ? `<line class="ed-edge-hover" x1="${seg[0].x}" y1="${seg[0].y}" x2="${seg[1].x}" y2="${seg[1].y}"/>` : '';
  }
  const edgeFromRef = (ref: EdgeRef) => {
    const a = cellToHex([ref[0], ref[1]]);
    const d = { E: { q: 1, r: 0 }, SE: { q: 0, r: 1 }, SW: { q: -1, r: 1 } }[ref[2]];
    return [hexKey(a), hexKey({ q: a.q + d.q, r: a.r + d.r })];
  };

  function renderTools() {
    $('ed-tools').innerHTML = `<h3>Tools</h3><div class="ed-grid">${TOOLS.filter((t) => !t.mobileOnly || isMobile)
      .map((t) => `<button data-tool="${t.id}" class="${t.id === tool ? 'active' : ''}">${t.name}</button>`).join('')}</div>
      <div class="muted ed-hint">${TOOLS.find((t) => t.id === tool)!.hint}${isMobile && tool !== 'pan' ? ' Two fingers move and zoom the map.' : ''}</div>`;
    const o = $('ed-options');
    switch (tool) {
      case 'terrain':
      case 'fill':
        o.innerHTML = `<h3>Terrain</h3><div class="ed-grid">${TERRAINS.map((t) => `<button data-terrain="${t.id}" class="sw t-${t.id} ${t.id === terrain ? 'active' : ''}">${t.name}</button>`).join('')}</div>
          ${tool === 'terrain' ? `<h3>Brush</h3><div class="ed-grid"><button data-brush="1" class="${brush === 1 ? 'active' : ''}">1 hex</button><button data-brush="3" class="${brush === 3 ? 'active' : ''}">Hex + neighbours</button></div>` : ''}`;
        break;
      case 'overlay':
        o.innerHTML = `<h3>Overlay</h3><div class="ed-grid">${OVERLAYS.map((x) => `<button data-overlay="${x}" class="sw o-${x} ${x === overlay ? 'active' : ''}">${OVERLAY_NAME[x]}</button>`).join('')}</div>
          <div class="muted ed-hint">Road: half MP along the road, whatever the terrain. Fortification: +20 cover. Village: +10 cover, blocks line of sight.</div>`;
        break;
      case 'keypoint': {
        o.innerHTML = `<h3>Add</h3><div class="ed-kp-kinds">${KEY_POINT_KINDS.map((k) => `<button data-kp-kind-pick="${k}" class="${k === kpKind ? 'active' : ''}" title="${esc(KEY_POINT_TYPES[k].blurb)}"><svg viewBox="-11 -11 22 22" width="22" height="22" class="kp-badge kp-neutral"><circle class="kp-disc" r="10"/>${keyPointGlyph(k)}</svg><span>${KEY_POINT_TYPES[k].name}</span></button>`).join('')}</div>
          ${keyPointForm()}`;
        break;
      }
      case 'unit': {
        const side = placeOwner === 'monsters' ? 'monsters' : 'players';
        const types = Object.values(UNIT_TYPES).filter((t) => t.side === side);
        if (!types.some((t) => t.id === placeType)) placeType = types[0].id;
        o.innerHTML = `<h3>Place for</h3><div class="ed-grid">${[...doc.forces.map((f) => ({ id: f.id, name: f.name })), { id: 'monsters', name: 'Monsters' }]
          .map((f) => `<button data-owner="${esc(f.id)}" class="${f.id === placeOwner ? 'active' : ''}">${f.id === 'monsters' ? '' : `<span class="force-dot" style="background:${forceTint(slots(), f.id)}"></span>`}${esc(f.name)}</button>`).join('')}</div>
          <h3>Unit</h3><div class="ed-units">${types.map((t) => `<button data-type="${t.id}" class="${t.id === placeType ? 'active' : ''}"><svg viewBox="-14 -9 28 18" width="28" height="18">${symbolSvg(t.symbol)}</svg><span>${t.name}</span></button>`).join('')}</div>`;
        break;
      }
      case 'template': {
        if (templateTo !== 'new' && !doc.forces.some((f) => f.id === templateTo)) templateTo = 'new';
        const icons = (units: string[]) => units.map((u) => `<svg viewBox="-14 -9 28 18" width="22" height="14">${symbolSvg(UNIT_TYPES[u].symbol)}</svg>`).join('');
        o.innerHTML = FORCE_TEMPLATE_KINDS.map((k) => {
          const list = FORCE_TEMPLATES.filter((t) => t.kind === k.id);
          return list.length ? `<h3>${k.name}</h3><div class="ed-templates">${list.map((t) => `<button data-template="${t.id}" class="${t.id === templateId ? 'active' : ''}"
            title="${esc(t.units.map((u) => UNIT_TYPES[u].name).join(', '))}"><span>${esc(t.name)}</span><span class="ed-tpl-icons">${icons(t.units)}</span></button>`).join('')}</div>` : '';
        }).join('') + `
          <h3>Place as</h3><div class="ed-grid">${[{ id: 'new', name: 'New force' }, ...doc.forces.map((f) => ({ id: f.id, name: f.name }))]
            .map((f) => `<button data-template-to="${esc(f.id)}" class="${f.id === templateTo ? 'active' : ''}">${f.id === 'new' ? '+ ' : `<span class="force-dot" style="background:${forceTint(slots(), f.id)}"></span>`}${esc(f.name)}</button>`).join('')}</div>
          <h3>Layout</h3><div class="ed-grid"><button data-template-layout="stack" class="${templateLayout === 'stack' ? 'active' : ''}">Stacked</button><button data-template-layout="spread" class="${templateLayout === 'spread' ? 'active' : ''}">One per hex</button></div>
          <div class="muted ed-hint">Units fill the clicked hex first, then the nearest free hexes.</div>`;
        break;
      }
      case 'spawn':
        o.innerHTML = spawnPanel();
        break;
      case 'objective': {
        const list = (doc.victory?.objectives ?? []).map((ob, i) => ({ ob, i })).filter(({ ob }) => ob.kind === 'hold' || ob.kind === 'protect');
        o.innerHTML = `<h3>Objective to mark</h3>${list.length ? list.map(({ ob, i }) => `<button data-objective="${i}" class="ed-wide ${i === activeObjective ? 'active' : ''}">${esc(describeObjective(toBattleVictory({ objectives: [ob] }, []).objectives[0]))} · ${'hexes' in ob ? ob.hexes.length : 0} hex</button>`).join('') : '<div class="muted">No hold or protect objective yet: the first click adds a hold objective.</div>'}
          <div class="ed-grid" style="margin-top:8px"><button data-add-objective="hold">+ Hold</button><button data-add-objective="protect">+ Protect</button></div>
          <div class="muted ed-hint">Names, counts and the turn limit are in the Map tab.</div>`;
        break;
      }
      case 'select':
        o.innerHTML = selectedCell ? hexPanel(selectedCell) : '<div class="muted">Click a hex.</div>';
        break;
      default:
        o.innerHTML = '';
    }
  }

  function spawnPanel() {
    const groups = doc.monsterGroups ?? [];
    const zones = doc.spawnZones ?? [];
    const monsters = Object.values(UNIT_TYPES).filter((t) => t.side === 'monsters');
    const icon = (type: string) => `<svg viewBox="-14 -9 28 18" width="22" height="14">${symbolSvg(UNIT_TYPES[type]?.symbol ?? 'monster')}</svg>`;
    const groupRow = (g: (typeof groups)[number]) => `<div class="ed-obj ed-group">
      <div class="ed-row"><input data-group-name="${esc(g.id)}" value="${esc(g.name)}"><span class="muted">${groupSize(g)} u.</span><button data-group-del="${esc(g.id)}" title="Delete the group">✕</button></div>
      ${g.units.map((u) => `<div class="ed-row ed-tpl-icons">${icon(u.type)}<span class="ed-grow">${esc(UNIT_TYPES[u.type]?.name ?? u.type)}</span>
        <input type="number" min="0" max="99" value="${u.count}" data-group-count="${esc(g.id)}|${esc(u.type)}"></div>`).join('')}
      <div class="ed-row"><select data-group-add-type>${monsters.map((t) => `<option value="${t.id}" ${t.id === groupAddType ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select><button data-group-add="${esc(g.id)}">+ Add</button></div>
    </div>`;
    const zoneRow = (z: (typeof zones)[number], i: number) => `<div class="ed-row ed-zone-row ${z.id === activeZone ? 'active' : ''}">
      <button data-zone="${esc(z.id)}" class="${z.id === activeZone ? 'active' : ''}" title="Mark hexes of this zone"><span class="force-dot" style="background:${ZONE_COLORS[i % ZONE_COLORS.length]}"></span>Mark</button>
      <input data-zone-name="${esc(z.id)}" value="${esc(z.name)}"><span class="muted">${z.hexes.length} hex</span><button data-zone-del="${esc(z.id)}" title="Delete the zone">✕</button></div>`;
    const status = !groups.length && !zones.length ? 'No random groups yet.'
      : groups.length > zones.length ? `✗ ${groups.length} groups need at least ${groups.length} zones.`
      : `${groups.length} group(s), ${zones.length} zone(s): ${zones.length - groups.length} zone(s) stay empty each battle.`;
    return `<h3>Monster groups</h3>
      ${groups.length ? groups.map(groupRow).join('') : '<div class="muted">A group is a set of monsters that is not on the map: it appears in a random zone at the start of the battle.</div>'}
      <button id="ed-add-group" style="margin:6px 0 12px">+ Group</button>
      <h3>Zones</h3>
      ${zones.length ? zones.map(zoneRow).join('') : '<div class="muted">No zones yet: the first click on the map adds one.</div>'}
      <button id="ed-add-zone" style="margin:6px 0 8px">+ Zone</button>
      <div class="muted ed-hint">${status}</div>`;
  }

  /** Edit form for the selected key point. */
  function keyPointForm() {
    const kp = selectedKp ? keyPointAtCell(doc, selectedKp) : undefined;
    if (!kp) return `<div class="muted ed-hint">Effects of the chosen kind:</div><ul class="ed-kp-eff">${keyPointEffectsHtml(kpKind)}</ul>`;
    return `<h3 style="margin-top:12px">Key point at ${kp.at.join(', ')}</h3>
      <div class="ed-kp-pic">${keyPointPicture(kp)}</div>
      <div class="ed-row"><button data-kp-upload>${kp.image ? 'Change picture…' : 'Upload picture…'}</button>${kp.image ? '<button data-kp-noimage>Remove picture</button>' : ''}</div>
      <input type="file" id="ed-kp-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
      <label class="ed-field">Name <input data-kp-name maxlength="60" value="${esc(kp.name)}"></label>
      <label class="ed-field">Kind <select data-kp-kind>${KEY_POINT_KINDS.map((k) => `<option value="${k}" ${k === kp.kind ? 'selected' : ''}>${KEY_POINT_TYPES[k].name}</option>`).join('')}</select></label>
      <ul class="ed-kp-eff">${keyPointEffectsHtml(kp.kind)}</ul>
      <label class="ed-field">Held at the start by <select data-kp-control>${[['', 'Nobody'], ['players', 'Players'], ['monsters', 'Monsters']].map(([v, n]) => `<option value="${v}" ${(kp.control ?? '') === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label class="ed-field">Description <textarea data-kp-desc rows="3" maxlength="1000" placeholder="${esc(KEY_POINT_TYPES[kp.kind].blurb)}">${esc(kp.description ?? '')}</textarea></label>
      <div class="muted ed-hint">Id for objectives: ${esc(kp.id)}</div>
      <button data-kp-del>Delete key point</button>`;
  }

  /** Shrink a picture to at most 480x240 and keep it in the file as a data URL. */
  const loadPicture = async (file: File) => {
    const kp = selectedKp ? keyPointAtCell(doc, selectedKp) : undefined;
    if (!kp) return;
    let bitmap: ImageBitmap;
    try { bitmap = await createImageBitmap(file); } catch { return toast(`${file.name}: not a picture`); }
    const k = Math.min(1, 480 / bitmap.width, 240 / bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * k));
    canvas.height = Math.max(1, Math.round(bitmap.height * k));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let url = canvas.toDataURL('image/jpeg', 0.85);
    for (let q = 0.7; url.length > KEY_POINT_IMAGE_MAX && q > 0.2; q -= 0.15) url = canvas.toDataURL('image/jpeg', q);
    if (url.length > KEY_POINT_IMAGE_MAX) return toast('The picture is too big even after shrinking');
    change(() => { kp.image = url; });
  };

  function hexPanel(c: Cell) {
    const t = terrainOf(doc, c);
    const here = unitsIn(doc, c);
    const unitRow = (x: (typeof here)[number]) => {
      const ut = UNIT_TYPES[x.unit.type];
      const k = `${ownerKey(x.owner)}|${x.index}`;
      const sel = sameRef(selectedUnit, x);
      const owners = x.owner === 'monsters' ? '' : `<select data-unit-force="${k}">${doc.forces.map((f) => `<option value="${esc(f.id)}" ${ownerKey(x.owner) === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select>`;
      return `<div class="ed-unit ${sel ? 'sel' : ''}"><b>${ut?.name ?? x.unit.type}</b> <span class="muted">${x.owner === 'monsters' ? 'Monsters' : ''}</span>
        <div class="ed-row">${owners}<label>HP <input type="number" min="1" max="${ut?.hp ?? 1}" value="${x.unit.hp ?? ut?.hp ?? 1}" data-unit-hp="${k}"></label><button data-unit-del="${k}">Delete</button></div></div>`;
    };
    const ov = overlaysOf(doc, c).map((x) => OVERLAY_NAME[x].toLowerCase());
    const kp = keyPointAtCell(doc, c);
    const zone = zoneAt(doc, c);
    return `<h3>Hex ${c[0]}, ${c[1]}</h3><div>${t[0].toUpperCase() + t.slice(1)}${ov.length ? ` + ${ov.join(', ')}` : ''} · holds ${STACK_LIMIT[t]}</div>
      ${kp ? `<div class="ed-row"><span>◆ Key point: <b>${esc(kp.name)}</b></span><button data-kp-edit="${c.join(',')}">Edit</button></div>` : ''}
      ${zone ? `<div class="muted">Spawn zone "${esc(zone.name)}"</div>` : ''}
      ${here.length ? here.map(unitRow).join('') : '<div class="muted" style="margin-top:6px">No units.</div>'}`;
  }

  function renderMapTab() {
    const v = doc.victory;
    const objs = v?.objectives ?? [];
    $('ed-map').innerHTML = `
      <h3>Scenario</h3>
      <label class="ed-field">Name <input id="ed-name" value="${esc(doc.name)}"></label>
      <label class="ed-field">Description <textarea id="ed-desc" rows="2">${esc(doc.description ?? '')}</textarea></label>
      <h3>Size</h3>
      <div class="ed-row"><label>Width <input type="number" id="ed-w" min="1" value="${doc.map.width}"></label><label>Height <input type="number" id="ed-h" min="1" value="${doc.map.height}"></label><button id="ed-resize">Apply</button></div>
      <div class="muted ed-hint">Hexes are added or cut on the east and south sides.</div>
      <h3>Forces <span class="muted">· one player commands one force</span></h3>
      ${doc.forces.map((f) => `<div class="ed-row"><span class="force-dot" style="background:${forceTint(slots(), f.id)}"></span><input data-force-name="${esc(f.id)}" value="${esc(f.name)}"><span class="muted">${f.units.length} u.</span>${doc.forces.length > 1 ? `<button data-force-del="${esc(f.id)}" title="Delete the force; its units go to the first other force">✕</button>` : ''}</div>`).join('')}
      <button id="ed-add-force">+ Force</button>
      <h3 style="margin-top:14px">Objectives</h3>
      <label class="ed-field">Turn limit <input type="number" id="ed-limit" min="0" placeholder="none" value="${v?.turnLimit ?? ''}"></label>
      ${objs.length ? '' : '<div class="muted">None: the players win by destroying all monsters.</div>'}
      ${objs.map((o, i) => objectiveRow(o, i)).join('')}
      <div class="ed-grid" style="margin-top:6px">${(['destroyAll', 'hold', 'protect', 'survive', 'capture'] as const).map((k) => `<button data-add-objective="${k}">+ ${({ destroyAll: 'Destroy all', hold: 'Hold', protect: 'Protect', survive: 'Survive', capture: 'Capture' })[k]}</button>`).join('')}</div>`;
  }

  function objectiveRow(o: Objective, i: number) {
    const kind = ({ destroyAll: 'Destroy all monsters', hold: 'Hold hexes', protect: 'Keep monsters out', survive: 'Survive', capture: 'Capture key points' })[o.kind];
    let extra = '';
    if (o.kind === 'hold') {
      extra = `<label>Hold <input type="number" min="1" max="${Math.max(1, o.hexes.length)}" data-obj-count="${i}" value="${o.count ?? o.hexes.length}"> of ${o.hexes.length} hexes</label>
        <label><input type="checkbox" data-obj-atend="${i}" ${o.atEnd ? 'checked' : ''}> only at the end</label>
        <button data-obj-mark="${i}">Mark hexes</button>`;
    } else if (o.kind === 'protect') {
      extra = `<span class="muted">${o.hexes.length} hexes</span><button data-obj-mark="${i}">Mark hexes</button>`;
    } else if (o.kind === 'capture') {
      const kps = doc.map.keyPoints ?? [];
      extra = kps.length
        ? kps.map((k) => `<label><input type="checkbox" data-cap-kp="${i}|${esc(k.id)}" ${o.keyPoints.includes(k.id) ? 'checked' : ''}> ${esc(k.name)}</label>`).join('') +
          `<label>Capture <input type="number" min="1" max="${Math.max(1, o.keyPoints.length)}" data-obj-count="${i}" value="${o.count ?? o.keyPoints.length}"> of ${o.keyPoints.length}</label>
          <label><input type="checkbox" data-obj-atend="${i}" ${o.atEnd ? 'checked' : ''}> hold at the end</label>`
        : '<span class="muted">No key points on the map yet: add some with the Key points tool.</span>';
    } else if (o.kind === 'survive') {
      extra = `<label>At least <input type="number" min="1" data-obj-min="${i}" value="${o.minUnits ?? 1}"> battalions</label>`;
    }
    return `<div class="ed-obj"><div class="ed-row"><b>${kind}</b>${o.kind !== 'destroyAll' ? `<input data-obj-name="${i}" placeholder="Name" value="${esc(o.name ?? '')}">` : ''}<button data-obj-del="${i}">✕</button></div><div class="ed-row">${extra}</div></div>`;
  }

  function renderFileTab() {
    const res = validateScenario(doc);
    const errors = res.ok ? [] : res.errors;
    $('ed-file').innerHTML = `
      <h3>Check</h3>
      ${errors.length ? `<div class="ed-errors">${errors.map((e) => `<div>✗ ${esc(e)}</div>`).join('')}</div>` : '<div class="good">✓ The map is ready to play.</div>'}
      <h3 style="margin-top:14px">File</h3>
      <div class="ed-grid">
        <button id="ed-open">Open file…</button>
        <button id="ed-download">Download</button>
        <button id="ed-copy">Copy JSON</button>
        ${Object.entries(BUILTIN_SCENARIOS).map(([id, sc]) => `<button data-builtin="${id}">Load ${esc(sc.name)}</button>`).join('')}
      </div>
      <input type="file" id="ed-file-input" accept=".json,application/json" hidden>
      <div class="muted ed-hint">Files are *.wgmap.json. The draft is also kept in this browser.</div>
      <h3 style="margin-top:14px">New map</h3>
      <div class="ed-row"><label>Width <input type="number" id="ed-new-w" min="1" value="16"></label><label>Height <input type="number" id="ed-new-h" min="1" value="12"></label><button id="ed-new">Create</button></div>
      ${!import.meta.env.VITE_OFFLINE ? '<h3 style="margin-top:14px">Online</h3><button id="ed-online">Play online on this map</button><div class="muted ed-hint">Restarts the server battle on this map for everyone in it.</div>' : ''}`;
    document.querySelector<HTMLElement>('#sheet-tabs [data-tab="file"]')!.textContent = errors.length ? `File · ${errors.length} ✗` : 'File';
  }

  function render() {
    $('ed-title').textContent = doc.name;
    $<HTMLButtonElement>('ed-undo').disabled = !undo.length;
    $<HTMLButtonElement>('ed-redo').disabled = !redo.length;
    $('hint').textContent = isMobile ? '' : 'Left button: use the tool. Right click: look at a hex. Right drag: pan, wheel: zoom';
    renderMap();
    renderTools();
    // Don't rebuild a form while the user types in it (buttons and checkboxes are fine to rebuild).
    const typing = document.activeElement?.matches('input:not([type=checkbox]), textarea, select');
    if (!typing || !$('ed-map').contains(document.activeElement)) renderMapTab();
    renderFileTab();
    applySheet();
  }

  const setTool = (t: Tool) => {
    tool = t;
    hoverEdge = null;
    render();
  };

  // ---------- Panel events ----------
  document.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('button');
    if (!b || !$('side').contains(b)) return;
    const d = b.dataset;
    if (d.tool) return setTool(d.tool as Tool);
    if (d.terrain) { terrain = d.terrain as Terrain; return render(); }
    if (d.overlay) { overlay = d.overlay as Overlay; return render(); }
    if (d.brush) { brush = Number(d.brush) as 1 | 3; return render(); }
    if (d.owner) { placeOwner = d.owner; return render(); }
    if (d.type) { placeType = d.type; return render(); }
    if (d.template) { templateId = d.template; return render(); }
    if (d.templateTo) { templateTo = d.templateTo; return render(); }
    if (d.templateLayout) { templateLayout = d.templateLayout as TemplateLayout; return render(); }
    if (d.objective) { activeObjective = Number(d.objective); return render(); }
    if (d.zone) { activeZone = d.zone; return render(); }
    if (d.zoneDel) return change(() => { removeSpawnZone(doc, d.zoneDel!); if (activeZone === d.zoneDel) activeZone = doc.spawnZones?.[0]?.id ?? ''; });
    if (d.groupDel) return change(() => removeMonsterGroup(doc, d.groupDel!));
    if (d.groupAdd) return change(() => {
      const g = doc.monsterGroups?.find((x) => x.id === d.groupAdd);
      const have = g?.units.find((u) => u.type === groupAddType)?.count ?? 0;
      const err = setGroupUnits(doc, d.groupAdd!, groupAddType, have + 1);
      if (err) toast(err);
    });
    if (d.kpKindPick) { kpKind = d.kpKindPick as KeyPointKind; selectedKp = null; return render(); }
    if (d.kpEdit !== undefined) { selectedKp = d.kpEdit.split(',').map(Number) as Cell; return setTool('keypoint'); }
    if (d.kpUpload !== undefined) return $<HTMLInputElement>('ed-kp-file').click();
    if (d.kpNoimage !== undefined) return change(() => { const kp = selectedKp && keyPointAtCell(doc, selectedKp); if (kp) delete kp.image; });
    if (d.kpDel !== undefined) return change(() => { if (selectedKp) removeKeyPoint(doc, selectedKp); selectedKp = null; });
    if (d.addObjective) {
      change(() => { activeObjective = addObjective(doc, d.addObjective as Objective['kind']); });
      if (d.addObjective === 'hold' || d.addObjective === 'protect') { setTool('objective'); if (isMobile) showTab('tools'); }
      return;
    }
    if (d.objMark) { activeObjective = Number(d.objMark); setTool('objective'); if (isMobile) showTab('tools'); return; }
    if (d.objDel) return change(() => { doc.victory!.objectives.splice(Number(d.objDel), 1); if (!doc.victory!.objectives.length && !doc.victory!.turnLimit) delete doc.victory; activeObjective = -1; });
    if (d.forceDel) return change(() => removeForce(doc, d.forceDel!, doc.forces.find((f) => f.id !== d.forceDel)?.id));
    if (d.unitDel) { const [o, i] = d.unitDel.split('|'); return change(() => removeUnit(doc, { owner: ownerOf(o), index: Number(i) })); }
    if (d.builtin && BUILTIN_SCENARIOS[d.builtin]) return replaceDoc(structuredClone(BUILTIN_SCENARIOS[d.builtin]));
    switch (b.id) {
      case 'ed-add-force': return change(() => { placeOwner = addForce(doc); });
      case 'ed-add-group': return change(() => { const id = addMonsterGroup(doc); setGroupUnits(doc, id, groupAddType, 3); });
      case 'ed-add-zone': return change(() => { activeZone = addSpawnZone(doc); });
      case 'ed-resize': {
        const w = Number($<HTMLInputElement>('ed-w').value), h = Number($<HTMLInputElement>('ed-h').value);
        if (!(w >= 1 && h >= 1 && Number.isInteger(w) && Number.isInteger(h))) return toast('Width and height must be whole numbers from 1');
        if (w * h > 20000) return toast('That is more than 20000 hexes: too big for the game server');
        let removed = 0;
        change(() => { removed = resizeMap(doc, w, h); });
        vp.refit();
        render();
        if (removed) toast(`${removed} unit(s) fell off the map and were removed (Undo brings them back)`);
        return;
      }
      case 'ed-open': return $<HTMLInputElement>('ed-file-input').click();
      case 'ed-download': return download();
      case 'ed-copy':
        navigator.clipboard?.writeText(JSON.stringify(doc, null, 2)).then(() => toast('Copied'), () => toast('Copy is not allowed here'));
        return;
      case 'ed-new': {
        const w = Number($<HTMLInputElement>('ed-new-w').value), h = Number($<HTMLInputElement>('ed-new-h').value);
        if (!(w >= 1 && h >= 1 && w * h <= 20000)) return toast('Size: whole numbers from 1, at most 20000 hexes');
        return replaceDoc(newScenario(w, h));
      }
      case 'ed-online': {
        if (!checkPlayable()) return;
        store.set('wg-play-scenario', JSON.stringify(doc));
        location.hash = '';
        location.reload();
      }
    }
  }, { signal });
  /** Replace the whole map (new / open / built-in); Undo brings the old one back. */
  const replaceDoc = (next: ScenarioFile) => {
    change(() => { doc = next; });
    selectedCell = null;
    selectedUnit = null;
    activeObjective = -1;
    activeZone = doc.spawnZones?.[0]?.id ?? '';
    vp.refit();
    render();
  };
  document.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement;
    if (!$('side').contains(el)) return;
    const d = el.dataset;
    const num = Number(el.value);
    if (el.id === 'ed-name') return change(() => { doc.name = el.value.trim() || 'Untitled'; });
    if (el.id === 'ed-desc') return change(() => { if (el.value.trim()) doc.description = el.value.trim(); else delete doc.description; });
    if (el.id === 'ed-limit') return change(() => {
      doc.victory ??= { objectives: [] };
      if (num >= 1) doc.victory.turnLimit = Math.round(num); else delete doc.victory.turnLimit;
      if (!doc.victory.objectives.length && !doc.victory.turnLimit) delete doc.victory;
    });
    if (el.id === 'ed-file-input') return void openFile(el);
    if ('groupAddType' in d) { groupAddType = el.value; return; }
    if (d.groupName) return change(() => { const g = doc.monsterGroups?.find((x) => x.id === d.groupName); if (g) g.name = el.value.trim() || g.id; });
    if (d.zoneName) return change(() => { const z = doc.spawnZones?.find((x) => x.id === d.zoneName); if (z) z.name = el.value.trim() || z.id; });
    if (d.groupCount) { const [g, t] = d.groupCount.split('|'); return change(() => { setGroupUnits(doc, g, t, num); }); }
    if (el.id === 'ed-kp-file') { const f = el.files?.[0]; el.value = ''; if (f) void loadPicture(f); return; }
    const kp = selectedKp ? keyPointAtCell(doc, selectedKp) : undefined;
    if (kp && d.kpName !== undefined) return change(() => { kp.name = el.value.trim() || KEY_POINT_TYPES[kp.kind].name; });
    if (kp && d.kpDesc !== undefined) return change(() => { if (el.value.trim()) kp.description = el.value.trim(); else delete kp.description; });
    if (kp && d.kpKind !== undefined) return change(() => {
      const next = el.value as KeyPointKind;
      if (kp.name === KEY_POINT_TYPES[kp.kind].name) kp.name = KEY_POINT_TYPES[next].name;
      kp.kind = next;
    });
    if (kp && d.kpControl !== undefined) return change(() => { if (el.value === 'players' || el.value === 'monsters') kp.control = el.value; else delete kp.control; });
    if (d.capKp) { const [i, id] = d.capKp.split('|'); return change(() => { toggleCaptureKeyPoint(doc, Number(i), id); }); }
    if (d.forceName) return change(() => { const f = doc.forces.find((x) => x.id === d.forceName); if (f) f.name = el.value.trim() || f.id; });
    const obj = (k: string | undefined) => doc.victory!.objectives[Number(k)];
    if (d.objName) return change(() => { const o = obj(d.objName); if (o.kind !== 'destroyAll' || el.value) o.name = el.value.trim() || undefined; if (!o.name) delete o.name; });
    if (d.objCount) return change(() => {
      const o = obj(d.objCount);
      const total = o.kind === 'hold' ? o.hexes.length : o.kind === 'capture' ? o.keyPoints.length : 0;
      if (o.kind === 'hold' || o.kind === 'capture') { if (num >= 1 && num < total) o.count = Math.round(num); else delete o.count; }
    });
    if (d.objAtend) return change(() => { const o = obj(d.objAtend); if (o.kind === 'hold' || o.kind === 'capture') { if (el.checked) { o.atEnd = true; doc.victory!.turnLimit ??= 10; } else delete o.atEnd; } });
    if (d.objMin) return change(() => { const o = obj(d.objMin); if (o.kind === 'survive') o.minUnits = Math.max(1, Math.round(num) || 1); });
    if (d.unitHp) {
      const [o, i] = d.unitHp.split('|');
      return change(() => { const u = unitAt(doc, { owner: ownerOf(o), index: Number(i) }); if (!u) return; const max = UNIT_TYPES[u.type].hp; if (num >= 1 && num < max) u.hp = Math.round(num); else delete u.hp; });
    }
    if (d.unitForce) {
      const [o, i] = d.unitForce.split('|');
      return change(() => { selectedUnit = changeForce(doc, { owner: ownerOf(o), index: Number(i) }, el.value); });
    }
  }, { signal });

  const openFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    let json: unknown;
    try { json = JSON.parse(await file.text()); } catch { return toast(`${file.name}: not a JSON file`); }
    const res = validateScenario(json);
    // A file with problems still opens (that is what the editor is for), as long as it has the right shape.
    const j = json as Partial<ScenarioFile>;
    if (!res.ok && !(j?.map?.terrain && Array.isArray(j.forces) && Array.isArray(j.monsters))) return toast(`${file.name}: ${res.errors[0]}`);
    replaceDoc(json as ScenarioFile);
    toast(`Opened ${file.name}${res.ok ? '' : `, ${res.errors.length} problem(s): see the File tab`}`);
  };

  const fileName = () => `${doc.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'map'}.wgmap.json`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName();
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const checkPlayable = () => {
    const res = validateScenario(doc);
    if (res.ok) return true;
    toast(`Fix ${res.errors.length} problem(s) first: ${res.errors[0]}`);
    showTab('file');
    return false;
  };

  // ---------- Top bar and keys ----------
  $('ed-undo').addEventListener('click', () => restore(undo, redo));
  $('ed-redo').addEventListener('click', () => restore(redo, undo));
  $('ed-exit').addEventListener('click', () => { location.hash = ''; location.reload(); });
  $('ed-test').addEventListener('click', () => {
    if (!checkPlayable()) return;
    store.set(DRAFT_KEY, JSON.stringify(doc));
    life.abort();
    // Start the battle in this page with this map; "Back to editor" reloads the editor with the draft.
    (globalThis as { wgTestScenario?: ScenarioFile }).wgTestScenario = structuredClone(doc);
    history.replaceState(null, '', location.pathname + location.search);
    document.body.className = '';
    document.body.innerHTML = battleHtml;
    startBattle();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.target as Element).closest('input, textarea, select')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); restore(e.shiftKey ? redo : undo, e.shiftKey ? undo : redo); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); restore(redo, undo); }
  }, { signal });

  render();
}
