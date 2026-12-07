// A core receiver written from PROTOCOL.md alone, with no library: SAMPLES and MAP over UDP, played out a fixed delay
// after their clock (PROTOCOL.md 6), printed four times a second. Skips every other type. Appendix A of PROTOCOL.md walks it.
// node docs/minimal-receive.mjs [port] [delay ms]   (defaults 9100, 20)
import dgram from 'node:dgram';

const SIZE = { 1: 4, 2: 2, 3: 3 };
// One frame's bytes to { type, stream, seq, clock, ... }, { skip } for a type this reader does not read, or { error }.
export function parseFrame(b) {
  if (b.length < 16) return { error: 'short' };
  if (b.length > 65535) return { error: 'length' };
  const dv = new DataView(b.buffer, b.byteOffset, b.length);
  const version = b[0] >> 4, flags = b[0] & 15, type = b[1];
  if (version !== 1) return { error: 'version' };
  if (flags & 8) return { error: 'flags' };
  const stream = dv.getUint16(2, true), seq = dv.getUint32(4, true), clock = dv.getFloat64(8, true);
  if (!Number.isFinite(clock)) return { error: 'clock' };
  let B = 16;
  if (flags & 1) {                                   // X: skip the extension, whatever its type (PROTOCOL.md 2.1)
    if (b.length < 20) return { error: 'extension' };
    B = 20 + 4 * dv.getUint16(18, true);
    if (B > b.length) return { error: 'extension' };
  }
  const I = !!(flags & 2), R = !!(flags & 4), head = { type, stream, seq, clock };
  if (type === 3) {                                  // MAP: id and JSON; only rate and min/max are used here
    if (I || R) return { error: 'flags' };
    if (b.length < B + 4) return { error: 'length' };
    const map = dv.getUint16(B, true), L = dv.getUint16(B + 2, true);
    if (map === 0 || b.length !== B + 4 + L) return { error: 'length' };
    let json;
    try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b.subarray(B + 4))); } catch { return { error: 'json' }; }
    if (!json || typeof json !== 'object' || Array.isArray(json)) return { error: 'json' };
    return { ...head, map, json };
  }
  if (type !== 1) return { skip: true };              // EVENTS, MIDI, transport and unknown types: not read here
  if (b.length < B + 8) return { error: 'length' };
  const n = b[B], format = b[B + 1], map = dv.getUint16(B + 2, true), k = b[B + 4], r = b[B + 5], size = SIZE[format];
  if (n === 0 || !size || k === 0) return { error: 'body' };
  if (R ? r < 1 || 2 * r > k : r !== 0) return { error: 'redundant' };
  let at = B + 8;
  if (b.length !== at + (I ? 4 * k : 0) + k * n * size) return { error: 'length' };
  let offsets = null;
  if (I) {
    offsets = [];
    for (let i = 0; i < k; i++, at += 4) offsets.push(dv.getInt32(at, true));
    if (offsets[0] !== 0 || offsets.some((o, i) => i && o < offsets[i - 1])) return { error: 'offsets' };
  }
  const values = [];
  for (let i = 0; i < k; i++) {
    const row = [];
    for (let c = 0; c < n; c++, at += size) {
      const v = format === 1 ? dv.getFloat32(at, true) : format === 2 ? dv.getInt16(at, true) : ((dv.getUint16(at, true) | (b[at + 2] << 16)) << 8) >> 8;
      if (!Number.isFinite(v)) return { error: 'value' };
      row.push(v);
    }
    values.push(row);
  }
  return { ...head, channels: n, format, map, redundant: r, offsets, values };
}

// i16 and i24 to -1..1, then to the map's min..max when it gives both (PROTOCOL.md 4.1).
const unit = (raw, format, ch) => {
  const x = format === 1 ? raw : Math.max(-1, raw / (format === 2 ? 32767 : 8388607));
  return format !== 1 && ch && typeof ch.min === 'number' && typeof ch.max === 'number' ? ch.min + (x + 1) / 2 * (ch.max - ch.min) : x;
};

function main() {
  const port = Number(process.argv[2] ?? 9100), D = Number(process.argv[3] ?? 20) * 1000;
  const now = () => (performance.timeOrigin + performance.now()) * 1000;   // microseconds, as the senders stamp
  const streams = new Map();   // key "address/stream" -> { maps, transit, seen, queue, value, name }
  const sock = dgram.createSocket('udp4');
  sock.on('message', (msg, from) => {
    const arrival = now(), f = parseFrame(new Uint8Array(msg));
    if (f.error || f.skip) return;
    const key = `${from.address}:${from.port}/${f.stream}`;
    const s = streams.get(key) ?? { maps: new Map(), transit: Infinity, seen: new Set(), queue: [], value: null, name: String(f.stream) };
    streams.set(key, s);
    s.transit = Math.min(s.transit, arrival - f.clock);   // the clock offset guessed from the fastest frame (PROTOCOL.md 6)
    if (f.type === 3) { s.maps.set(f.map, f.json); s.name = f.json.name ?? s.name; return; }
    const m = f.map ? s.maps.get(f.map) : null, k = f.values.length;
    if (f.map && !m) return;                            // a full receiver holds it for its MAP (PROTOCOL.md 4.1)
    const period = !f.offsets && k > 1 ? (m && m.rate > 0 ? 1e6 / m.rate : null) : 0;
    if (period === null) return;                        // regular, k above 1, no rate: not timed (PROTOCOL.md 4.1)
    for (let i = 0; i < k; i++) {
      const q = (f.seq + i) >>> 0;
      if (s.seen.has(q)) continue;                      // keep the first copy of each seq (PROTOCOL.md 6.2)
      s.seen.add(q);
      if (s.seen.size > 4096) s.seen.delete(s.seen.values().next().value);
      const t = f.clock + (f.offsets ? f.offsets[i] : i * period);
      s.queue.push({ t, v: f.values[i].map((raw, c) => unit(raw, f.format, m?.channels?.[c])) });
    }
    s.queue.sort((a, b) => a.t - b.t);
  });
  // Every millisecond: play what is due at clock + offset + D; between samples hold the last one (no interpolation).
  setInterval(() => {
    const t = now();
    for (const s of streams.values()) while (s.queue.length && s.queue[0].t + s.transit + D <= t) s.value = s.queue.shift().v;
  }, 1);
  const t0 = now();
  setInterval(() => {
    for (const [key, s] of streams) if (s.value) console.log(`${((now() - t0) / 1e6).toFixed(2)} s  ${key} ${s.name}  ${s.value.map((v) => v.toFixed(3)).join(' ')}`);
  }, 250);
  sock.bind(port, () => console.log(`minimal-receive: udp ${port}, delay ${D / 1000} ms`));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
