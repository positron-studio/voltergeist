// node web/serve.mjs [--port 8091] [--host 127.0.0.1]
// Serves web/ and src/ over HTTP and relays WebSocket messages between browsers, as positron's relay does: /room/<room>/ws,
// and /ws as the room "local". Every message goes to every socket in the room, the sender included; no state, no parsing.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { parseArgs } from '../tools/args.mjs';
import { acceptWebSocket } from '../tools/ws.mjs';

const o = parseArgs(process.argv.slice(2), { port: 8091, host: '127.0.0.1' });
const root = new URL('..', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.md': 'text/plain; charset=utf-8' };

const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path === '/') { res.writeHead(302, { location: '/web/receive.html' }); res.end(); return; }
  const rel = normalize(decodeURIComponent(path)).replace(/^\/+/, '');
  if (!/^(web|src)\//.test(rel) || rel.includes('..')) { res.writeHead(404); res.end(); return; }
  try {
    const body = await readFile(join(root, rel));
    res.writeHead(200, { 'content-type': TYPES[extname(rel)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});

const rooms = new Map();
server.on('upgrade', (req, socket) => {
  const path = new URL(req.url, 'http://x').pathname, m = path.match(/^\/room\/([a-zA-Z0-9_-]{1,64})\/ws$/);
  const name = path === '/ws' ? 'local' : m?.[1];
  if (!name) { socket.destroy(); return; }
  const ws = acceptWebSocket(req, socket);
  if (!ws) return;
  if (!rooms.has(name)) rooms.set(name, new Set());
  const room = rooms.get(name);
  room.add(ws);
  ws.on('message', (u8) => { for (const peer of room) peer.send(u8); });
  ws.on('close', () => { room.delete(ws); if (!room.size) rooms.delete(name); });
});

server.listen(o.port, o.host, () => console.log(`serve: http://${o.host}:${o.port}/web/receive.html and /web/send.html, relay /ws and /room/<room>/ws`));
const stop = () => { server.close(); server.closeAllConnections?.(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
