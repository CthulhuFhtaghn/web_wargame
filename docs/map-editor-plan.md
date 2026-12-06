# Map editor: plan

Status: plan only, no code yet. Based on the `claude/standing-orders-1796551350` branch (PR 4: standing orders, line of sight).

Goal: a map and scenario editor in the browser client. Paint hex terrain, draw rivers and bridges on hex edges, place units of both sides, save the result as a file and start a battle on it. Works on desktop and on phones.

## 1. How the test map works today

- `packages/engine/src/scenario.ts` builds the only battle in code: `createDemoBattle(seed)`.
  - Terrain is an ASCII picture (`.` plain, `f` forest, `h` hills, `~` water), one string per odd-r offset row.
  - The river is computed from `RIVER_WEST_COL` (the river runs east of this column in each row); bridges are `[col, row]` pairs meaning "the east edge of this hex".
  - Units are `[type, col, row, owner]` tuples; ids `p1…`, `m1…` are assigned in order; HP = full.
  - Slots (`alpha`, `bravo`) and the battle name "River Bridgehead" (in `client/index.html`) are hard-coded.
- At runtime the map is `GameMap { width, height, tiles: Record<hexKey, Terrain>, rivers: edgeKey[], bridges: edgeKey[] }` in axial coordinates.
- `BattleRoom` calls `createDemoBattle()` on start and on `restart`. The offline build runs the same `BattleRoom` inside the tab (`LocalLink`).
- Victory is fixed in `resolve.ts`: all monsters dead = won, all players dead = lost.

So the runtime model already supports any map; what is missing is a file format, a loader, and a way to choose which scenario a room plays.

## 2. Scenario file format

One JSON file = one scenario (map + forces + slots). Stored with the `.wgmap.json` extension.

```jsonc
{
  "format": "wargame-scenario",
  "version": 1,
  "name": "River Bridgehead",
  "description": "Hold the west bank and take the two bridges.",
  "map": {
    "width": 16,
    "height": 12,
    // One string per row (odd-r offset), one char per hex: . plain, f forest, h hills, ~ water
    "terrain": [
      "..f.........hh..",
      ".ff..........h.."
      // ...
    ],
    // Hex edges as [col, row, dir], dir is one of E, SE, SW (the three "forward" edges,
    // so every edge has exactly one spelling)
    "rivers": [[7, 0, "E"], [7, 0, "SE"]],
    "bridges": [[8, 3, "E"]]
  },
  "slots": [
    { "id": "alpha", "name": "Commander 1" },
    { "id": "bravo", "name": "Commander 2" }
  ],
  "units": [
    { "type": "infantry", "side": "players", "owner": "alpha", "at": [2, 2] },
    { "type": "crawlers", "side": "monsters", "at": [12, 2] },
    // optional per-unit fields: "hp" (start damaged), "stance" (standing orders preset)
  ]
}
```

Why this shape:

- **Offset `[col, row]` in the file, axial inside the engine.** Offset coordinates read like a grid and survive resizing better; the loader converts with `offsetToAxial`.
- **Terrain as row strings.** Compact, readable in a diff, same legend as today. A new terrain type only needs a new letter.
- **Edges as `[col, row, dir]` with three canonical directions.** No duplicates (`a|b` vs `b|a`), easy to read. Converted to `edgeKey` on load.
- **No unit ids in the file.** The loader assigns `p1…`/`m1…` as now, so ids never clash.
- **`version`.** The loader upgrades old versions; unknown future fields are ignored.
- Victory conditions stay as they are for version 1 (see open questions). The format leaves room for an optional `"victory"` block later.

Engine API (new file `packages/engine/src/scenarioFile.ts`):

- `validateScenario(json: unknown): { ok: true; scenario: ScenarioFile } | { ok: false; errors: string[] }`: shape, size limits (for example up to 60×60 hexes and 200 units), known terrain letters and unit types, units inside the map and not on water, stack limits (`STACK_LIMIT`), bridges only on river edges, edges inside the map, `owner` pointing to an existing slot, at least one unit per side.
- `scenarioToState(s: ScenarioFile, seed): GameState` and `stateToScenario(state, meta): ScenarioFile`.
- Built-in scenarios move to `packages/engine/scenarios/*.wgmap.json`; `createDemoBattle()` becomes `scenarioToState(riverBridgehead)`. A test checks that the converted demo gives exactly the same `GameState` as the current code before the old code is deleted.

## 3. Editor screen

A separate page of the same client: `editor.html` (a second Vite entry) or `?mode=editor`. A button "Map editor" in the battle top bar, and "Test battle" / "Back to editor" between them. All texts in English.

Before the editor, the map drawing and the pan/zoom/touch code are moved out of `client/src/main.ts` (≈1000 lines) into shared modules, so the battle and the editor draw the map identically:

- `client/src/map/render.ts`: terrain, decorations, rivers, bridges, counters (takes a `GameMap` and a list of units).
- `client/src/map/input.ts`: pan, wheel zoom, pinch, tap vs drag vs long press, screen point → hex, screen point → nearest edge.

Editor state: a `ScenarioFile`-like object in memory, plus an undo stack. Everything the editor does is a pure function on that object, so it can be tested in the engine tests.

### Tools (left toolbar on desktop, bottom sheet on mobile)

