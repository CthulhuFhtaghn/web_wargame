# web_wargame

Online hex wargame for the browser: player battalions against monsters. The game is built with separate server and client parts from the start. Right now it has the battle screen: map, units, orders and server-side turn resolution with an animated replay.

Design documents are in [docs/](docs/).

## Running

```bash
npm install
npm run dev        # server on :8080 and client (Vite) on http://localhost:5173
npm test           # game logic tests
npm run typecheck
```

Production: `npm run build && npm start`, then open http://localhost:8080 (the server also serves the built client).

Single-file offline build: `npm run build:offline -w client` produces `client/dist-offline/wargame.html`. The server (`BattleRoom`) runs right inside the browser tab, with the same client code. Handy for quick tests without installing anything.

Every battle starts in the **lobby**: a sheet over the map with a card for each force of the scenario and an icon for each of its battalions. Click an icon, taken force or not, to see the battalion's properties; take free forces or give yours back. "View map" hides the sheet to look at the map, "Back to force selection" brings it back. The battle starts as soon as every force is taken, so a solo player simply takes them all. A player may hold any number of forces for now: the limit is one setting, `MAX_FORCES_PER_PLAYER` in `packages/engine/src/lobby.ts` (`null` = no limit), checked by the server and shown in the lobby. "New battle" and "Load map" go back to the lobby.

To play together, open the game in a second incognito tab or another browser. A player who reloads the page gets their forces back. If a player leaves mid-battle, their force's units can be commanded by the others, and anyone may take that force in the top bar (on a phone: Battalions tab, Forces). Each force's counters have their own tint.

**Load map** starts a new battle on a scenario file (`*.wgmap.json`) for everyone in the room; the server checks the file again. The map menu in the lobby does the same with a built-in map. **New battle** restarts the current map.

## Architecture

```
packages/engine   shared game logic in plain TypeScript, no DOM or network
server            authoritative server: Node + WebSocket (ws)
client            battle screen: Vite + TypeScript, map drawn in SVG
```

- **The server is the only source of truth.** It keeps the `GameState`, accepts only intentions from clients (a unit order, "ready"), validates them and resolves turns. The client decides nothing on its own.
- **Fog of war on the server.** Each player only receives a `GameView`: own units, visible enemies and own side's orders. Turn logs are filtered too, so hidden monsters don't leak over the network.
- **Shared engine.** Both server and client import `packages/engine`. The client uses it to highlight reachable hexes, preview expected damage and reject impossible orders right away; the server runs the same check again.
- **Determinism.** The RNG state lives in `GameState` and `resolveTurn` is a pure function, so the same turn always gives the same result (useful for replays, debugging and tests).
- **Turn replay.** The server keeps a turn history (`TurnRecord`: start positions plus the event log filtered by fog of war). The client recomputes nothing: it plays the log back as an animation and builds each unit's history from it.
- **Protocol** is in `packages/engine/src/protocol.ts`: JSON messages over WebSocket.

### Why this stack

- **TypeScript everywhere**: one language and shared types for server and client; rules are written once.
- **Node + ws**: a minimal real-time server that is easy to host anywhere later.
- **SVG without a framework**: enough for a map of a few hundred hexes, with clicks and highlighting for free. If maps grow or need heavier effects, the map renderer can move to Canvas/PixiJS without touching the engine or the server.
- **Vitest** for engine tests.

## Mobile

The client detects the device on load (and on resize): a touch-first device (`pointer: coarse`, no hover) or a screen narrower than 760 px gets the mobile layout. The map fills the screen and the side panel becomes a bottom sheet with tabs (Selected / Battalions / Log). Touch controls: tap = click, drag = pan, pinch = zoom, long press = hex menu. The forecast of an attack order is shown under the order in the Selected tab. Force a layout with `?ui=mobile` or `?ui=desktop`.

## Scenarios and the map editor

A battle starts from a scenario file (`*.wgmap.json`): map (terrain rows, rivers and bridges on hex edges, an overlay layer of roads, fortifications and villages, key points), player forces (players take them in the lobby), monsters and objectives. The format and its checks are in `packages/engine/src/scenarioFile.ts`, editing operations in `scenarioEdit.ts`; built-in scenarios live in `packages/engine/scenarios/`. Plan: [docs/map-editor-plan.md](docs/map-editor-plan.md).

The **map editor** opens with the **Editor** button in the battle (or `#editor` at the end of the address):

