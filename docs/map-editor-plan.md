# Map editor: plan

Status: plan only, no code yet. Based on the `claude/standing-orders-1796551350` branch (PR 4: standing orders, line of sight).

Goal: a map and scenario editor in the browser client. Paint hex terrain, draw rivers and bridges on hex edges, place units of both sides grouped into forces, set objectives, save the result as a file and start a battle on it. Works on desktop and on phones.

Decisions by Egor (2026-12-06): objectives go into the scenario format now; anyone in the room may switch the map online until there is a lobby; map size is set freely (no fixed maximum); any number of commanders from 1, units are grouped into forces and each player takes one force.

## 1. How the test map works today

- `packages/engine/src/scenario.ts` builds the only battle in code: `createDemoBattle(seed)`.
  - Terrain is an ASCII picture (`.` plain, `f` forest, `h` hills, `~` water, `c` city, `s` swamp), one string per odd-r offset row.
  - The river is computed from `RIVER_WEST_COL` (the river runs east of this column in each row); bridges are `[col, row]` pairs meaning "the east edge of this hex".
  - Units are `[type, col, row, owner]` tuples; ids `p1…`, `m1…` are assigned in order; HP = full.
  - Slots (`alpha`, `bravo`) and the battle name "River Bridgehead" (in `client/index.html`) are hard-coded.
- At runtime the map is `GameMap { width, height, tiles: Record<hexKey, Terrain>, rivers: edgeKey[], bridges: edgeKey[], overlays: Record<hexKey, Overlay[]> }` in axial coordinates. In the file, `map.overlays` (optional) lists hexes per overlay: `{ "road": [[col, row], ...], "fortification": [...], "village": [...] }`. `map.keyPoints` (optional) lists key points `{ id, kind, name, at, description?, image?, control? }`; at runtime they are `GameMap.keyPoints` with an axial `hex` and the current `control`.
- `BattleRoom` calls `createDemoBattle()` on start and on `restart`. The offline build runs the same `BattleRoom` inside the tab (`LocalLink`).
- Victory is fixed in `resolve.ts`: all monsters dead = won, all players dead = lost.

So the runtime model already supports any map; what is missing is a file format, a loader, and a way to choose which scenario a room plays.

## 2. Scenario file format

One JSON file = one scenario (map + forces + objectives). Stored with the `.wgmap.json` extension.

```jsonc
{
  "format": "wargame-scenario",
  "version": 1,
  "name": "River Bridgehead",
  "description": "Hold the west bank and take the two bridges.",
  "map": {
    "width": 16,
    "height": 12,
    // One string per row (odd-r offset), one char per hex: . plain, f forest, h hills, ~ water, c city, s swamp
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
  // Player forces: any number from 1. Each player takes one force and commands its units.
  "forces": [
    {
      "id": "north",
      "name": "Northern group",
      "units": [
        { "type": "infantry", "at": [2, 2] },
        { "type": "mortars", "at": [1, 3], "hp": 3 }   // optional: "hp" (start damaged), "stance" (standing orders preset)
      ]
    },
    { "id": "south", "name": "Armoured group", "units": [{ "type": "mediumTanks", "at": [4, 6] }] }
  ],
  // Monsters are run by the AI and have no forces.
  "monsters": [
    { "type": "crawlers", "at": [12, 2] }
  ],
  // Optional: random monster groups, off the map until the battle starts (see below).
  "monsterGroups": [
    { "id": "group1", "name": "Northern pack", "units": [{ "type": "crawlers", "count": 3 }, { "type": "hermitTank", "count": 1 }] }
  ],
  "spawnZones": [
    { "id": "zone1", "name": "Forest edge", "hexes": [[10, 1], [11, 1], [11, 2]] },
    { "id": "zone2", "name": "Ford", "hexes": [[12, 6], [13, 6]] }
  ],
  "victory": {
    "turnLimit": 12,               // optional; when reached without a win, the players lose
    "objectives": [
      { "kind": "destroyAll" },
      { "kind": "hold", "name": "East bridge", "hexes": [[8, 3], [9, 3]], "atEnd": true },
      { "kind": "protect", "name": "Field hospital", "hexes": [[1, 6]] },
      { "kind": "survive", "minUnits": 3 }
    ]
  }
}
```

Why this shape:

