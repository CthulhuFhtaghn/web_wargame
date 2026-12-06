import type { ClientMessage, ScenarioFile, ServerMessage } from '@wargame/engine';
import { BattleRoom } from '../../server/src/room.ts';

/** Offline build: the authoritative server runs inside this tab (no network). */
export const OFFLINE = import.meta.env.VITE_OFFLINE === '1';

/** WebSocket link to the authoritative server, with auto-reconnect. */
export class ServerLink {
  private ws: WebSocket | null = null;
  private queue: ClientMessage[] = [];

  constructor(
    private onMessage: (m: ServerMessage) => void,
    private onStatus: (connected: boolean) => void,
    private onOpen: () => void,
    _scenario?: ScenarioFile,
  ) {
    this.open();
  }

  private open() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.onStatus(true);
      this.onOpen();
      for (const m of this.queue.splice(0)) ws.send(JSON.stringify(m));
    };
    ws.onmessage = (e) => this.onMessage(JSON.parse(e.data));
    ws.onclose = () => {
      this.onStatus(false);
      setTimeout(() => this.open(), 1500);
    };
  }

  send(m: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
    else this.queue.push(m);
  }
}

/**
 * Same interface as ServerLink, but talks to a BattleRoom running in this tab.
 * Messages still go through JSON, so the client code path is identical to the online one.
 */
export class LocalLink {
  private handlers: ReturnType<BattleRoom['connect']>;

  constructor(onMessage: (m: ServerMessage) => void, onStatus: (connected: boolean) => void, onOpen: () => void, scenario?: ScenarioFile) {
    const room = new BattleRoom(scenario);
    this.handlers = room.connect({ send: (m) => queueMicrotask(() => onMessage(JSON.parse(JSON.stringify(m)))) });
    queueMicrotask(() => { onStatus(true); onOpen(); });
  }

  send(m: ClientMessage) {
    this.handlers.onMessage(JSON.stringify(m));
  }
}
