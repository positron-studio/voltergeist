// node tools/bridge.mjs [--port 8090] [--to 127.0.0.1:9100] [--host 127.0.0.1]
// WebSocket in, UDP out: every binary message from a browser goes to the receiver as one datagram, from a UDP socket of
// that browser's own, and what the receiver answers (PONG, REPORT) goes back down the same WebSocket. Also serves
// web/ and src/ over HTTP, so http://127.0.0.1:8090/ opens the browser sender with no build step.
import http from 'node:http';
import dgram from 'node:dgram';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { parseArgs, hostPort } from './args.mjs';
import { acceptWebSocket } from './ws.mjs';

const o = parseArgs(process.argv.slice(2), { port: 8090, host: '127.0.0.1', to: '127.0.0.1:9100' }, import.meta.url);
const to = hostPort(o.to);
const root = new URL('..', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json' };

const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path === '/') { res.writeHead(302, { location: '/web/send.html' }); res.end(); return; }
  const rel = normalize(decodeURIComponent(path)).replace(/^\/+/, '');
  if (!/^(web|src)\//.test(rel) || rel.includes('..')) { res.writeHead(404); res.end(); return; }
  try {
    const body = await readFile(join(root, rel));
    res.writeHead(200, { 'content-type': TYPES[extname(rel)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});

let clients = 0;
server.on('upgrade', (req, socket) => {
  if (new URL(req.url, 'http://x').pathname !== '/ws') { socket.destroy(); return; }
  const ws = acceptWebSocket(req, socket);
  if (!ws) return;
  const udp = dgram.createSocket('udp4'), id = ++clients;
  let up = 0, down = 0;
  udp.on('message', (msg) => { down++; ws.send(new Uint8Array(msg.buffer, msg.byteOffset, msg.length)); });
  ws.on('message', (u8) => { up++; udp.send(u8, to.port, to.host); });
  ws.on('close', () => { udp.close(); console.log(`bridge: client ${id} gone, ${up} up, ${down} down`); });
  console.log(`bridge: client ${id} from ${socket.remoteAddress}`);
});

server.listen(o.port, o.host, () => console.log(`bridge: http://${o.host}:${o.port}/ (ws /ws) to udp ${to.host}:${to.port}`));
const stop = () => { server.close(); server.closeAllConnections?.(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
