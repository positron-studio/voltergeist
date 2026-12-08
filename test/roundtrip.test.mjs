// Random frames survive encode then decode; the encoder refuses what the decoder would reject.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, SAMPLES, EVENTS, MAP, PING, PONG, CLOCK, REPORT, HELLO, F32, I16, I24 } from '../src/frame.mjs';
import { prng } from '../src/signals.mjs';
import { toUnit, fromUnit, samplesMap } from '../src/map.mjs';

const rnd = prng(7);
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const f32 = (x) => Math.fround(x);

test('random SAMPLES frames round trip in every format and flag combination', () => {
  for (let trial = 0; trial < 500; trial++) {
    const format = [F32, I16, I24][trial % 3], n = int(1, 40), k = int(1, 30);
    const r = trial % 2 && k >= 2 ? int(1, Math.floor(k / 2)) : 0, irregular = trial % 4 >= 2;
    const lim = format === I16 ? 32767 : 8388607;
    const values = Array.from({ length: k }, () => Array.from({ length: n }, () => (format === F32 ? f32(rnd() * 20 - 10) : int(-lim - 1, lim))));
    const f = { type: SAMPLES, stream: int(0, 65535), seq: int(0, 2 ** 32 - 1), clock: rnd() * 1e15, channels: n, format,
      map: int(0, 65535), redundant: r, values };
    if (irregular) { let t = 0; f.offsets = values.map((_, i) => (i ? (t += int(0, 5000)) : 0)); }
    const back = decode(encode(f));
    assert.equal(back.ok, true, back.error);
    assert.deepEqual(back.frame, f);
  }
});

test('EVENTS, MAP and transport messages round trip', () => {
  const frames = [
    { type: EVENTS, stream: 3, seq: 9, clock: 1.5, map: 2, redundant: 1, events: [
      { offset: 0, channel: 0, kind: 3, note: 64, value: 0.5 }, { offset: 10, channel: 0, kind: 4, note: 64, value: 0 }] },
    { type: MAP, stream: 3, seq: 11, clock: 2, map: 2, json: { name: 'n', kind: 'events', channels: [{ name: 'k' }] } },
    { type: HELLO, stream: 0, seq: 0, clock: 3, role: 2, name: 'pi' },
    { type: PING, stream: 1, seq: 5, clock: 4 },
    { type: PONG, stream: 1, seq: 5, clock: 6, t0: 4, t1: 5 },
    { type: CLOCK, stream: 0, seq: 1, clock: 7, offset: -3.25, rtt: 100 },
    { type: REPORT, stream: 1, seq: 2, clock: 8, fraction: 255, lateFired: 3, lost: -1, highest: 77, jitter: 4, late: 1, recovered: 2 },
  ];
  for (const f of frames) assert.deepEqual(decode(encode(f)).frame, f);
});

test('the encoder refuses frames the spec forbids', () => {
  const base = { type: SAMPLES, stream: 1, seq: 0, clock: 0, channels: 1, format: F32, map: 1, values: [[0], [0], [0]] };
  assert.throws(() => encode({ ...base, redundant: 2 }), /outnumber/);
  assert.throws(() => encode({ ...base, map: 65536 }));
  assert.throws(() => encode({ type: MAP, stream: 1, seq: 0, clock: 0, map: 0, json: { name: 'n', kind: 'events', channels: [{ name: 'k' }] } }));
  assert.equal(decode(encode({ ...base, map: 0, redundant: 0 })).frame.map, 0); // map id 0: no map, raw values
  assert.throws(() => encode({ ...base, channels: 2 }));
  assert.throws(() => encode({ ...base, ext: { type: 1, data: new Uint8Array(3) } }), /32 bit/);
  // A frame a reader rejects is refused here, not dropped at the receiver where it reads as loss (as the C encoder).
  assert.throws(() => encode({ ...base, values: [[0], [NaN], [0]] }), /reject this frame \(value\)/);
  assert.throws(() => encode({ ...base, values: [[0], [Infinity], [0]] }), /\(value\)/);
  assert.throws(() => encode({ ...base, clock: NaN }), /\(clock\)/);
  assert.throws(() => encode({ ...base, offsets: [0, 20, 10] }), /\(offsets\)/);
  const ev = (offsets) => ({ type: EVENTS, stream: 1, seq: 0, clock: 0, map: 1, redundant: 0, events: offsets.map((offset) => ({ offset, channel: 0, kind: 1, value: 1 })) });
  assert.ok(encode(ev([0, 5, 5])));
  assert.throws(() => encode(ev([5, 0])), /\(offsets\)/);
  assert.throws(() => encode({ ...ev([0]), events: [{ offset: 0, channel: 0, kind: 1, value: NaN }] }), /\(value\)/);
});

