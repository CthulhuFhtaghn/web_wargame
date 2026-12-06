// Built-in scenarios. Each is a scenario file (see scenarioFile.ts and docs/map-editor-plan.md),
// checked when the module loads so a broken file fails fast in tests and on server start.
import riverBridgeheadJson from '../scenarios/river-bridgehead.wgmap.json';
import { loadScenario, scenarioToState, type ScenarioFile } from './scenarioFile.ts';
import type { GameState } from './types.ts';

export const RIVER_BRIDGEHEAD: ScenarioFile = loadScenario(riverBridgeheadJson);

export const BUILTIN_SCENARIOS: Record<string, ScenarioFile> = { riverBridgehead: RIVER_BRIDGEHEAD };

/** The test battle: River Bridgehead. */
export const createDemoBattle = (seed = Date.now()): GameState => scenarioToState(RIVER_BRIDGEHEAD, seed);
