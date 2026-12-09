// The receiver end to end on a fake clock: maps, stale maps, loss, redundancy, late samples, CLOCK offsets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReceiver } from '../src/receiver.mjs';
import { sampleBatcher, eventSender } from '../src/batcher.mjs';
import { decode, encode, MAP, CLOCK, GATE } from '../src/frame.mjs';
import { samplesMap, eventsMap } from '../src/map.mjs';

const map = samplesMap({ name: 'desk', rate: 1000, channels: ['a', 'b'] });
const mapFrame = (stream, id, json, seq = 0) => decode(encode({ type: MAP, stream, seq, clock: 0, map: id, json })).frame;
const clockFrame = (offset) => decode(encode({ type: CLOCK, stream: 0, seq: 0, clock: 0, offset, rtt: 100 })).frame;

// A sender at 1 kHz whose frames reach the receiver `transit` us later on the receiver's clock (offset 0).
function run({ k = 10, redundant = 0, drop = () => false, transit = 3000, n = 1000, delay = 20000 } = {}) {
  const rx = createReceiver({ delay, record: true });
  rx.handle(clockFrame(0), 0);
  rx.handle(mapFrame(1, 1, map), 0);
  let i = 0;
  const b = sampleBatcher({ stream: 1, mapId: 1, map, k, redundant, send: (bytes, f) => {
    if (!drop(i++)) rx.handle(decode(bytes).frame, f.clock + (f.values.length - 1) * 1000 + transit);
  } });
  for (let s = 0; s < n; s++) b.push([s, -s], s * 1000);
  return rx.stream('', 1);
}

test('every sample arrives, none late, the delay is the batch wait plus transit', () => {
  const st = run();
  assert.equal(st.stats.received, 1000);
  assert.equal(st.stats.lost, 0);
  assert.equal(st.stats.late, 0);
  const d = st.delays.slice().sort((a, b) => a - b);
  assert.equal(d[0], 3000);
  assert.equal(d.at(-1), 12000);
});

test('setDelay moves the playout delay for the samples after it, and the streams stay', () => {
  // Transit 3 to 12 ms: with 5 ms most samples are late; moved to 20 ms after the map, none are.
  const rx = createReceiver({ delay: 5000 });
  rx.handle(clockFrame(0), 0);
  rx.handle(mapFrame(1, 1, map), 0);
  rx.setDelay(20000);
  assert.equal(rx.delay, 20000);
  const b = sampleBatcher({ stream: 1, mapId: 1, map, k: 10, send: (bytes, f) => rx.handle(decode(bytes).frame, f.clock + (f.values.length - 1) * 1000 + 3000) });
  for (let s = 0; s < 200; s++) b.push([s, -s], s * 1000);
  assert.equal(rx.stream('', 1).stats.late, 0);
  assert.equal(rx.stream('', 1).stats.received, 200);
  rx.setDelay(5000);
  for (let s = 200; s < 400; s++) b.push([s, -s], s * 1000);
  assert.ok(rx.stream('', 1).stats.late > 100);
  assert.throws(() => rx.setDelay(-1));
});

test('a dropped frame without redundancy loses its k samples', () => {
  const st = run({ drop: (i) => i % 10 === 5 });
  assert.equal(st.stats.lost, 100);
  assert.equal(st.stats.recovered, 0);
});

test('redundancy recovers every sample of a lost frame when the next one arrives', () => {
  // The first sample of a lost frame comes back with the next frame, 22 ms after its clock, so the delay is 25 ms.
  const st = run({ redundant: 10, drop: (i) => i % 10 === 5, delay: 25000 });
  assert.equal(st.stats.lost, 0);
  assert.equal(st.stats.recovered, 100);
  assert.equal(st.stats.late, 0);
});

test('two frames lost in a row are beyond redundancy of one frame', () => {
  const st = run({ redundant: 10, drop: (i) => i === 40 || i === 41 });
  assert.equal(st.stats.lost, 10);
  assert.equal(st.stats.recovered, 10);
});

test('recovered samples that arrive after the playout delay count as late', () => {
  // Sample 400 arrives with frame 41 at 419 + 3 ms: 22 ms after its clock, down to 13 ms for sample 409.
  const st = run({ redundant: 10, drop: (i) => i === 40, delay: 15000 });
  assert.equal(st.stats.late, 7);
});

