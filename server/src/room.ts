import {
  allForcesTaken, canCommand, takeForceError, MAX_FORCES_PER_PLAYER, type RoomPhase, normalizeStance, scenarioToState, validateScenario, RIVER_BRIDGEHEAD, type ScenarioFile, turnRecordFor, planMonsterOrders, resolveTurn, validateOrder, viewFor,
  type ClientMessage, type GameState, type Order, type Stance, type ServerMessage, type SlotStatus, type TurnRecord,
} from '@wargame/engine';

/** Safety cap for maps sent by clients (hexes). Not a game rule: maps of any size are allowed below it. */
export const MAX_MAP_HEXES = Number(globalThis.process?.env?.MAX_MAP_HEXES ?? 20000);

export interface Connection {
  send(msg: ServerMessage): void;
}

interface Player {
  conn: Connection;
  token: string;
  name: string;
  /** Forces this player holds (any number, up to forceLimit). */
  forces: string[];
}

/**
 * One battle. Starts in the lobby, where players take forces; once every force is taken the battle begins.
 * Holds the authoritative GameState; clients only send intentions (orders, ready)
 * and receive their filtered view. When every connected commander is ready, the turn resolves.
 */
export class BattleRoom {
  private state: GameState;
  private phase: RoomPhase = 'lobby';
  private players: Player[] = [];
  /** Tokens of players who ended orders this turn. */
  private ready = new Set<string>();
  /** Forces each token held when it left, so a reconnecting player gets them back if still free. */
  private held = new Map<string, string[]>();
  /** Resolved turns as the players' side saw them (for replays and unit histories). */
  private history: TurnRecord[] = [];

  /**
   * scenario: the map this room plays ("New battle" restarts it).
   * forceLimit: max forces per player, null = no limit (default: the shared MAX_FORCES_PER_PLAYER setting).
   */
  constructor(private scenario: ScenarioFile = RIVER_BRIDGEHEAD, private forceLimit: number | null = MAX_FORCES_PER_PLAYER) {
    this.state = scenarioToState(scenario);
  }

  connect(conn: Connection) {
    return {
      onMessage: (raw: string) => this.handle(conn, raw),
      onClose: () => this.disconnect(conn),
    };
  }

