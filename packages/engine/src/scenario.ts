// Built-in scenarios. Each is a scenario file (see scenarioFile.ts and docs/map-editor-plan.md),
// checked when the module loads so a broken file fails fast in tests and on server start.
import riverBridgeheadJson from '../scenarios/river-bridgehead.wgmap.json';
import twoRiversJson from '../scenarios/two-rivers.wgmap.json';
import { loadScenario, scenarioToState, type ScenarioFile } from './scenarioFile.ts';
import type { GameState } from './types.ts';

export const RIVER_BRIDGEHEAD: ScenarioFile = loadScenario(riverBridgeheadJson);

/** First playtest map: a defence of the town behind two joining rivers, six template groups. */
export const TWO_RIVERS: ScenarioFile = loadScenario(twoRiversJson);

/** Built-in maps, in the order the "Maps" menu lists them. */
export const BUILTIN_SCENARIOS: Record<string, ScenarioFile> = { twoRivers: TWO_RIVERS, riverBridgehead: RIVER_BRIDGEHEAD };

/** The map a new room plays. */
export const DEFAULT_SCENARIO: ScenarioFile = TWO_RIVERS;

/** The test battle: River Bridgehead. */
export const createDemoBattle = (seed = Date.now()): GameState => scenarioToState(RIVER_BRIDGEHEAD, seed);
