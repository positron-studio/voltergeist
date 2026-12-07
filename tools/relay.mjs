// UDP and a relay room, both ways. Datagrams arriving on the UDP port go into the room as binary messages, and binary
// messages from the room go out as datagrams to every UDP peer: the --to address and any address that sent to us in
// the last 30 s. So VCV TX, tools/send.mjs or a Pico can reach a browser page in the room, and its PONG and REPORT
// come back. The relay echoes a sender's own frames in ordinary rooms; those are recognised and not sent back out.
// Stream id clashes (PROTOCOL.md 2): each UDP peer is a source, and the room's other senders together are one. The later
// source on an id is not forwarded and gets a HELLO of role 4: a UDP peer directly, the room by a HELLO into it. A clash
// HELLO from the room goes only to the UDP peer that owns the id.
//
// node tools/relay.mjs --room vg-studio [--port 9100] [--to 192.168.1.241:9100] [--relay wss://ws.positron.studio]
import { createSocket } from 'node:dgram';
import { createHash } from 'node:crypto';
import { parseArgs, hostPort } from './args.mjs';
import { decode, HELLO, ROLE_CLASH, clashGuard, clashHello, peekHead } from '../src/index.mjs';

const o = parseArgs(process.argv.slice(2), { room: '', port: 9100, to: '', relay: 'wss://ws.positron.studio', quiet: false }, import.meta.url);
if (!o.room || o.room === true) { console.error('usage: node tools/relay.mjs --room <name> [--port 9100] [--to host:port] [--relay wss://...]'); process.exit(2); }
const PEER_MS = 30_000, ECHO_MS = 3_000;

const peers = new Map();   // "host:port" -> { host, port, at }; at Infinity for --to
if (o.to && o.to !== true) { const t = hostPort(o.to); peers.set(`${t.host}:${t.port}`, { ...t, at: Infinity }); }
const sentHashes = new Map();   // sha1 of a payload we put into the room -> { at, count }: identical frames (events are sent twice) each echo once
const hash = (b) => createHash('sha1').update(b).digest('base64');
const n = { udpIn: 0, roomOut: 0, roomIn: 0, echo: 0, udpOut: 0, reconnects: 0, refused: 0, told: 0 };
const guard = clashGuard();
let clashSeq = 0;
const toRoom = (msg) => { const h = hash(msg), e = sentHashes.get(h); sentHashes.set(h, { at: Date.now(), count: (e?.count || 0) + 1 }); ws.send(msg); n.roomOut++; };

const udp = createSocket('udp4');
udp.on('message', (msg, rinfo) => {
  n.udpIn++;
  const key = `${rinfo.address}:${rinfo.port}`;
  const p = peers.get(key);
  if (p) { if (p.at !== Infinity) p.at = Date.now(); } else peers.set(key, { host: rinfo.address, port: rinfo.port, at: Date.now() });
  const f = peekHead(msg), v = f && guard.check(`udp:${key}`, f.type, f.stream);
  if (v && !v.pass) {
    n.refused++;
    if (v.tell) { udp.send(clashHello({ stream: f.stream, seq: clashSeq++, room: o.room }), rinfo.port, rinfo.address); n.told++; }
    return;
  }
  if (ws?.readyState === 1) toRoom(msg);
});
udp.bind(o.port, () => log(`udp :${o.port}`));

let ws = null, backoff = 500, stopping = false;
function connect() {
  const url = `${o.relay.replace(/\/$/, '')}/room/${encodeURIComponent(o.room)}/ws`;
  ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => { backoff = 500; log(`joined ${url}`); };
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') return;   // the relay's own JSON (presence and the like) is not voltergeist
    n.roomIn++;
    const buf = Buffer.from(e.data);
    const h = hash(buf), seen = sentHashes.get(h);
    if (seen && Date.now() - seen.at < ECHO_MS) { if (--seen.count <= 0) sentHashes.delete(h); n.echo++; return; }
    const f = peekHead(buf);
    if (f?.type === HELLO) {
      const r = decode(buf), owner = r.ok && r.frame.role === ROLE_CLASH ? guard.owner(f.stream) : undefined;
      const p = owner?.startsWith('udp:') && peers.get(owner.slice(4));
      if (p) { udp.send(buf, p.port, p.host); n.udpOut++; return; }
    } else if (f) {
      const v = guard.check('room', f.type, f.stream);
      if (!v.pass) {
        n.refused++;
        if (v.tell && ws.readyState === 1) { toRoom(clashHello({ stream: f.stream, seq: clashSeq++, room: o.room })); n.told++; }
        return;
      }
    }
    const now = Date.now();
    for (const [key, p] of peers) {
      if (p.at !== Infinity && now - p.at > PEER_MS) { peers.delete(key); guard.forget(`udp:${key}`); continue; }
      udp.send(buf, p.port, p.host); n.udpOut++;
    }
  };
  ws.onclose = () => { if (stopping) return; n.reconnects++; setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 10_000); };
  ws.onerror = () => {};
}
connect();

setInterval(() => { const cut = Date.now() - ECHO_MS; for (const [h, e] of sentHashes) if (e.at < cut) sentHashes.delete(h); }, 1000).unref();
const status = setInterval(() => log(`udp in ${n.udpIn}, to room ${n.roomOut}, from room ${n.roomIn}, echo dropped ${n.echo}, udp out ${n.udpOut}, peers ${peers.size}${n.refused ? `, clash refused ${n.refused} told ${n.told}` : ''}`), 5000);
function log(s) { if (!o.quiet) console.log(`relay: ${s}`); }
function stop() { stopping = true; clearInterval(status); try { ws?.close(); } catch {} udp.close(); console.log(JSON.stringify(n)); process.exit(0); }
process.on('SIGINT', stop); process.on('SIGTERM', stop);
