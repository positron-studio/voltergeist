// Frames of the wire format (PROTOCOL.md): encode(frame) gives bytes, decode(bytes) gives { ok, frame } or { ok: false, error }.
// Little endian. Every frame starts with the 16 byte head; the body depends on the type.
import { validateMap } from './map.mjs';
import { checkMessage } from './midi-encode.mjs';

export const VERSION = 1, HEAD = 16, FRAME_MAX = 0xffff;
export const FLAG_EXT = 1, FLAG_IRREGULAR = 2, FLAG_REDUNDANT = 4, FLAG_RESERVED = 8;
export const SAMPLES = 1, EVENTS = 2, MAP = 3, MIDI = 4;
export const HELLO = 16, PING = 17, PONG = 18, CLOCK = 19, REPORT = 20;
export const F32 = 1, I16 = 2, I24 = 3;
export const FORMAT_SIZE = { 1: 4, 2: 2, 3: 3 };
export const FORMAT_NAME = { 1: 'f32', 2: 'i16', 3: 'i24' };
export const FORMAT_ID = { f32: 1, i16: 2, i24: 3 };
export const GATE = 1, TRIGGER = 2, NOTE_ON = 3, NOTE_OFF = 4;
// ROLE_CLASH: a relay's HELLO to the later of two sources on one stream id in one room (PROTOCOL.md 2, 5.1).
export const ROLE_SENDER = 1, ROLE_RECEIVER = 2, ROLE_BOTH = 3, ROLE_CLASH = 4;
export const EVENT_SIZE = 12, SAMPLES_BODY = 8, EVENTS_BODY = 4, MAP_BODY = 4, MIDI_BODY = 4, MIDI_RECORD = 6;

const view = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const te = new TextEncoder();
// ignoreBOM keeps a leading U+FEFF as a character (PROTOCOL.md 4.3, 5.1): a MAP starting with one is not JSON.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const INT_RANGE = { 2: [-32768, 32767], 3: [-8388608, 8388607] };

function writeValue(v, o, fmt, x) {
  if (fmt === F32) v.setFloat32(o, x, true);
  else if (fmt === I16) v.setInt16(o, x, true);
  else { const u = x < 0 ? x + 0x1000000 : x; v.setUint8(o, u & 255); v.setUint8(o + 1, (u >> 8) & 255); v.setUint8(o + 2, (u >> 16) & 255); }
}
function readValue(v, o, fmt) {
  if (fmt === F32) return v.getFloat32(o, true);
  if (fmt === I16) return v.getInt16(o, true);
  const u = v.getUint8(o) | (v.getUint8(o + 1) << 8) | (v.getUint8(o + 2) << 16);
  return u & 0x800000 ? u - 0x1000000 : u;
}

function fail(msg) { throw new RangeError(msg); }

// The body length of a frame object, before the extension.
function bodySize(f) {
  switch (f.type) {
    case SAMPLES: {
      const k = f.values.length, n = f.channels;
      return SAMPLES_BODY + (f.offsets ? 4 * k : 0) + k * n * FORMAT_SIZE[f.format];
    }
    case EVENTS: return EVENTS_BODY + EVENT_SIZE * f.events.length;
    case MAP: return MAP_BODY + te.encode(JSON.stringify(f.json)).length;
    case MIDI: return MIDI_BODY + f.messages.reduce((n, m) => n + MIDI_RECORD + m.bytes.length, 0);
    case HELLO: return 4 + te.encode(f.name ?? '').length;
    case PING: return 0;
    case PONG: case CLOCK: return 16;
    case REPORT: return 24;
    default: return f.body ? f.body.length : 0;
  }
}

// Throws rather than write a frame a reader rejects (NaN or infinite values, decreasing offsets, a bad map), as the C
// encoder refuses: otherwise the frame is dropped at the receiver and reads as loss.
export function encode(f) {
  const buf = write(f), r = decode(buf);
  if (!r.ok) fail(`encode: a reader would reject this frame (${r.error})`);
  return buf;
}

