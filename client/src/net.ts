import type { ClientMessage, ServerMessage } from '@wargame/engine';

/** WebSocket link to the authoritative server, with auto-reconnect. */
export class ServerLink {
  private ws: WebSocket | null = null;
  private queue: ClientMessage[] = [];

  constructor(
    private onMessage: (m: ServerMessage) => void,
    private onStatus: (connected: boolean) => void,
    private onOpen: () => void,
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