- **Offset `[col, row]` in the file, axial inside the engine.** Offset coordinates read like a grid and survive resizing better; the loader converts with `offsetToAxial`.
- **Terrain as row strings.** Compact, readable in a diff, same legend as today. A new terrain type only needs a new letter.
- **Edges as `[col, row, dir]` with three canonical directions.** No duplicates (`a|b` vs `b|a`), easy to read. Converted to `edgeKey` on load.
- **Units live inside their force.** A force is what one player commands; at runtime a force becomes a player slot and its units get `owner = force.id`, so `canCommand` and the server keep working as now. Units of a force nobody has taken stay commandable by anyone (solo play, as today).
- **No unit ids in the file.** The loader assigns `p1…`/`m1…` as now, so ids never clash.
- **`version`.** The loader upgrades old versions; unknown future fields are ignored.
- **Objectives** (all player-side, monsters are AI). The players win when every objective is met; they lose when all their units are gone, a `protect` objective is broken, or `turnLimit` passes without a win. Kinds in v1:
  - `destroyAll`: no monsters left (today's only rule; it is the default when `victory` is missing, so old files behave as now).
  - `hold`: players' units stand in the listed hexes (all of them, or `count` of them) with no monster there. `atEnd: true` checks only when the turn limit is reached; otherwise it is met as soon as it holds at the end of a turn.
  - `protect`: a monster must never end a turn in any of these hexes.
  - `survive`: at least `minUnits` player units (or `minHpPercent` of total HP) alive at the turn limit.
  Each objective has an optional `name` shown on the map and in the battle panel. More kinds (exit units off a map edge, per-force objectives) can be added later without breaking files.
- **Random monster groups** (`monsterGroups`, `spawnZones`, `spawnZones.ts`). A group is a named list of monster types with counts that is not on the map in the file. At battle start (`scenarioToState`) the zones are shuffled and every group takes its own zone, so no two groups share one and extra zones stay empty. Units spread evenly: one per hex while there are more free hexes than units left, chosen far apart (a lone unit takes the hex nearest the middle); a group bigger than its zone fills hexes in turns up to the stack limit. Hexes with player units are skipped. Validation: at least as many zones as groups, a hex in one zone only, and every zone has room for the biggest group. Only the editor shows groups and zones (tool "Spawn zones"); the battle gets ordinary monsters, so names and zones never reach players.

Engine API (new file `packages/engine/src/scenarioFile.ts`):

- `validateScenario(json: unknown): { ok: true; scenario: ScenarioFile } | { ok: false; errors: string[] }`: shape, map size (any width/height from 1; the server has a configurable safety cap `MAX_MAP_HEXES`, only against abuse), known terrain letters and unit types, units inside the map and not on water, stack limits (`STACK_LIMIT`), bridges only on river edges, edges inside the map, at least one force, unique force ids, every force has a unit, at least one monster, objective hexes inside the map and on passable terrain.
- `scenarioToState(s: ScenarioFile, seed): GameState`, and `scenarioMapToGameMap` / `gameMapToScenarioMap` for the map part (the editor works on the `ScenarioFile` itself, so a full `stateToScenario` is not needed).
- `checkVictory(state)` moves out of `resolve.ts` into its own module and reads `state.victory` (copied from the scenario); `GameState` gets `victory` and the battle view shows the objectives and turns left.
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
| **Units** | Place the chosen unit type in the hex | Drag an existing unit to another hex | Picker: force (one of the players' forces, or Monsters), then unit type list filtered by side, with the NATO symbol. Each force has its own counter colour, so the forces are easy to tell apart. Stack limit and water are checked; the hex flashes red if not allowed. |
| **Objective** | Add / remove the hex in the selected objective | Mark several hexes | Objective hexes are drawn with a flag and the objective name. |
| **Select / erase** | Show the hex: terrain, edges, units. Delete a unit, change its owner, HP or standing orders | — | Right click on desktop / long press on mobile opens the same hex panel from any tool. |
| **Hand** (mobile) | — | Pan | See mobile section. |

Edge picking: find the hex under the pointer, then the edge whose direction is closest to the pointer's angle from the hex centre. Near a corner this switches cleanly between edges; a drawn river follows the pointer edge by edge (same as drawing in a hex map editor). Edges on the map border are ignored.

### Map panel

- Name, description.
- Size: any width and height, with an anchor (grow/shrink on the east/south side by default). Units, edges and objective hexes that fall outside are listed and removed after a confirmation. Above a few thousand hexes the editor warns that the SVG map may get slow (see the renderer note in README).
- "New map": size + base terrain.
- **Forces**: list with add, rename, delete, reorder. Deleting a force asks what to do with its units (delete or move to another force). Selecting a force highlights its units on the map. Count shown: "3 forces = up to 3 players".
- **Objectives**: list with add (pick kind), name, kind-specific fields (hexes, `atEnd`, `minUnits`), delete; turn limit field.

### File operations

- **Autosave** of the current draft to `localStorage` after every change; on open the editor restores it.
- **Download** the scenario as `name.wgmap.json`, **Open** a file from disk, **Copy JSON** / paste for quick sharing in chat.
- **Load built-in** scenario (River Bridgehead) as a starting point.
- **Validation panel**: the result of `validateScenario`, live. Errors block "Test battle"; warnings (for example "a force has only one unit", "very large map") don't. Clicking an error centres the map on the hex.
- **Load map file**: the battle screen also gets a button to start a battle from a file, so a map can be played without opening the editor.
- **Undo / redo**: Ctrl+Z / Ctrl+Shift+Z and buttons; one stroke (press → release) is one undo step.

## 4. Starting a battle from a map

1. **Test battle (offline, works everywhere).** The editor creates a `LocalLink` with `new BattleRoom(scenario)` in the same tab and switches to the battle screen. No server needed; this is the main loop "edit → play → back to editor", with the draft untouched.
2. **Online battle.** `BattleRoom` gets a constructor parameter `scenario` and the protocol message `restart` gets an optional field: `{ t: 'restart'; scenario?: ScenarioFile }`. The server runs `validateScenario` again (the client is never trusted), then restarts the room on that map; all players get the new state. `restart` without a scenario replays the current one. Until there is a lobby there is one room and anyone connected can switch the map (Egor: fine for now).
3. **Choosing a force.** Slots now come from the scenario's forces, any number. On join the server still gives a free force automatically; a new message `{ t: 'takeForce'; force: string | null }` lets a player switch to another free force (or step out and watch). The top bar shows the forces as now (name, player, ready), and a player can tap a free one to take it. The turn resolves when every connected player who holds a force is ready, as now.
4. **Battle title** comes from the scenario name instead of the hard-coded "River Bridgehead".
5. Later, with the lobby: a list of built-in scenarios from the server plus "Upload your own" when creating a room.

## 5. Mobile

The client already has a mobile mode (`body.mobile`, bottom sheet with tabs, tap / drag / pinch / long press). The editor follows the same layout:

- **Bottom sheet tabs**: Tools (terrain, river, bridge, fill, erase), Units (force, type), Map (name, size, forces, objectives), File (open, download, test battle, validation).
- **Gestures**: in the battle one-finger drag pans, but in the editor one finger has to paint. So: one finger = use the current tool, **two fingers = pan and pinch-zoom**, long press = hex panel. A **Hand** tool button in the top bar switches one-finger drag back to panning, for people who prefer it.
- **Edge picking on touch**: no hover, so the edge under the finger is highlighted while the finger is down and applied on release; a small magnifier is not needed if the map starts at zoom ≥ 1 in river/bridge tools. Rivers drawn by dragging work the same as on desktop.
- **Big targets**: tool buttons at least 44 px; the unit list shows symbols, not only names.
- **Undo** always visible in the top bar (fat fingers make mistakes).
- **Files**: Download/Open use the standard file picker and work on iOS/Android; "Share" (Web Share API) where available.
- Both layouts are checked on every editor PR (desktop and `?ui=mobile`).

## 6. Implementation stages

Each stage is one PR and leaves the game working.

1. **Scenario format in the engine** (done). `ScenarioFile` type with forces and objectives, `validateScenario`, `scenarioToState`, map conversion, River Bridgehead as JSON (two forces, `destroyAll`), tests (round trip, the demo gives the same state, each validation error). No visible change.
2. **Objectives and turn limit** (done). `checkVictory` with `destroyAll`, `hold`, `protect`, `survive` and the turn limit; objectives in `GameView`, flags on the map and an objectives block in the battle panel (desktop and mobile), "Turn 5 / 12". Monster AI heads for objective hexes when there are any. Tests for each kind.
3. **Battle from a scenario, any number of forces** (done). `BattleRoom(scenario)`, `restart` with an optional scenario, `takeForce`, force picker in the top bar, a colour tint per force on the counters, title from the scenario, "Load map file" button in the battle. Tests for the server-side validation and force switching.
4. **Client refactor** (done). Move map drawing and pan/zoom/touch out of `main.ts` into `client/src/map/`. No visible change; check desktop and mobile by hand.
5. **Editor MVP (desktop)** (done). Editor page, terrain brush + fill, river and bridge tools, forces panel and unit placement, objective tool, map size, undo/redo, autosave, download/open, validation panel, "Test battle" offline.
6. **Editor on mobile** (done). Bottom sheet tabs, two-finger pan, hand tool, touch edge picking, tested on a phone and with `?ui=mobile`.
7. **Polish.** Resize anchor, brush size 3, unit HP/stance presets, copy/paste JSON, offline single-file build includes the editor, README section.

Later (not in this plan): more monster AI settings per scenario, per-force objectives, scenario list on the server and in the lobby, mirrored/random map generation, Canvas renderer if very large maps get slow.

## 7. Monster AI and force colours

- **Monsters go for objective hexes** (Egor). When the scenario has objective hexes (`hold` or `protect`), the monster AI moves towards the nearest of them and attacks player units standing on or near them; without objective hexes it keeps today's behaviour (push west). Done in stage 2 together with objectives.
- **Force colours** (Egor). Each player force gets its own tint of the players' counter colour from a fixed palette, both in the editor and in battle. Done in stage 3 (forces in battle); the editor uses the same palette.