test('frames wait for their map, and a stale map id holds them until the right map arrives', () => {
  const rx = createReceiver();
  const frames = [];
  const b = sampleBatcher({ stream: 1, mapId: 2, map, k: 5, send: (bytes) => frames.push(decode(bytes).frame) });
  for (let s = 0; s < 10; s++) b.push([s, s], s * 1000);
  rx.handle(mapFrame(1, 1, map), 0);
  assert.equal(rx.handle(frames[0], 1), 'held');
  assert.equal(rx.handle(frames[1], 2), 'held');
  assert.equal(rx.stream('', 1).stats.received, 0);
  assert.equal(rx.handle(mapFrame(1, 2, map, 10), 3), 'map');
  assert.equal(rx.stream('', 1).stats.received, 10);
});

test('a map whose channel count differs from the frame does not apply it', () => {
  const rx = createReceiver();
  const one = samplesMap({ name: 'x', rate: 1000, channels: ['a'] });
  rx.handle(mapFrame(1, 1, one), 0);
  const b = sampleBatcher({ stream: 1, mapId: 1, map, k: 1, send: (bytes) => assert.equal(rx.handle(decode(bytes).frame, 0), 'held') });
  b.push([1, 2], 0);
});

test('read plays out on the receiver clock: sender clock plus offset plus delay', () => {
  const rx = createReceiver({ delay: 20000 });
  rx.handle(clockFrame(1e6), 0); // receiver clock = sender clock + 1 s
  rx.handle(mapFrame(1, 1, map), 0);
  const b = sampleBatcher({ stream: 1, mapId: 1, map, k: 10, send: (bytes) => rx.handle(decode(bytes).frame, 0) });
  for (let s = 0; s < 20; s++) b.push([s, 2 * s], s * 1000);
  assert.deepEqual(rx.read('', 1, 1e6 + 20000 + 5500).values, [5.5, 11]);
  assert.deepEqual(rx.read('', 1, 1e6 + 20000 + 19000).names, ['a', 'b']);
});

test('two sources with the same stream id stay apart', () => {
  const rx = createReceiver();
  rx.handle(mapFrame(1, 1, map), 0, 'A');
  rx.handle(mapFrame(1, 1, samplesMap({ name: 'other', rate: 10, channels: ['z'] })), 0, 'B');
  assert.equal(rx.stream('A', 1).map.name, 'desk');
  assert.equal(rx.stream('B', 1).map.name, 'other');
});

test('events play out on time with names from their map, and a MAP reveals lost trailing events', () => {
  const rx = createReceiver({ delay: 10000 });
  rx.handle(clockFrame(0), 0);
  rx.handle(mapFrame(2, 1, eventsMap({ name: 'g', channels: ['gate'] })), 0);
  const e = eventSender({ stream: 2, mapId: 1, send: (bytes, f) => rx.handle(decode(bytes).frame, f.clock + 1000) });
  e.send([{ clock: 1000, channel: 0, kind: GATE, value: 1 }]);
  e.send([{ clock: 250000, channel: 0, kind: GATE, value: 0 }]);
  assert.deepEqual(rx.due('', 2, 10999), []);
  assert.deepEqual(rx.due('', 2, 11000).map((x) => [x.event.name, x.event.value]), [['gate', 1]]);
  assert.deepEqual(rx.due('', 2, 260000).map((x) => x.event.value), [0]);
  rx.handle(mapFrame(2, 1, eventsMap({ name: 'g', channels: ['gate'] }), 4), 300000);
  assert.equal(rx.stream('', 2).stats.lost, 2);
});

const raw = (f) => decode(encode({ type: 1, stream: 4, clock: 0, redundant: 0, map: 0, ...f })).frame;

test('map id 0: no map needed, k 1 plays at once, f32 as it is, channels named by index', () => {
  const rx = createReceiver({ delay: 0 });
  rx.handle(clockFrame(0), 0);
  assert.equal(rx.handle(raw({ seq: 0, clock: 1000, channels: 2, format: 1, values: [[2.5, -7]] }), 1000), 'data');
  const r = rx.read('', 4, 1000);
  assert.deepEqual(r.values, [2.5, -7]);
  assert.deepEqual(r.names, ['0', '1']);
  assert.equal(rx.stream('', 4).map.name, '4');
});

test('map id 0: integer formats scale to -1..1, there being no min and max', () => {
  const rx = createReceiver({ delay: 0 });
  rx.handle(clockFrame(0), 0);
  rx.handle(raw({ seq: 0, channels: 3, format: 2, values: [[32767, -32768, -16384]] }), 0);
  const [a, b, c] = rx.read('', 4, 0).values;
  assert.equal(a, 1); assert.equal(b, -1); assert.ok(Math.abs(c + 0.5) < 1e-4);
  rx.handle(raw({ seq: 1, clock: 1000, channels: 1, format: 3, values: [[8388607]] }), 1000);
  assert.deepEqual(rx.read('', 4, 1000).values, [1]);
});

