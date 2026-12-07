// Safety limits (PROTOCOL.md 6.1): clamp and slew per channel in the receiver, the receiver's own limits over the map's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channelLimit, parseLimits, limitsFor } from '../src/limit.mjs';
import { createReceiver } from '../src/receiver.mjs';
import { decode, encode, MAP, CLOCK, SAMPLES, F32 } from '../src/frame.mjs';
import { validateMap } from '../src/map.mjs';

test('clamp holds both ends', () => {
  const l = channelLimit({ clamp: [0, 4] });
  assert.deepEqual([-3, 0, 2.5, 4, 9].map((x, i) => l.apply(x, i)), [0, 0, 2.5, 4, 4]);
});

test('slew turns a step into a ramp of at most slew units a second', () => {
  const l = channelLimit({ slew: 10 });  // 10 V/s: 0.01 V per ms
  const out = [0, 1, 2, 3, 50, 100, 200].map((ms) => l.apply(ms === 0 ? 0 : 5, ms * 1000));
  assert.deepEqual(out.map((x) => +x.toFixed(6)), [0, 0.01, 0.02, 0.03, 0.5, 1, 2]);
  assert.equal(l.apply(5, 600000), 5, 'the ramp arrives');
  assert.equal(l.apply(-5, 600000), 5, 'no time passed, no change');
});

test('no limit leaves every value unchanged (negative control)', () => {
  const rx = run({});
  assert.deepEqual(rx, [[0, 0], [8, -8], [8, -8]]);
});

test('the map limits clamp and slew in the receiver before any output', () => {
  // channel a: clamp [0, 4] and slew 100 units/s; channel b: clamp [-1, 1].
  const got = run({ map: [{ name: 'a', clamp: [0, 4], slew: 100 }, { name: 'b', clamp: [-1, 1] }] });
  assert.deepEqual(got.map((r) => r.map((x) => +x.toFixed(6))), [[0, 0], [1, -1], [4, -1]]);
});

test('the receiver\'s own limit replaces the map\'s for that channel', () => {
  const got = run({ map: [{ name: 'a', clamp: [0, 4], slew: 100 }, { name: 'b', clamp: [-1, 1] }], own: parseLimits('a:0..6,1:-8..8') });
  assert.deepEqual(got, [[0, 0], [6, -8], [6, -8]], 'no slew on a (the owner gave none), and b opened to -8..8');
  assert.deepEqual(run({ own: parseLimits('0:@1000') }).map((r) => r.map((x) => +x.toFixed(6))), [[0, 0], [8, -8], [8, -8]],
    'an owner limit applies to a stream whose map has none');
  assert.deepEqual(run({ own: parseLimits('0:@100') }).map((r) => r.map((x) => +x.toFixed(6))), [[0, 0], [1, -8], [8, -8]]);
});

test('a re-sent map keeps the slew state, so the step is still a ramp', () => {
  const got = run({ map: [{ name: 'a', slew: 100 }, { name: 'b' }], resend: true });
  assert.deepEqual(got.map((r) => r.map((x) => +x.toFixed(6))), [[0, 0], [1, -8], [8, -8]]);
});

test('a changed map limit starts from the last output, so the change lets no step through', () => {
  const got = run({ map: [{ name: 'a', slew: 100 }, { name: 'b' }], resend: [{ name: 'a', slew: 200 }, { name: 'b' }] });
  assert.deepEqual(got.map((r) => r.map((x) => +x.toFixed(6))), [[0, 0], [2, -8], [8, -8]]);
});

test('--limit parsing and map validation', () => {
  assert.deepEqual(parseLimits('0:0..5@2,cutoff:-1..1,2:@10=-2.5'), [
    { ch: '0', clamp: [0, 5], slew: 2, start: null }, { ch: 'cutoff', clamp: [-1, 1], slew: 0, start: null },
    { ch: '2', clamp: null, slew: 10, start: -2.5 }]);
  assert.throws(() => parseLimits('0:=1'), /write/);
  assert.throws(() => parseLimits('0:5..0'), /lo must not be above hi/);
  assert.throws(() => parseLimits('0:@0'), /above 0/);
  assert.throws(() => parseLimits('0:'), /write/);
  const m = (c) => validateMap({ name: 'x', kind: 'samples', rate: 1, format: 'f32', channels: [{ name: 'a', ...c }] });
  assert.equal(m({ clamp: [0, 1], slew: 3 }), null);
  assert.equal(m({ clamp: [1, 0] }), 'channel clamp');
  assert.equal(m({ slew: 0 }), 'channel slew');
  assert.equal(m({ interp: 'hold', rest: 0 }), null);
  assert.equal(m({ interp: 'cubic' }), null);
  assert.equal(m({ interp: 1 }), 'channel interp');
  assert.equal(m({ rest: '0' }), 'channel rest');
  assert.deepEqual(limitsFor({ channels: [{ name: 'a' }] }), [null]);
});

// One stream of 2 channels at 1 kHz: value 0 at t 0, a step to (8, -8) at 1 ms, held. Reads at 0, 10 ms and 100 ms.
function run({ map: chs = [{ name: 'a' }, { name: 'b' }], own = [], resend = false }) {
  const json = { name: 's', kind: 'samples', rate: 1000, format: 'f32', channels: chs };
  const rx = createReceiver({ delay: 0, limits: own });
  const f = (fr) => decode(encode(fr)).frame;
  rx.handle(f({ type: CLOCK, stream: 0, seq: 0, clock: 0, offset: 0, rtt: 1 }), 0);
  rx.handle(f({ type: MAP, stream: 1, seq: 0, clock: 0, map: 1, json }), 0);
  rx.handle(f({ type: SAMPLES, stream: 1, seq: 0, clock: 0, channels: 2, format: F32, map: 1, values: [[0, 0], [8, -8]] }), 0);
  const out = [rx.read('', 1, 0).values];
  // resend: the same map again (true), or a map whose channels changed (a list of channels).
  if (resend === true) rx.handle(f({ type: MAP, stream: 1, seq: 2, clock: 0, map: 1, json: structuredClone(json) }), 0);
  else if (resend) {
    rx.handle(f({ type: MAP, stream: 1, seq: 2, clock: 0, map: 2, json: { ...json, channels: resend } }), 0);
    rx.handle(f({ type: SAMPLES, stream: 1, seq: 2, clock: 2000, channels: 2, format: F32, map: 2, values: [[8, -8]] }), 0);
  }
  out.push(rx.read('', 1, 10000).values, rx.read('', 1, 100000).values);
  return out;
}

test('a start value: the first output is the start, and the first sample slews from it (PROTOCOL.md 6.1)', () => {
  // Step to (8, -8) at 1 ms; channel a slews 100 a second from 2, channel b has no start and steps.
  const got = run({ own: [{ ch: 'a', clamp: null, slew: 100, start: 2 }, { ch: '1', clamp: null, slew: 100 }] });
  assert.deepEqual(got.map((r) => r.map((x) => +x.toFixed(6))), [[2, 0], [3, -1], [8, -8]]);
});