function write(f) {
  const ext = f.ext;
  if (ext && (ext.data.length % 4 || ext.data.length / 4 > 0xffff)) fail('extension data must be whole 32 bit words');
  let flags = ext ? FLAG_EXT : 0;
  if (f.type === SAMPLES && f.offsets) flags |= FLAG_IRREGULAR;
  if ((f.type === SAMPLES || f.type === EVENTS || f.type === MIDI) && f.redundant > 0) flags |= FLAG_REDUNDANT;
  const B = HEAD + (ext ? 4 + ext.data.length : 0), size = B + bodySize(f);
  if (size > FRAME_MAX) fail(`a frame is at most ${FRAME_MAX} bytes, this one would be ${size}`);
  const buf = new Uint8Array(size), v = view(buf);
  v.setUint8(0, (VERSION << 4) | flags); v.setUint8(1, f.type);
  v.setUint16(2, f.stream ?? 0, true); v.setUint32(4, (f.seq ?? 0) >>> 0, true); v.setFloat64(8, f.clock ?? 0, true);
  if (ext) { v.setUint16(HEAD, ext.type, true); v.setUint16(HEAD + 2, ext.data.length / 4, true); buf.set(ext.data, HEAD + 4); }
  let o = B;
  switch (f.type) {
    case SAMPLES: {
      const k = f.values.length, n = f.channels, fmt = f.format, size = FORMAT_SIZE[fmt], r = f.redundant ?? 0;
      if (!(n >= 1 && n <= 255) || !size || !(k >= 1 && k <= 255) || !(f.map >= 0 && f.map <= 0xffff)) fail('bad samples frame');
      if (2 * r > k) fail('redundant samples may not outnumber new ones');
      v.setUint8(o, n); v.setUint8(o + 1, fmt); v.setUint16(o + 2, f.map, true); v.setUint8(o + 4, k); v.setUint8(o + 5, r);
      o += SAMPLES_BODY;
      if (f.offsets) for (let i = 0; i < k; i++, o += 4) v.setInt32(o, f.offsets[i], true);
      for (let i = 0; i < k; i++) {
        const row = f.values[i];
        if (row.length !== n) fail('every sample has one value per channel');
        for (let c = 0; c < n; c++, o += size) {
          let x = row[c];
          if (fmt !== F32) { const [lo, hi] = INT_RANGE[fmt]; x = Math.max(lo, Math.min(hi, Math.round(x))); }
          writeValue(v, o, fmt, x);
        }
      }
      break;
    }
    case EVENTS: {
      const m = f.events.length, r = f.redundant ?? 0;
      if (!(m >= 1 && m <= 255) || !(f.map >= 0 && f.map <= 0xffff) || 2 * r > m) fail('bad events frame');
      v.setUint8(o, m); v.setUint8(o + 1, r); v.setUint16(o + 2, f.map, true); o += EVENTS_BODY;
      for (const e of f.events) {
        v.setInt32(o, e.offset, true); v.setUint8(o + 4, e.channel); v.setUint8(o + 5, e.kind);
        v.setUint16(o + 6, e.note ?? 0, true); v.setFloat32(o + 8, e.value ?? 0, true); o += EVENT_SIZE;
      }
      break;
    }
    case MIDI: {
      const m = f.messages.length, r = f.redundant ?? 0;
      if (!(m >= 1 && m <= 255) || 2 * r > m) fail('bad midi frame');
      v.setUint8(o, m); v.setUint8(o + 1, r); v.setUint16(o + 2, 0, true); o += MIDI_BODY;
      for (const x of f.messages) {
        const why = checkMessage(x.bytes);
        if (why) fail(`midi message: ${why}`);
        v.setInt32(o, x.offset, true); v.setUint16(o + 4, x.bytes.length, true); buf.set(x.bytes, o + MIDI_RECORD);
        o += MIDI_RECORD + x.bytes.length;
      }
      break;
    }
    case MAP: {
      const text = te.encode(JSON.stringify(f.json));
      if (!(f.map >= 1 && f.map <= 0xffff) || text.length > 0xffff) fail('bad map frame');
      v.setUint16(o, f.map, true); v.setUint16(o + 2, text.length, true); buf.set(text, o + 4);
      break;
    }
    case HELLO: v.setUint8(o, f.role); buf.set(te.encode(f.name ?? ''), o + 4); break;
    case PONG: v.setFloat64(o, f.t0, true); v.setFloat64(o + 8, f.t1, true); break;
    case CLOCK: v.setFloat64(o, f.offset, true); v.setFloat64(o + 8, f.rtt, true); break;
    case REPORT:
      v.setUint8(o, f.fraction); v.setUint16(o + 2, f.lateFired ?? 0, true); v.setInt32(o + 4, f.lost, true); v.setUint32(o + 8, f.highest >>> 0, true);
      v.setUint32(o + 12, f.jitter, true); v.setUint32(o + 16, f.late, true); v.setUint32(o + 20, f.recovered, true);
      break;
    default: if (f.body) buf.set(f.body, o);
  }
  return buf;
}