test('integer formats clamp on encode instead of wrapping', () => {
  const f = { type: SAMPLES, stream: 1, seq: 0, clock: 0, channels: 2, format: I16, map: 1, redundant: 0, values: [[40000, -40000]] };
  assert.deepEqual(decode(encode(f)).frame.values, [[32767, -32768]]);
});

test('toUnit and fromUnit map integers across a channel range', () => {
  const ch = { name: 'v', min: -5, max: 5 };
  assert.equal(fromUnit(5, 'i16', ch), 32767);
  assert.equal(fromUnit(-5, 'i16', ch), -32767);
  assert.equal(fromUnit(0, 'i24', ch), 0);
  assert.ok(Math.abs(toUnit(fromUnit(1.234, 'i16', ch), 'i16', ch) - 1.234) < 2e-4);
  assert.ok(Math.abs(toUnit(fromUnit(1.234, 'i24', ch), 'i24', ch) - 1.234) < 1e-6);
  assert.equal(toUnit(-32768, 'i16', ch), -5);
  assert.equal(fromUnit(3.5, 'f32', ch), 3.5);
  assert.throws(() => samplesMap({ name: 'x', rate: 0, channels: ['a'] }), /rate/);
});

test('a frame is at most 65535 bytes, on encode and on decode (PROTOCOL.md 1.2)', () => {
  const big = { type: SAMPLES, stream: 1, seq: 0, clock: 0, channels: 255, format: F32, map: 1, redundant: 0,
    values: Array.from({ length: 255 }, () => new Array(255).fill(0)) };
  assert.throws(() => encode(big), /at most 65535 bytes, this one would be 260124/);
  const raw = new Uint8Array(260124);
  raw.set([0x10, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 1, 1, 0, 255, 0, 0, 0]);
  assert.deepEqual(decode(raw), { ok: false, error: 'length' });
  // 65535 exactly is a frame: an unknown type with a 65519 byte body is skipped; one byte more is a reject, not a skip.
  const edge = encode({ type: 9, stream: 1, seq: 0, clock: 0, body: new Uint8Array(65519) });
  assert.equal(edge.length, 65535);
  assert.equal(decode(edge).frame.unknown, true);
  assert.throws(() => encode({ type: 9, stream: 1, seq: 0, clock: 0, body: new Uint8Array(65520) }), /at most 65535/);
  const over = new Uint8Array(65536); over.set(edge);
  assert.deepEqual(decode(over), { ok: false, error: 'length' });
});

test('a MAP key given twice keeps its last value; a BOM is not JSON whitespace; a HELLO name keeps it', () => {
  const t = '{"name":"a","kind":"events","channels":[{"name":"x"}],"name":"b"}';
  const te = new TextEncoder(), j = te.encode(t);
  const frame = (pre) => Uint8Array.from([0x10, 3, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, (j.length + pre.length) & 255, (j.length + pre.length) >> 8, ...pre, ...j]);
  assert.equal(decode(frame([])).frame.json.name, 'b');
  assert.deepEqual(decode(frame([0xef, 0xbb, 0xbf])), { ok: false, error: 'json' });
  const hello = decode(encode({ type: HELLO, stream: 0, seq: 0, clock: 0, role: 1, name: '﻿pi' }));
  assert.equal(hello.frame.name, '﻿pi');
});
