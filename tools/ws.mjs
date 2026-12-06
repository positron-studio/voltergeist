// A minimal WebSocket server side (RFC 6455) for the bridge: binary and text messages, ping, close. No extensions,
// no compression. Written by hand so the kit has no dependencies.
import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX = 1 << 20;

// Call from an http server's 'upgrade' event. Returns { send(u8), close(), on(ev, fn) } with 'message' and 'close'.
export function acceptWebSocket(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key || req.headers.upgrade?.toLowerCase() !== 'websocket') { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return null; }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  const handlers = { message: [], close: [] };
  const emit = (ev, ...a) => handlers[ev].forEach((fn) => fn(...a));
  let buf = Buffer.alloc(0), parts = [], closed = false;

  const frame = (op, payload) => {
    const n = payload.length, head = n < 126 ? Buffer.from([0x80 | op, n])
      : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), u64(n)]);
    if (!closed) socket.write(Buffer.concat([head, Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength)]));
  };
  const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
  const close = () => { if (closed) return; frame(8, new Uint8Array(0)); closed = true; socket.end(); };

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const fin = buf[0] & 0x80, op = buf[0] & 15, masked = buf[1] & 0x80;
      let n = buf[1] & 127, o = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); o = 4; }
      else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); o = 10; }
      if (!masked || n > MAX) { close(); return; } // a client must mask (RFC 6455 5.1)
      if (buf.length < o + 4 + n) return;
      const mask = buf.subarray(o, o + 4), data = Buffer.alloc(n);
      for (let i = 0; i < n; i++) data[i] = buf[o + 4 + i] ^ mask[i & 3];
      buf = buf.subarray(o + 4 + n);
      if (op === 8) { close(); return; }
      if (op === 9) { frame(10, data); continue; }
      if (op === 10) continue;
      parts.push(data);
      if (fin) { const msg = Buffer.concat(parts); parts = []; emit('message', new Uint8Array(msg.buffer, msg.byteOffset, msg.length)); }
    }
  });
  socket.on('close', () => { closed = true; emit('close'); });
  socket.on('error', () => { closed = true; });
  return { send: (u8) => frame(2, u8), close, on: (ev, fn) => handlers[ev].push(fn) };
}