| Tool | Click / tap | Drag | Notes |
|---|---|---|---|
| **Terrain brush** | Paint one hex with the chosen terrain | Paint every hex the pointer passes | Palette: plain, forest, hills, water. Brush size 1 or 3 (hex + neighbours). |
| **Fill** | Flood-fill the connected area of the same terrain | — | Handy for big forests and "start from all plain". |
| **River** | Toggle the river on the edge nearest to the pointer | Draw a continuous river along the edges the pointer crosses | Hovered edge is highlighted before clicking. Removing a river also removes its bridge. |
| **Bridge** | Toggle a bridge on a river edge | — | Only river edges are highlighted as valid. |
| **Units** | Place the chosen unit type in the hex | Drag an existing unit to another hex | Picker: side (Players / Monsters), owner slot for players (Commander 1 / 2), unit type list filtered by side, with the NATO symbol. Stack limit and water are checked; the hex flashes red if not allowed. |
| **Select / erase** | Show the hex: terrain, edges, units. Delete a unit, change its owner, HP or standing orders | — | Right click on desktop / long press on mobile opens the same hex panel from any tool. |
| **Hand** (mobile) | — | Pan | See mobile section. |

Edge picking: find the hex under the pointer, then the edge whose direction is closest to the pointer's angle from the hex centre. Near a corner this switches cleanly between edges; a drawn river follows the pointer edge by edge (same as drawing in a hex map editor). Edges on the map border are ignored.

### Map panel

- Name, description.
- Size: width and height with an anchor (grow/shrink on the east/south side by default). Units and edges that fall outside are listed and removed after a confirmation.
- "New map": size + base terrain.
- Slots: names of Commander 1 / 2 (slot ids stay `alpha`/`bravo` in v1).

### File operations

- **Autosave** of the current draft to `localStorage` after every change; on open the editor restores it.
- **Download** the scenario as `name.wgmap.json`, **Open** a file from disk, **Copy JSON** / paste for quick sharing in chat.
- **Load built-in** scenario (River Bridgehead) as a starting point.
- **Validation panel**: the result of `validateScenario`, live. Errors block "Test battle"; warnings (for example "Commander 2 has no units") don't. Clicking an error centres the map on the hex.
- **Undo / redo**: Ctrl+Z / Ctrl+Shift+Z and buttons; one stroke (press → release) is one undo step.

## 4. Starting a battle from a map

1. **Test battle (offline, works everywhere).** The editor creates a `LocalLink` with `new BattleRoom(scenario)` in the same tab and switches to the battle screen. No server needed; this is the main loop "edit → play → back to editor", with the draft untouched.
2. **Online battle.** `BattleRoom` gets a constructor parameter `scenario` and the protocol message `restart` gets an optional field: `{ t: 'restart'; scenario?: ScenarioFile }`. The server runs `validateScenario` again (the client is never trusted), then restarts the room on that map; all players get the new state. `restart` without a scenario replays the current one. Until there is a lobby there is one room, so anyone connected can switch the map; this is fine for testing and gets an owner/lobby check later.
3. **Battle title** comes from the scenario name instead of the hard-coded "River Bridgehead".
4. Later, with the lobby: a list of built-in scenarios from the server plus "Upload your own" when creating a room.

## 5. Mobile

The client already has a mobile mode (`body.mobile`, bottom sheet with tabs, tap / drag / pinch / long press). The editor follows the same layout:

- **Bottom sheet tabs**: Tools (terrain, river, bridge, fill, erase), Units (side, owner, type), Map (name, size, slots), File (open, download, test battle, validation).
- **Gestures**: in the battle one-finger drag pans, but in the editor one finger has to paint. So: one finger = use the current tool, **two fingers = pan and pinch-zoom**, long press = hex panel. A **Hand** tool button in the top bar switches one-finger drag back to panning, for people who prefer it.
- **Edge picking on touch**: no hover, so the edge under the finger is highlighted while the finger is down and applied on release; a small magnifier is not needed if the map starts at zoom ≥ 1 in river/bridge tools. Rivers drawn by dragging work the same as on desktop.
- **Big targets**: tool buttons at least 44 px; the unit list shows symbols, not only names.
- **Undo** always visible in the top bar (fat fingers make mistakes).
- **Files**: Download/Open use the standard file picker and work on iOS/Android; "Share" (Web Share API) where available.
- Both layouts are checked on every editor PR (desktop and `?ui=mobile`).

## 6. Implementation stages

Each stage is one PR and leaves the game working.

1. **Scenario format in the engine.** `ScenarioFile` type, `validateScenario`, `scenarioToState`/`stateToScenario`, River Bridgehead as JSON, tests (round trip, the demo gives the same state, each validation error). No visible change.
2. **Battle from a scenario.** `BattleRoom(scenario)`, `restart` with an optional scenario, title from the scenario, a debug "Load map file" button in the battle so a JSON file can already be played. Tests for the server-side validation.
3. **Client refactor.** Move map drawing and pan/zoom/touch out of `main.ts` into `client/src/map/`. No visible change; check desktop and mobile by hand.
4. **Editor MVP (desktop).** Editor page, terrain brush + fill, river and bridge tools, unit placement and erasing, undo/redo, autosave, download/open, validation panel, "Test battle" offline.
5. **Editor on mobile.** Bottom sheet tabs, two-finger pan, hand tool, touch edge picking, tested on a phone and with `?ui=mobile`.
6. **Polish.** Resize with anchor, brush size 3, unit HP/stance presets, copy/paste JSON, offline single-file build includes the editor, README section.

Later (not in this plan): victory conditions and objectives in the scenario, turn limit, monster AI settings per scenario, scenario list on the server and in the lobby, mirrored/random map generation.

## 7. Open questions

1. **Victory conditions**: keep "destroy all enemies" for every map, or add objectives (hold hexes, survive N turns) to the scenario format right away?
2. **Who may change the map online** before there is a lobby: anyone in the room (proposed), or only offline test battles for now?
3. **Map size limit**: 60×60 is proposed; the current map is 16×12. SVG is fine up to a few thousand hexes.
4. **Slots**: always two commanders, or should the editor allow 1–4 player slots?