  private handle(conn: Connection, raw: string) {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return conn.send({ t: 'error', message: 'Bad JSON' });
    }
    if (msg.t === 'join') return this.join(conn, msg.token, msg.name);
    const player = this.players.find((p) => p.conn === conn);
    if (!player) return conn.send({ t: 'error', message: 'Send join first' });
    switch (msg.t) {
      case 'order': return this.setOrder(player, msg.unitId, msg.order);
      case 'stance': return this.setStance(player, msg.unitId, msg.stance);
      case 'ready': return this.setReady(player, msg.ready);
      case 'takeForce': return this.takeForce(player, String(msg.force), msg.take !== false);
      case 'restart': return this.restart(player, msg.scenario);
    }
  }

  private join(conn: Connection, token: string, name: string) {
    // Same token from a new tab replaces the old connection.
    const old = this.players.find((p) => p.token === token);
    this.players = this.players.filter((p) => p.token !== token);
    const player: Player = { conn, token, name: String(name || 'Player').slice(0, 32), forces: [] };
    // Get back the forces held before, unless someone else has taken them meanwhile.
    const slots = this.slotStatus();
    for (const f of old?.forces ?? this.held.get(token) ?? []) {
      if (!this.limitReached(player) && slots.find((s) => s.id === f && !s.player)) player.forces.push(f);
    }
    this.held.delete(token);
    this.players.push(player);
    this.maybeStart();
    this.broadcast();
  }

  private limitReached = (p: Player) => this.forceLimit !== null && p.forces.length >= this.forceLimit;

  /** Take a free force, or give back one of yours. Works in the lobby and in battle (take over a force whose player left). */
  private takeForce(player: Player, force: string, take: boolean) {
    if (!take) {
      if (!player.forces.includes(force)) return;
      player.forces = player.forces.filter((f) => f !== force);
      if (!player.forces.length) this.ready.delete(player.token);
      this.maybeResolve();
      return this.broadcast();
    }
    const err = takeForceError(force, this.slotStatus(), player.forces, this.forceLimit);
    if (err) return player.conn.send({ t: 'error', message: err });
    if (player.forces.includes(force)) return;
    player.forces.push(force);
    // A player who already ended orders and takes another force has to look at its units first.
    this.ready.delete(player.token);
    this.maybeStart();
    this.broadcast();
  }

  /** Lobby -> battle once every force is taken. */
  private maybeStart() {
    if (this.phase !== 'lobby' || !allForcesTaken(this.slotStatus())) return;
    this.phase = 'battle';
    this.ready.clear();
  }

  private disconnect(conn: Connection) {
    const p = this.players.find((x) => x.conn === conn);
    if (!p) return;
    this.players = this.players.filter((x) => x !== p);
    if (p.forces.length) this.held.set(p.token, p.forces);
    this.ready.delete(p.token);
    this.maybeResolve();
    this.broadcast();
  }

  private slotStatus(): SlotStatus[] {
    return this.state.slots.map((s) => {
      const p = this.players.find((x) => x.forces.includes(s.id));
      return { id: s.id, name: s.name, player: p?.name ?? null, ready: !!p && this.ready.has(p.token) };
    });
  }

  private setOrder(player: Player, unitId: string, order: Order | null) {
    if (this.phase !== 'battle' || this.state.status !== 'orders') return;
    const unit = this.state.units.find((u) => u.id === unitId);
    if (!unit || !canCommand(unit, player.forces, this.slotStatus())) {
      return player.conn.send({ t: 'error', message: 'You cannot command this unit' });
    }
    if (order === null) {
      delete this.state.orders[unitId];
    } else {
      // Validate against what this side can see, so the check itself leaks no hidden info.
      const view = viewFor(this.state, unit.side);
      const res = validateOrder(view.map, view.units, new Set(view.visible), unit, order, view.orders);
      if (!res.ok) return player.conn.send({ t: 'error', message: res.error });
      this.state.orders[unitId] = res.order;
    }
    this.broadcast();
  }

  /** Standing orders (return fire, retreat, who may board a transport): kept on the unit from turn to turn. */
  private setStance(player: Player, unitId: string, stance: Stance) {
    if (this.phase !== 'battle' || this.state.status !== 'orders') return;
    const unit = this.state.units.find((u) => u.id === unitId);
    if (!unit || !canCommand(unit, player.forces, this.slotStatus())) {
      return player.conn.send({ t: 'error', message: 'You cannot command this unit' });
    }
    unit.stance = normalizeStance(stance);
    this.broadcast();
  }

  private setReady(player: Player, ready: boolean) {
    if (!player.forces.length || this.phase !== 'battle' || this.state.status !== 'orders') return;
    if (ready) this.ready.add(player.token);
    else this.ready.delete(player.token);
    this.maybeResolve();
    this.broadcast();
  }

  private maybeResolve() {
    if (this.phase !== 'battle' || this.state.status !== 'orders') return;
    const commanders = this.players.filter((p) => p.forces.length);
    if (!commanders.length || !commanders.every((p) => this.ready.has(p.token))) return;
    this.state.orders = { ...this.state.orders, ...planMonsterOrders(this.state) };
    const before = this.state;
    const { state, events } = resolveTurn(before);
    this.state = state;
    // Only the players' side has humans for now; monsters' view of events is never sent.
    this.history.push(turnRecordFor(events, before, state, 'players'));
    this.ready.clear();
  }

  private restart(player: Player, scenario: unknown) {
    if (scenario !== undefined) {
      // Never trust the client: check the file again here.
      const res = validateScenario(scenario, { maxHexes: MAX_MAP_HEXES });
      if (!res.ok) return player.conn.send({ t: 'error', message: `Map rejected: ${res.errors.slice(0, 3).join('; ')}` });
      this.scenario = res.scenario;
    }
    this.state = scenarioToState(this.scenario);
    // Back to the lobby: everyone picks forces again (a new map may have other forces).
    this.phase = 'lobby';
    this.ready.clear();
    this.history = [];
    this.held.clear();
    for (const p of this.players) p.forces = [];
    this.broadcast();
  }

  private broadcast() {
    const slots = this.slotStatus();
    for (const p of this.players) {
      // Every player is on the players' side for now; spectators get the same view.
      p.conn.send({ t: 'state', phase: this.phase, view: viewFor(this.state, 'players'), slots, myForces: p.forces, forceLimit: this.forceLimit, history: this.history });
    }
  }
}
