// Frames on a byte stream (TCP, serial; PROTOCOL.md 1.1): each frame is preceded by its length as a u16, little endian.
// Datagrams and WebSocket messages carry one frame each and need none of this.
import { HEAD } from './frame.mjs';

export const STREAM_PREFIX = 2, STREAM_MAX = 0xffff;

// One frame's bytes in, the same bytes with their length in front out.
export function encodeStream(frame) {
  if (frame.length < HEAD || frame.length > STREAM_MAX) throw new RangeError(`a framed length is ${HEAD} to ${STREAM_MAX}`);
  const out = new Uint8Array(STREAM_PREFIX + frame.length);
  out[0] = frame.length & 255; out[1] = frame.length >> 8;
  out.set(frame, STREAM_PREFIX);
  return out;
}

// push(chunk) with any split of the stream; onFrame(bytes) once per whole frame. A length under the head's 16 bytes
// cannot be resynchronised on a byte stream, so the reader stops, calls onError and refuses further chunks.
export function streamReader({ onFrame, onError = () => {} }) {
  let buf = new Uint8Array(0), broken = null;
  return {
    push(chunk) {
      if (broken) return false;
      const next = new Uint8Array(buf.length + chunk.length);
      next.set(buf); next.set(chunk, buf.length);
      let o = 0;
      while (next.length - o >= STREAM_PREFIX) {
        const len = next[o] | (next[o + 1] << 8);
        if (len < HEAD) { broken = 'length'; buf = new Uint8Array(0); onError(broken); return false; }
        if (next.length - o - STREAM_PREFIX < len) break;
        onFrame(next.slice(o + STREAM_PREFIX, o + STREAM_PREFIX + len));
        o += STREAM_PREFIX + len;
      }
      buf = next.slice(o);
      return true;
    },
    get pending() { return buf.length; },
    get error() { return broken; },
  };
}

// COBS and CRC-16 for a raw UART (PROTOCOL.md 1.1), chosen per link: the frame, its CRC-16/CCITT-FALSE as a u16 little
// endian, COBS encoded (no zero byte inside), then one zero byte. A reader resynchronises at the next zero after any
// error, so a corrupted byte costs one frame, never the connection.
export const COBS_MAX = (len) => len + 2 + Math.floor((len + 2) / 254) + 2;

// Polynomial 0x1021, initial 0xFFFF, not reflected, no final XOR: '123456789' gives 0x29b1.
export function crc16(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

export function encodeCobs(frame) {
  if (frame.length < HEAD || frame.length > STREAM_MAX) throw new RangeError(`a framed length is ${HEAD} to ${STREAM_MAX}`);
  const crc = crc16(frame), n = frame.length + 2, out = new Uint8Array(COBS_MAX(frame.length));
  let o = 1, codeAt = 0;
  for (let i = 0; i < n; i++) {
    const c = i < frame.length ? frame[i] : i === frame.length ? crc & 255 : crc >> 8;
    if (c === 0) { out[codeAt] = o - codeAt; codeAt = o++; continue; }
    out[o++] = c;
    if (o - codeAt === 0xff) { out[codeAt] = 0xff; codeAt = o++; }
  }
  out[codeAt] = o - codeAt;
  out[o++] = 0;
  return out.slice(0, o);
}

// push(chunk) with any split; onFrame(bytes) per good frame. Bad packets are counted (cobs, crc, oversize) and
// skipped. max: the longest encoded packet kept; a longer one is dropped at its zero.
export function cobsReader({ onFrame, max = COBS_MAX(STREAM_MAX) }) {
  let buf = new Uint8Array(Math.min(max, 2048)), have = 0, over = false;
  const counts = { frames: 0, cobs: 0, crc: 0, oversize: 0 };
  const packet = () => {
    const out = new Uint8Array(have);
    let i = 0, o = 0;
    while (i < have) {
      const code = buf[i++];
      if (i + code - 1 > have) return null;
      for (let k = 1; k < code; k++) out[o++] = buf[i++];
      if (code < 0xff && i < have) out[o++] = 0;
    }
    return out.subarray(0, o);
  };
  return {
    push(chunk) {
      for (const c of chunk) {
        if (c !== 0) {
          if (have >= max) { over = true; continue; }
          if (have === buf.length) { const b = new Uint8Array(Math.min(max, buf.length * 2)); b.set(buf); buf = b; }
          buf[have++] = c;
          continue;
        }
        if (over) { counts.oversize++; over = false; have = 0; continue; }
        if (!have) continue; // an empty packet: a zero sent to resynchronise
        const m = packet();
        have = 0;
        if (!m || m.length < HEAD + 2 || m.length > STREAM_MAX + 2) { counts.cobs++; continue; }
        const f = m.subarray(0, m.length - 2);
        if (crc16(f) !== (m[m.length - 2] | (m[m.length - 1] << 8))) { counts.crc++; continue; }
        counts.frames++;
        onFrame(f.slice());
      }
      return true;
    },
    get counts() { return { ...counts }; },
    get pending() { return have; },
  };
}
