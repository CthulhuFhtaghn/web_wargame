import {
  canCommand, createDemoBattle, normalizeStance, turnRecordFor, planMonsterOrders, resolveTurn, validateOrder, viewFor,
  type ClientMessage, type GameState, type Order, type Stance, type ServerMessage, type SlotStatus, type TurnRecord,
} from '@wargame/engine';

export interface Connection {
  send(msg: ServerMessage): void;
}

interface Player {
  conn: Connection;
  token: string;
  name: string;
  slot: string | null;
}

/**
 * One battle. Holds the authoritative GameState; clients only send intentions (orders, ready)
 * and receive their filtered view. When every connected commander is ready, the turn resolves.
 */
export class BattleRoom {
  private state: GameState = createDemoBattle();
  private players: Player[] = [];
  private ready = new Set<string>();
  /** Slot each token held last, so a reconnecting player gets it back. */
  private lastSlot = new Map<string, string>();
  /** Resolved turns as the players' side saw them (for replays and unit histories). */
  private history: TurnRecord[] = [];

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
      case 'restart': return this.restart();
    }
  }

  private join(conn: Connection, token: string, name: string) {
    // Same token from a new tab replaces the old connection.
    this.players = this.players.filter((p) => p.token !== token);
    const taken = new Set(this.players.map((p) => p.slot));
    const wanted = this.lastSlot.get(token);
    const slot =
      wanted && !taken.has(wanted) ? wanted : this.state.slots.find((s) => !taken.has(s.id))?.id ?? null;
    if (slot) this.lastSlot.set(token, slot);
    this.players.push({ conn, token, name: String(name || 'Player').slice(0, 32), slot });
    conn.send({ t: 'welcome', slot });
    this.broadcast();
  }

  private disconnect(conn: Connection) {
    const p = this.players.find((x) => x.conn === conn);
    if (!p) return;
    this.players = this.players.filter((x) => x !== p);
    if (p.slot) this.ready.delete(p.slot);
    this.maybeResolve();
    this.broadcast();
  }

  private slotStatus(): SlotStatus[] {
    return this.state.slots.map((s) => {
      const p = this.players.find((x) => x.slot === s.id);
      return { id: s.id, name: s.name, player: p?.name ?? null, ready: this.ready.has(s.id) };
    });
  }

  private setOrder(player: Player, unitId: string, order: Order | null) {
    if (this.state.status !== 'orders') return;
    const unit = this.state.units.find((u) => u.id === unitId);
    if (!unit || !canCommand(unit, player.slot, this.slotStatus())) {
      return player.conn.send({ t: 'error', message: 'You cannot command this unit' });
    }
    if (order === null) {
      delete this.state.orders[unitId];
    } else {
      // Validate against what this side can see, so the check itself leaks no hidden info.
      const view = viewFor(this.state, unit.side);
      const res = validateOrder(view.map, view.units, new Set(view.visible), unit, order);
      if (!res.ok) return player.conn.send({ t: 'error', message: res.error });
      this.state.orders[unitId] = res.order;
    }
    this.broadcast();
  }

  /** Standing orders (return fire, retreat): kept on the unit from turn to turn. */
  private setStance(player: Player, unitId: string, stance: Stance) {
    if (this.state.status !== 'orders') return;
    const unit = this.state.units.find((u) => u.id === unitId);
    if (!unit || !canCommand(unit, player.slot, this.slotStatus())) {
      return player.conn.send({ t: 'error', message: 'You cannot command this unit' });
    }
    unit.stance = normalizeStance(stance);
    this.broadcast();
  }

  private setReady(player: Player, ready: boolean) {
    if (!player.slot || this.state.status !== 'orders') return;
    if (ready) this.ready.add(player.slot);
    else this.ready.delete(player.slot);
    this.maybeResolve();
    this.broadcast();
  }

  private maybeResolve() {
    const commanders = this.players.filter((p) => p.slot);
    if (!commanders.length || !commanders.every((p) => this.ready.has(p.slot!))) return;
    this.state.orders = { ...this.state.orders, ...planMonsterOrders(this.state) };
    const before = this.state;
    const { state, events } = resolveTurn(before);
    this.state = state;
    // Only the players' side has humans for now; monsters' view of events is never sent.
    this.history.push(turnRecordFor(events, before, state, 'players'));
    this.ready.clear();
  }

  private restart() {
    this.state = createDemoBattle();
    this.ready.clear();
    this.history = [];
    this.broadcast();
  }

  private broadcast() {
    const slots = this.slotStatus();
    for (const p of this.players) {
      // Every player is on the players' side for now; spectators get the same view.
      p.conn.send({ t: 'state', view: viewFor(this.state, 'players'), slots, history: this.history });
    }
  }
}