- Tools: **Terrain** (brush of 1 hex or hex + neighbours), **Fill**, **Overlays** (road, fortification or village on top of the terrain; click or drag adds, starting on a hex that has it removes), **River** (click near a hex side, or drag along the sides), **Bridge** (on a river), **Units** (pick a force or Monsters, then a unit type), **Templates** (place a whole ready-made force at once: Infantry, Mechanized or Artillery groups, as a new force or added to an existing one, stacked or one unit per hex; templates are data in `packages/engine/src/forceTemplates.ts`), **Key points** (add a Command Post, Field Hospital, Observation Tower, Supply Depot or Mission Site; click one to edit its name, kind, description, starting owner and picture, drag it to move it), **Erase**, **Objective** (mark hexes of a hold / protect objective), **Select** (look at a hex, change a unit's force or HP, delete it, drag it to another hex).
- Map tab: name, description, size (east/south sides grow or shrink), forces, turn limit and objectives. File tab: the list of problems that stop the map from being played, Open / Download / Copy JSON, the built-in map, a new empty map, and (online) "Play online on this map".
- Undo / Redo (Ctrl+Z / Ctrl+Shift+Z). The draft is kept in the browser.
- **Test battle** plays the map right in the tab (the server isn't involved); **Back to editor** returns to the draft.
- Desktop: left button uses the tool, right click looks at a hex, right drag pans, wheel zooms. Phone: one finger uses the tool, two fingers pan and zoom, a tap works as a click, long press looks at a hex; the **Hand** tool makes one finger pan.

## Rules implemented so far

- **Objectives and turn limit** (from the scenario, `packages/engine/src/victory.ts`): the players win when every objective is met. Kinds: *destroy all monsters*; *hold* hexes (at once, or at the end of the last turn); *protect* hexes (a monster ending a turn there loses the battle); *survive* (keep N battalions or a share of HP until the turn limit); *capture* key points (all or N of them, at once or at the end). The players lose when all their units are gone, an objective fails, or the turn limit passes without a win. Objective hexes have a flag on the map (gold = hold, blue = protect); the list with progress is in the Battalions panel. A scenario without objectives plays as "destroy all monsters". Two Rivers (the default map, for the first playtest): six template groups defend the town in the south-west from 24 monsters coming from the east (most of them in four random groups that take different spawn zones every battle), over two joining rivers; keep the monsters out of the town for 15 turns with at least 8 battalions left. River Bridgehead: destroy the monsters within 15 turns and keep them out of the field hospital (in the town on the west bank). Its five player forces are the five force templates, and it shows every terrain and overlay.

Unit and weapon numbers come from the design doc [docs/unit-design.md](docs/unit-design.md) and live in `packages/engine/src/data.ts`.

- **Simultaneous turns (WEGO).** Everyone gives orders and presses "End orders". When all connected commanders are ready, the monster AI gives its orders and the server resolves the turn.
- **Orders:** move or attack, one order per unit per turn. A unit without an order defends (+15 resistance).
- **Movement:** movement points and terrain costs (forest, hills; water is impassable). Entering an enemy zone of control (an adjacent hex) stops the unit. Stepping from one ZOC hex into another is forbidden; the recon's Disengage ability lifts that. Movement runs on a shared timeline: a step happens at "MP spent / total MP", so the faster unit reaches a contested hex first; on a tie the unit with more MP wins, then a random pick. If the next step becomes impossible (enemy in the hex, or the hex is full), the unit moves as far as it can and stops.
- **Rivers:** rivers run along hex edges. Crossing costs +1 MP; vehicles (Can't Cross Rivers) cross only by a bridge; an assault across a river adds +20 to the defender's resistance (+10 over a bridge), ordinary fire is unaffected. Bridges remove the extra MP. Constants `RIVER_CROSSING_COST` and `RIVER_ASSAULT_PENALTY` in `data.ts`.
- **Terrain and overlays** (numbers in `data.ts`):
  - *City*: +20 cover, blocks line of sight, holds 3. Vehicles pay +1 MP to enter and get −10 cover instead of +20. Player foot units get +10 accuracy in close combat (an assault or fire back at one) when either hex is a city.
  - *Swamp*: foot units pay 2 MP, vehicles can't enter (only along a road), no cover, doesn't block line of sight, holds 2.
  - *Road* (overlay): a step from one road hex into the next costs 0.5 MP whatever the terrain, so a road takes vehicles through a swamp; no cover. Crossing a river on a road still needs a bridge.
  - *Fortification* (overlay): +20 cover to units in the hex.
  - *Village* (overlay): +10 cover, blocks line of sight like a forest.
  - Overlay cover adds to the terrain cover. A hex can have several overlays; none on water.
- **Key points** (`packages/engine/src/keyPoints.ts`): special places on a hex, at most one per hex, shown by a small badge in the hex's upper-left corner, with the whole hex tinted in the colour of the side that holds it. Clicking the badge (or "Key point" in the hex menu / hex panel) opens the key point panel: picture, name, description, effects, objective, how to capture it, units there and "Send the selected battalion here".
  - Capture: at the end of a turn a key point goes to the side whose units alone stand in its hex; it stays theirs after they leave until the enemy takes it. Who holds what is public.
  - Effects work for player battalions in the hex while the players hold it (monsters only deny): *Command Post* +10 cover and +1 vision, *Field Hospital* heals 1 HP per turn, *Observation Tower* +2 vision, *Supply Depot* +10 accuracy, *Mission Site* none (for capture objectives).
  - In the file: `map.keyPoints: [{ id, kind, name, at: [col, row], description?, image? (data:image PNG/JPEG/WebP/GIF), control?: "players" | "monsters" }]`.
- **Stacking:** several units of one side can share a hex, up to a terrain limit (`STACK_LIMIT` in `data.ts`): plain 3, forest 2, hills 2, city 3, swamp 2. Enemies never share a hex. A full hex can be neither entered nor crossed.
- **Combat:** hit chance `accuracy / (accuracy + resistance)`, resistance = defence + cover + defend bonus + 10 per hex of range beyond the first. Armor is a save: `max(0, armor − penetration)`. Damage per hit = `min(weapon damage, damage cap)`. Weapon counts shrink with HP.
- **Assault:** an attack on an adjacent target can be switched to an assault (checkbox under the current order in the unit panel, next to the expected damage). Melee weapons (Claws) work only in an assault; Crawlers and the Hermit Tank always assault; AT and artillery can't assault (Can't Use Assault). The defender fires first; the assaulter then attacks with what it has left and rerolls each miss once. A surviving assaulter takes the target hex if it is cleared and it can step in.
- **Return fire:** a unit hit by ordinary fire that isn't attacking this turn fires back once (ranged weapons only). Artillery neither returns fire nor receives it (No Return Fire).
- **Stop on contact** (move option): the unit halts as soon as an enemy it did not see at the start of the turn comes into its sight.
- **Transport**: Motorized Infantry rides in APC Battalions. A foot battalion orders *board* into a friendly transport in its own or the next hex (an ally's too, if that transport's *Passengers* setting is "any friendly unit"); a passenger orders *unload* into the transport's hex or one next to it. Both happen at the end of the turn. Passengers move with the transport, take no stacking slot, can't be targeted and are hidden from the enemy; they suffer with the transport (half of the share of HP it lost) and are put down in its hex if it is destroyed. Rules: `packages/engine/src/transport.ts`.
- **Standing orders** (kept from turn to turn, hidden from the enemy): *Return fire* — any targets, light armor only (armor < 50, soft included), heavy armor only, or never; applies to return fire and to the defender's first shots in an assault. *Retreat on losses* — a unit that took losses and fell to the chosen HP % falls back one hex away from the enemy, after the fire phase (before assaulters advance).
- **Simultaneous fire:** damage is computed from HP at the start of the fire phase and applied at the end.
- **Vision and line of sight:** a unit sees hexes within its vision range if the line between hex centres is clear. Forest, city, village and hills between the two hexes block it (the target's own hex never does); a unit on hills sees over forest, cities and villages, and hill-to-hill sees over hills; a line running exactly along a hex edge is blocked only if both hexes beside it block; adjacent hexes always see each other. Direct-fire units need their own line of sight to the target; Indirect Fire units (artillery, mortars) can fire at any hex their side sees. Stop on contact uses the unit's own sight. The monster AI only knows what the monsters see; with no player in sight they push west.
- **Area Fire (Heavy Howitzer):** heavy artillery shells a hex, not a unit: any hex 3–12 away, even in the fog of war. Select the battery and hover a hex (on a phone: tap once to aim, again to fire) to see the scatter chance; every shell of the volley may land in a neighbouring hex instead (10% + 4% per hex of range, max 60%) and hits a random unit where it lands, friend or foe. After moving, a Heavy Howitzer needs 2 still turns to deploy before it can fire. The River Bridgehead test map has a Heavy Artillery force with two of them.
- **Monster AI:** attacks the target in range it expects to hurt most, otherwise moves toward the nearest player unit. If the scenario has objective hexes (hold or protect), monsters head for the nearest of them instead and stay there once they reach one.

## Not done yet

- Breakthrough (tanks advancing into a vacated hex).
- Rooms: the server runs one battle (with its lobby) for everyone.
- Saved games, accounts.
