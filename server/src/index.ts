import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { BattleRoom } from './room.ts';

const PORT = Number(process.env.PORT ?? 8080);
const STATIC_DIR = fileURLToPath(new URL('../../client/dist/', import.meta.url));
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

// In production the server also serves the built client (npm run build). In dev Vite serves it.
const http = createServer(async (req, res) => {
  const urlPath = normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^(\.\.[/\\])+/, '');
  const file = join(STATIC_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(STATIC_DIR)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end('Not found. In development open the Vite dev server (npm run dev).');
  }
});

const room = new BattleRoom();
const wss = new WebSocketServer({ server: http, path: '/ws' });
wss.on('connection', (ws) => {
  const handlers = room.connect({ send: (msg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg)) });
  ws.on('message', (data) => handlers.onMessage(String(data)));
  ws.on('close', handlers.onClose);
});

http.listen(PORT, () => console.log(`Wargame server on http://localhost:${PORT} (WebSocket /ws)`));
