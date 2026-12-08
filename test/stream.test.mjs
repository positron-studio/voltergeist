// Byte stream framing (PROTOCOL.md 1.1): a u16 little endian length before each frame, any split of the chunks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, SAMPLES, PING, F32 } from '../src/frame.mjs';
import { encodeStream, streamReader, crc16, encodeCobs, cobsReader, COBS_MAX } from '../src/stream.mjs';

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

// COBS and CRC-16 framing for a raw UART (PROTOCOL.md 1.1).
const cobsWire = () => { const parts = frames.map(encodeCobs), out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

test('CRC-16/CCITT-FALSE check value, and a COBS packet has one zero, at its end', () => {
  assert.equal(crc16(new TextEncoder().encode('123456789')), 0x29b1);
  for (const f of frames) {
    const p = encodeCobs(f);
    assert.equal(p.indexOf(0), p.length - 1);
    assert.ok(p.length <= COBS_MAX(f.length));
  }
});

test('COBS: any split of the chunks gives every frame, and long runs without a zero encode and decode', () => {
  const long = encode({ type: SAMPLES, stream: 3, seq: 0, clock: 1, channels: 1, format: F32, map: 1, values: Array.from({ length: 200 }, () => [1.2345]) }); // 800 bytes with no zero: several 254 byte blocks
  const w = new Uint8Array([...cobsWire(), ...encodeCobs(long)]);
  for (const step of [1, 3, 7, w.length]) {
    const got = [], r = cobsReader({ onFrame: (b) => got.push(b) });
    for (let i = 0; i < w.length; i += step) r.push(w.subarray(i, i + step));
    assert.deepEqual(got, [...frames, long]);
    assert.equal(decode(got[3]).ok, true);
  }
});

test('COBS: a corrupted byte costs that frame only; the reader resynchronises at the next zero', () => {
  const w = cobsWire(), first = encodeCobs(frames[0]).length;
  const bad = w.slice(); bad[3] ^= 0x40; // inside the first packet, not its zero
  const got = [], r = cobsReader({ onFrame: (b) => got.push(b) });
  r.push(bad);
  assert.deepEqual(got, frames.slice(1));
  assert.equal(r.counts.crc + r.counts.cobs, 1);
  // A dropped zero joins two packets into one bad one; the third still arrives.
  const joined = new Uint8Array([...w.subarray(0, first - 1), ...w.subarray(first)]), got2 = [], r2 = cobsReader({ onFrame: (b) => got2.push(b) });
  r2.push(joined);
  assert.deepEqual(got2, frames.slice(2));
  // Garbage before the first zero, and a packet longer than max, are skipped.
  const got3 = [], r3 = cobsReader({ onFrame: (b) => got3.push(b), max: 64 });
  r3.push(new Uint8Array([9, 9, 9, 0, ...new Uint8Array(100).fill(5), 0, ...w]));
  assert.deepEqual(got3, frames);
  assert.equal(r3.counts.oversize, 1);
});

// TCP for real: a sender on this machine writes 2,000 SAMPLES frames through a TCP socket in random sized writes, with
// Nagle off so the kernel's own segmenting shows; the receiver's chunks are whatever TCP hands it. Every frame decodes.
test('over a real TCP socket, in random writes, every frame arrives whole and in order', async () => {
  const net = await import('node:net');
  const { prng } = await import('../src/signals.mjs');
  const rnd = prng(7), N = 2000;
  const sent = Array.from({ length: N }, (_, i) => encode({ type: SAMPLES, stream: 9, seq: i * 10, clock: 1e6 + i * 10000, channels: 8,
    format: F32, map: 1, redundant: 0, values: Array.from({ length: 10 }, (_, k) => Array.from({ length: 8 }, (_, c) => (i + k + c) / 100)) }));
  const got = [], chunks = [];
  let bad = 0;
  const server = net.createServer((sock) => {
    const r = streamReader({ onFrame: (f) => got.push(f), onError: () => bad++ });
    sock.on('data', (d) => { chunks.push(d.length); r.push(new Uint8Array(d.buffer, d.byteOffset, d.length)); });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const client = net.connect(server.address().port, '127.0.0.1');
  client.setNoDelay(true);
  await new Promise((ok) => client.once('connect', ok));
  const all = Buffer.concat(sent.map((f) => Buffer.from(encodeStream(f))));
  for (let o = 0; o < all.length;) { const n = 1 + Math.floor(rnd() * 700); client.write(all.subarray(o, o + n)); o += n; }
  await new Promise((ok) => client.end(ok));
  const end = Date.now() + 5000;
  while (got.length < N && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  server.close();
  assert.equal(bad, 0);
  assert.equal(got.length, N);
  for (let i = 0; i < N; i++) assert.deepEqual(got[i], sent[i], `frame ${i}`);
  assert.ok(decode(got[N - 1]).ok);
  assert.ok(chunks.length > 1, `TCP handed over ${chunks.length} chunks`);
});