const no = (error) => ({ ok: false, error });

// Objects and arrays nested in a MAP, the outer object counting 1 (PROTOCOL.md 4.3). Iterative: no recursion to overflow.
export const JSON_DEPTH = 32;
function jsonDepth(x) {
  let max = 0;
  const stack = [[x, 1]];
  while (stack.length) {
    const [v, d] = stack.pop();
    if (v === null || typeof v !== 'object') continue;
    if (d > max) max = d;
    for (const c of Object.values(v)) stack.push([c, d + 1]);
  }
  return max;
}

// Offsets must start at 0 (samples) and never decrease.
function offsetsOk(list, first0) {
  if (first0 && list[0] !== 0) return false;
  for (let i = 0; i < list.length; i++) if (list[i] < 0 || (i && list[i] < list[i - 1])) return false;
  return true;
}

export function decode(input) {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (buf.length < HEAD) return no('short');
  if (buf.length > FRAME_MAX) return no('length');
  const v = view(buf), b0 = v.getUint8(0);
  if (b0 >> 4 !== VERSION) return no('version');
  const flags = b0 & 15;
  if (flags & FLAG_RESERVED) return no('flags');
  const f = { type: v.getUint8(1), stream: v.getUint16(2, true), seq: v.getUint32(4, true), clock: v.getFloat64(8, true) };
  if (!Number.isFinite(f.clock)) return no('clock');
  let o = HEAD;
  if (flags & FLAG_EXT) {
    if (buf.length < o + 4) return no('short');
    const words = v.getUint16(o + 2, true);
    if (buf.length < o + 4 + words * 4) return no('short');
    f.ext = { type: v.getUint16(o, true), data: buf.slice(o + 4, o + 4 + words * 4) };
    o += 4 + words * 4;
  }
  const irr = !!(flags & FLAG_IRREGULAR), red = !!(flags & FLAG_REDUNDANT), len = buf.length;
  const flagsFor = (allowIrr, allowRed) => (irr && !allowIrr) || (red && !allowRed);
  switch (f.type) {
    case SAMPLES: {
      if (len < o + SAMPLES_BODY) return no('short');
      const n = v.getUint8(o), fmt = v.getUint8(o + 1), map = v.getUint16(o + 2, true), k = v.getUint8(o + 4), r = v.getUint8(o + 5);
      if (n === 0) return no('channels');
      if (!FORMAT_SIZE[fmt]) return no('format');
      if (k === 0) return no('count');
      if (red ? r === 0 || 2 * r > k : r !== 0) return no('redundant');
      const size = FORMAT_SIZE[fmt];
      if (len !== o + SAMPLES_BODY + (irr ? 4 * k : 0) + k * n * size) return no('length');
      o += SAMPLES_BODY;
      Object.assign(f, { channels: n, format: fmt, map, redundant: r });
      if (irr) {
        f.offsets = [];
        for (let i = 0; i < k; i++, o += 4) f.offsets.push(v.getInt32(o, true));
        if (!offsetsOk(f.offsets, true)) return no('offsets');
      }
      f.values = [];
      for (let i = 0; i < k; i++) {
        const row = [];
        for (let c = 0; c < n; c++, o += size) {
          const x = readValue(v, o, fmt);
          if (!Number.isFinite(x)) return no('value');
          row.push(x);
        }
        f.values.push(row);
      }
      return { ok: true, frame: f };
    }
    case EVENTS: {
      if (flagsFor(false, true)) return no('flags');
      if (len < o + EVENTS_BODY) return no('short');
      const m = v.getUint8(o), r = v.getUint8(o + 1), map = v.getUint16(o + 2, true);
      if (m === 0) return no('count');
      if (red ? r === 0 || 2 * r > m : r !== 0) return no('redundant');
      if (len !== o + EVENTS_BODY + EVENT_SIZE * m) return no('length');
      o += EVENTS_BODY;
      Object.assign(f, { map, redundant: r, events: [] });
      for (let i = 0; i < m; i++, o += EVENT_SIZE) {
        const e = { offset: v.getInt32(o, true), channel: v.getUint8(o + 4), kind: v.getUint8(o + 5),
          note: v.getUint16(o + 6, true), value: v.getFloat32(o + 8, true) };
        if (e.kind === 0) return no('kind');
        if (!Number.isFinite(e.value)) return no('value');
        f.events.push(e);
      }
      if (!offsetsOk(f.events.map((e) => e.offset), false)) return no('offsets');
      return { ok: true, frame: f };
    }
    case MIDI: {
      if (flagsFor(false, true)) return no('flags');
      if (len < o + MIDI_BODY) return no('short');
      const m = v.getUint8(o), r = v.getUint8(o + 1);
      if (m === 0) return no('count');
      if (red ? r === 0 || 2 * r > m : r !== 0) return no('redundant');
      o += MIDI_BODY;
      Object.assign(f, { redundant: r, messages: [] });
      for (let i = 0; i < m; i++) {
        if (len < o + MIDI_RECORD) return no('length');
        const offset = v.getInt32(o, true), L = v.getUint16(o + 4, true);
        if (len < o + MIDI_RECORD + L) return no('length');
        const bytes = Array.from(buf.subarray(o + MIDI_RECORD, o + MIDI_RECORD + L)), why = checkMessage(bytes);
        if (why) return no(why);
        f.messages.push({ offset, bytes });
        o += MIDI_RECORD + L;
      }
      if (o !== len) return no('length');
      if (!offsetsOk(f.messages.map((x) => x.offset), false)) return no('offsets');
      return { ok: true, frame: f };
    }
    case MAP: {
      if (flagsFor(false, false)) return no('flags');
      if (len < o + MAP_BODY) return no('short');
      const map = v.getUint16(o, true), L = v.getUint16(o + 2, true);
      if (map === 0) return no('map-id');
      if (len !== o + MAP_BODY + L) return no('length');
      let json;
      try { json = JSON.parse(utf8.decode(buf.subarray(o + MAP_BODY))); } catch { return no('json'); }
      if (!json || typeof json !== 'object' || Array.isArray(json) || jsonDepth(json) > JSON_DEPTH) return no('json');
      if (validateMap(json)) return no('map');
      Object.assign(f, { map, json });
      return { ok: true, frame: f };
    }
    case HELLO: {
      if (flagsFor(false, false)) return no('flags');
      if (len < o + 4) return no('short');
      f.role = v.getUint8(o);
      if (f.role === 0) return no('role');
      try { f.name = utf8.decode(buf.subarray(o + 4)); } catch { return no('utf8'); }
      return { ok: true, frame: f };
    }
    case PING:
      if (flagsFor(false, false)) return no('flags');
      return len === o ? { ok: true, frame: f } : no('length');
    case PONG: case CLOCK: {
      if (flagsFor(false, false)) return no('flags');
      if (len !== o + 16) return no('length');
      const a = v.getFloat64(o, true), b = v.getFloat64(o + 8, true);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return no('value');
      if (f.type === PONG) Object.assign(f, { t0: a, t1: b }); else Object.assign(f, { offset: a, rtt: b });
      return { ok: true, frame: f };
    }
    case REPORT:
      if (flagsFor(false, false)) return no('flags');
      if (len !== o + 24) return no('length');
      Object.assign(f, { fraction: v.getUint8(o), lateFired: v.getUint16(o + 2, true), lost: v.getInt32(o + 4, true), highest: v.getUint32(o + 8, true),
        jitter: v.getUint32(o + 12, true), late: v.getUint32(o + 16, true), recovered: v.getUint32(o + 20, true) });
      return { ok: true, frame: f };
    default:
      // A type this reader does not know is skipped, not rejected (PROTOCOL.md, "Unknown types").
      f.unknown = true;
      return { ok: true, frame: f };
  }
}