test('map id 0: a regular frame of k > 1 waits for a second frame, whose clock and seq give the period', () => {
  const rx = createReceiver({ delay: 0 });
  rx.handle(clockFrame(0), 0);
  const v = (s) => Array.from({ length: 4 }, (_, i) => [s + i]);
  assert.equal(rx.handle(raw({ seq: 0, clock: 0, channels: 1, format: 1, values: v(0) }), 3000), 'held');
  assert.equal(rx.handle(raw({ seq: 4, clock: 2000, channels: 1, format: 1, values: v(4) }), 5000), 'data');
  assert.equal(rx.stream('', 4).period, 500);
  assert.equal(rx.stream('', 4).stats.received, 8);
  assert.deepEqual(rx.read('', 4, 1250).values, [2.5]);
});

test('map id 0 events fire with the channel index as their name', () => {
  const rx = createReceiver({ delay: 0 });
  rx.handle(clockFrame(0), 0);
  const f = decode(encode({ type: 2, stream: 6, seq: 0, clock: 100, map: 0, redundant: 0, events: [{ offset: 0, channel: 3, kind: GATE, value: 1 }] })).frame;
  assert.equal(rx.handle(f, 100), 'data');
  assert.deepEqual(rx.due('', 6, 100).map((x) => [x.event.name, x.event.value]), [['3', 1]]);
});

test('a frame carrying the reserved auth extension (type 1) plays like any other', () => {
  const rx = createReceiver({ delay: 0 });
  rx.handle(clockFrame(0), 0);
  rx.handle(mapFrame(1, 1, map), 0);
  const f = decode(encode({ type: 1, stream: 1, seq: 0, clock: 0, channels: 2, format: 1, map: 1, redundant: 0, values: [[1, 2]],
    ext: { type: 1, data: new Uint8Array(12).fill(0xa5) } })).frame;
  assert.equal(f.ext.type, 1);
  assert.equal(rx.handle(f, 0), 'data');
  assert.deepEqual(rx.read('', 1, 0).values, [1, 2]);
});

// One event per frame at clock 0, arriving late by `late` us past its play time (delay 10 ms, offset 0).
function lateEvent(late, opts = {}) {
  const rx = createReceiver({ delay: 10000, ...opts });
  rx.handle(clockFrame(0), 0);
  rx.handle(mapFrame(2, 1, eventsMap({ name: 'g', channels: ['gate'] })), 0);
  const e = eventSender({ stream: 2, mapId: 1, send: (bytes) => rx.handle(decode(bytes).frame, 10000 + late) });
  e.send([{ clock: 0, channel: 0, kind: GATE, value: 0 }]);
  return { fired: rx.due('', 2, 10000 + late + 1).length, st: rx.stream('', 2).stats, report: rx.report('', 2) };
}

test('an event at most 10 ms late fires and is counted fired late, not late', () => {
  for (const late of [1, 9999, 10000]) {
    const { fired, st, report } = lateEvent(late);
    assert.equal(fired, 1, `${late} us late`);
    assert.equal(st.lateFired, 1); assert.equal(st.late, 0);
    assert.equal(report.lateFired, 1);
  }
});

test('an event more than 10 ms late is dropped and counted late', () => {
  for (const late of [10001, 50000]) {
    const { fired, st, report } = lateEvent(late);
    assert.equal(fired, 0, `${late} us late`);
    assert.equal(st.late, 1); assert.equal(st.lateFired, 0);
    assert.equal(report.late, 1);
  }
});

test('an event on time counts neither, and the threshold is a receiver option', () => {
  const on = lateEvent(0);
  assert.equal(on.fired, 1); assert.equal(on.st.late + on.st.lateFired, 0);
  assert.equal(lateEvent(3000, { eventLate: 2000 }).fired, 0);
  assert.equal(lateEvent(30000, { eventLate: 50000 }).fired, 1);
});

test('a CLOCK offset years away from what arrives is ignored, and the stream plays by its transit', () => {
  // Another receiver in the room answered the PING on a clock that starts at boot, not at the epoch.
  const rx = createReceiver({ delay: 20000 });
  rx.handle(clockFrame(0), 0);
  rx.handle(mapFrame(1, 1, map), 0);
  const b = sampleBatcher({ stream: 1, mapId: 1, map, k: 10, send: (bytes, f) => rx.handle(decode(bytes).frame, f.clock + (f.values.length - 1) * 1000 + 3000) });
  for (let s = 0; s < 100; s++) b.push([s, -s], s * 1000);
  assert.equal(rx.handle(clockFrame(-1.8e15), 100000), 'ignored');
  for (let s = 100; s < 200; s++) b.push([s, -s], s * 1000);
  assert.equal(rx.stream('', 1).stats.received, 200);
  assert.equal(rx.stream('', 1).stats.late, 0);
});
