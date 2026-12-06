// Frames on a byte stream (TCP, serial; SPEC.md 1.1): each frame is preceded by its length as a u16, little endian.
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
