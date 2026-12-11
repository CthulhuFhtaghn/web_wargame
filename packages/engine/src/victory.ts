// Scenario objectives and the turn limit: who wins, and when. Rules: docs/map-editor-plan.md, section 2.
import { hexKey } from './hex.ts';
import type { BattleObjective, BattleVictory, GameMap, GameState, Unit } from './types.ts';
import { cellToHex, DEFAULT_VICTORY, type Victory } from './scenarioFile.ts';

/** Battle form of a scenario's victory block (axial hexes, every objective pending). */
export const toBattleVictory = (v: Victory | undefined, units: Unit[]): BattleVictory => {
  const { turnLimit, objectives } = v ?? DEFAULT_VICTORY;
  return {
    ...(turnLimit !== undefined ? { turnLimit } : {}),
    objectives: objectives.map((o): BattleObjective => {
      const base = { ...(o.name ? { name: o.name } : {}), status: 'pending' as const };
      switch (o.kind) {
        case 'destroyAll': return { ...base, kind: 'destroyAll' };
        case 'hold': return { ...base, kind: 'hold', hexes: o.hexes.map(cellToHex), count: o.count ?? o.hexes.length, atEnd: !!o.atEnd };
        case 'protect': return { ...base, kind: 'protect', hexes: o.hexes.map(cellToHex) };
        case 'capture': return { ...base, kind: 'capture', keyPoints: [...o.keyPoints], count: o.count ?? o.keyPoints.length, atEnd: !!o.atEnd };
        case 'survive': return { ...base, kind: 'survive', ...(o.minUnits ? { minUnits: o.minUnits } : {}), ...(o.minHpPercent ? { minHpPercent: o.minHpPercent } : {}) };
      }
    }),
    startHp: units.filter((u) => u.side === 'players').reduce((n, u) => n + u.hp, 0),
  };
};

/** Hexes the monster AI heads for: hold / protect hexes and the key points of capture objectives. */
export const objectiveHexes = (v: BattleVictory, map?: GameMap) => v.objectives.flatMap((o) =>
  o.kind === 'hold' || o.kind === 'protect' ? o.hexes
    : o.kind === 'capture' ? (map?.keyPoints ?? []).filter((k) => o.keyPoints.includes(k.id)).map((k) => k.hex) : []);

/** How many of a capture objective's key points the players control now. */
export const capturedCount = (o: Extract<BattleObjective, { kind: 'capture' }>, map: GameMap) =>
  (map.keyPoints ?? []).filter((k) => o.keyPoints.includes(k.id) && k.control === 'players').length;

/** How many of a hold objective's hexes the players hold now (own unit there, no monster). */
export const heldCount = (o: Extract<BattleObjective, { kind: 'hold' }>, units: Unit[]) =>
  o.hexes.filter((h) => {
    const here = units.filter((u) => u.hp > 0 && hexKey(u.pos) === hexKey(h));
    return here.some((u) => u.side === 'players') && !here.some((u) => u.side === 'monsters');
  }).length;

/** One line for the objectives panel and the result banner. `map` names the key points of a capture objective. */
export const describeObjective = (o: BattleObjective, turnLimit?: number, map?: Pick<GameMap, 'keyPoints'>): string => {
  const until = turnLimit ? ` until turn ${turnLimit}` : '';
  switch (o.kind) {
    case 'destroyAll': return 'Destroy all monsters';
    case 'hold': {
      const what = o.name ?? (o.hexes.length > 1 ? 'the marked hexes' : 'the marked hex');
      const part = o.count < o.hexes.length ? ` (${o.count} of ${o.hexes.length} hexes)` : '';
      return `Hold ${what}${part}${o.atEnd && turnLimit ? ` at the end of turn ${turnLimit}` : ''}`;
    }
    case 'protect': return `Keep monsters out of ${o.name ?? 'the marked hexes'}`;
    case 'capture': {
      const names = o.keyPoints.map((id) => map?.keyPoints?.find((k) => k.id === id)?.name ?? id);
      const what = o.name ?? (names.length <= 3 ? names.join(', ') : `${names.length} key points`);
      const part = o.count < o.keyPoints.length ? ` (${o.count} of ${o.keyPoints.length})` : '';
      return `Capture ${what}${part}${o.atEnd && turnLimit ? ` and hold at the end of turn ${turnLimit}` : ''}`;
    }
    case 'survive': {
      const parts = [o.minUnits ? `${o.minUnits} battalion${o.minUnits > 1 ? 's' : ''}` : '', o.minHpPercent ? `${o.minHpPercent}% of your strength` : ''].filter(Boolean);
      return `Keep ${parts.length ? 'at least ' + parts.join(' and ') : 'your force alive'}${until}`;
    }
  }
};

/**
 * Called at the end of every resolved turn (state.turn already advanced). Updates objective statuses
 * and the battle status:
 * - lost if the players have no units, an objective failed, or the turn limit passed without a win;
 * - won when every objective is met.
 */
export const updateVictory = (state: GameState): void => {
  const v = state.victory;
  const units = state.units.filter((u) => u.hp > 0);
  const players = units.filter((u) => u.side === 'players');
  const noMonsters = !units.some((u) => u.side === 'monsters');
  const ended = v.turnLimit !== undefined && state.turn - 1 >= v.turnLimit;

  for (const o of v.objectives) {
    switch (o.kind) {
      case 'destroyAll':
        if (noMonsters) o.status = 'met';
        break;
      case 'hold': {
        const held = heldCount(o, units) >= o.count;
        // Without atEnd, holding once is enough. With atEnd only the last turn counts,
        // unless no monsters are left to take the hexes back.
        if (!o.atEnd) { if (held) o.status = 'met'; }
        else if (ended || noMonsters) o.status = held ? 'met' : ended ? 'failed' : 'pending';
        break;
      }
      case 'capture': {
        const held = capturedCount(o, state.map) >= o.count;
        if (!o.atEnd) { if (held) o.status = 'met'; }
        else if (ended || noMonsters) o.status = held ? 'met' : ended ? 'failed' : 'pending';
        break;
      }
      case 'protect':
        if (o.status !== 'pending') break;
        if (units.some((u) => u.side === 'monsters' && o.hexes.some((h) => hexKey(h) === hexKey(u.pos)))) o.status = 'failed';
        else if (ended || noMonsters) o.status = 'met';
        break;
      case 'survive': {
        if (o.status !== 'pending') break;
        const hp = players.reduce((n, u) => n + u.hp, 0);
        // Units never come back and HP never heals, so falling below the bar is final.
        const below = (o.minUnits !== undefined && players.length < o.minUnits) ||
          (o.minHpPercent !== undefined && hp * 100 < o.minHpPercent * v.startHp) || players.length === 0;
        if (below) o.status = 'failed';
        else if (ended || noMonsters) o.status = 'met';
        break;
      }
    }
  }

  const failed = v.objectives.find((o) => o.status === 'failed');
  if (!players.length) end('lost', 'All your battalions are destroyed.');
  else if (failed) end('lost', `Failed: ${describeObjective(failed, v.turnLimit, state.map)}.`);
  else if (v.objectives.every((o) => o.status === 'met')) end('won', 'All objectives completed.');
  else if (ended) {
    for (const o of v.objectives) if (o.status === 'pending') o.status = 'failed';
    end('lost', `Turn limit reached (${v.turnLimit}).`);
  }

  function end(status: 'won' | 'lost', reason: string) {
    state.status = status;
    v.reason = reason;
  }
};

