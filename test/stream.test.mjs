// Byte stream framing (SPEC.md 1.1): a u16 little endian length before each frame, any split of the chunks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, SAMPLES, PING, F32 } from '../src/frame.mjs';
import { encodeStream, streamReader } from '../src/stream.mjs';

const frames = [
  encode({ type: PING, stream: 1, seq: 1, clock: 10 }),
  encode({ type: SAMPLES, stream: 2, seq: 0, clock: 20, channels: 2, format: F32, map: 1, values: [[1, 2], [3, 4]] }),
  encode({ type: PING, stream: 1, seq: 2, clock: 30 }),
];
const wire = () => { const parts = frames.map(encodeStream), out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

test('the prefix is the frame length, u16 little endian', () => {
  const b = encodeStream(frames[1]);
  assert.equal(b[0] | (b[1] << 8), frames[1].length);
  assert.deepEqual(b.subarray(2), frames[1]);
});

test('one chunk holding every frame gives every frame', () => {
  const got = [];
  streamReader({ onFrame: (f) => got.push(f) }).push(wire());
  assert.deepEqual(got, frames);
});

test('every split point, and one byte at a time, gives the same frames', () => {
  const w = wire();
  for (let cut = 0; cut <= w.length; cut++) {
    const got = [], r = streamReader({ onFrame: (f) => got.push(f) });
    r.push(w.subarray(0, cut)); r.push(w.subarray(cut));
    assert.deepEqual(got, frames, `cut at ${cut}`);
    assert.equal(r.pending, 0);
  }
  const got = [], r = streamReader({ onFrame: (f) => got.push(f) });
  for (const byte of w) r.push(Uint8Array.of(byte));
  assert.deepEqual(got.map((f) => decode(f).frame.seq), [1, 0, 2]);
});

test('a length shorter than the head stops the reader for good', () => {
  const got = [], errors = [], r = streamReader({ onFrame: (f) => got.push(f), onError: (e) => errors.push(e) });
  const w = wire(), bad = Uint8Array.of(5, 0, 1, 2, 3, 4, 5);
  const all = new Uint8Array(encodeStream(frames[0]).length + bad.length + w.length);
  all.set(encodeStream(frames[0])); all.set(bad, encodeStream(frames[0]).length); all.set(w, encodeStream(frames[0]).length + bad.length);
  assert.equal(r.push(all), false);
  assert.equal(got.length, 1);
  assert.deepEqual(errors, ['length']);
  assert.equal(r.push(w), false);
  assert.equal(got.length, 1);
});

test('a frame too long for the u16 prefix, or shorter than a head, is refused on encode', () => {
  assert.throws(() => encodeStream(new Uint8Array(65536)), /framed length/);
  assert.throws(() => encodeStream(new Uint8Array(15)), /framed length/);
});
