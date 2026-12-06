// Writes vectors/traces.json: behavioural conformance traces (SPEC.md 8.1). Each trace is a receiver configuration and
// a list of steps on one virtual receiver clock: a frame arriving (its bytes), a read of a samples stream, a due call on
// an events stream, or a probe of a stream's buffers. Every expected output below was worked out by hand from SPEC.md,
// not recorded from an implementation. node vectors/traces.mjs
//
// status: 'defined' (SPEC.md states the behaviour and it is the intended one), 'limitation' (SPEC.md states the
// behaviour, and states it as a limitation the owner may change; see plans/plan-v1-freeze.md), 'pending' (SPEC.md does
// not define the behaviour; the steps run and both implementations are compared, but nothing is expected).
import { writeFileSync } from 'node:fs';
import { encode, SAMPLES, EVENTS, MAP, CLOCK, GATE, TRIGGER, NOTE_ON, F32, I16 } from '../src/frame.mjs';

const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
const C0 = 1_000_000; // the sender clock where every trace starts, in microseconds
const CFG = { delay: 20000, mode: 'hold', eventLate: 10000, maxPending: 64, cap: 1024, eventCap: 256 };

// Frames. The bytes come from src/frame.mjs encode, which the golden vectors check byte for byte (SPEC.md 8).
let clockSeq = 0;
const clockFrame = (offset) => hex(encode({ type: CLOCK, stream: 0, seq: clockSeq++, clock: 0, offset, rtt: 100 }));
const samplesMap = (stream, map, json = {}) => hex(encode({ type: MAP, stream, seq: 0, clock: 0, map,
  json: { name: 's', kind: 'samples', rate: 1000, format: 'f32', channels: [{ name: 'cv' }], ...json } }));
const eventsMap = (stream, map, n = 3, seq = 0) => hex(encode({ type: MAP, stream, seq, clock: 0, map,
  json: { name: 'e', kind: 'events', channels: Array.from({ length: n }, (_, i) => ({ name: `c${i}` })) } }));
// One channel f32 samples: values is a list of numbers, one per sample.
const samples = (stream, map, seq, clock, values, { offsets, redundant = 0, format = F32 } = {}) => hex(encode({
  type: SAMPLES, stream, seq, clock, channels: 1, format, map, redundant, offsets, values: values.map((x) => [x]) }));
const ev = (offset, channel, kind, value, note = 0) => ({ offset, channel, kind, note, value });
const events = (stream, map, seq, clock, list, redundant = 0) => hex(encode({ type: EVENTS, stream, seq, clock, map, redundant, events: list }));

// Steps.
const frame = (at, h, expect) => ({ at, hex: h, expect });
const read = (at, id, values, state) => ({ at, read: id, expect: values === undefined ? undefined : { values, state } });
const due = (at, id, list) => ({ at, due: id, expect: list });
const fired = (t, channel, kind, value, note = 0) => ({ t, channel, kind, note, value });
const probe = (at, id, expect) => ({ at, probe: id, expect });
// A step of a pending trace carries no expectation.
const bare = (steps) => steps.map(({ expect, ...s }) => s);

const traces = [];
const trace = (name, status, spec, about, steps, config = {}) => traces.push({ name, status, spec, about,
  config: { ...CFG, ...config }, steps: status === 'pending' ? bare(steps) : steps });

const start = (...maps) => [frame(0, clockFrame(0), 'clock'), ...maps.map((m) => frame(0, m, 'map'))];

trace('reordered-samples', 'defined', '4.1, 6', 'three frames arrive A, C, B before their play time: played in sample order', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 2000, samples(7, 1, 0, C0, [0, 1]), 'data'),
  frame(C0 + 5500, samples(7, 1, 4, C0 + 4000, [4, 5]), 'data'),
  frame(C0 + 6000, samples(7, 1, 2, C0 + 2000, [2, 3]), 'data'),
  read(C0 + 20000, 7, [0], 'ok'),
  read(C0 + 21500, 7, [1.5], 'ok'),
  read(C0 + 23000, 7, [3], 'ok'),
  read(C0 + 24500, 7, [4.5], 'ok'),
  read(C0 + 25000, 7, [5], 'ok'),
  read(C0 + 26000, 7, [5], 'hold'),
]);

trace('duplicate-trigger', 'defined', '4.1 Redundancy, 4.2 Redundancy, 6.2', 'an EVENTS frame sent twice and repeated once more under R fires each event once', [
  ...start(eventsMap(9, 2)),
  frame(C0 + 1000, events(9, 2, 0, C0, [ev(0, 0, TRIGGER, 1)]), 'data'),
  frame(C0 + 6000, events(9, 2, 0, C0, [ev(0, 0, TRIGGER, 1)]), 'data'),
  frame(C0 + 7000, events(9, 2, 0, C0, [ev(0, 0, TRIGGER, 1), ev(5000, 0, TRIGGER, 0.5)], 1), 'data'),
  due(C0 + 21000, 9, [fired(C0, 0, TRIGGER, 1)]),
  due(C0 + 30000, 9, [fired(C0 + 5000, 0, TRIGGER, 0.5)]),
  due(C0 + 40000, 9, []),
]);

trace('redundant-samples-recover', 'defined', '4.1 Redundancy', 'the frame carrying seq 0 and 1 is lost; the next frame repeats seq 1 under R, so only seq 0 is missing', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 3000, samples(7, 1, 1, C0 + 1000, [1, 2], { redundant: 1 }), 'data'),
  frame(C0 + 4000, samples(7, 1, 2, C0 + 2000, [2, 3], { redundant: 1 }), 'data'),
  read(C0 + 21000, 7, [1], 'ok'),
  read(C0 + 22500, 7, [2.5], 'ok'),
  read(C0 + 23000, 7, [3], 'ok'),
]);

const wrapSteps = (first, second) => [
  ...start(samplesMap(7, 1)), first, second,
  read(C0 + 21000, 7, [1], 'ok'),
  read(C0 + 21500, 7, [1.5], 'ok'),
  read(C0 + 22000, 7, [2], 'ok'),
  read(C0 + 23000, 7, [3], 'ok'),
];
trace('sequence-wrap', 'defined', '2 (seq), 6.2', 'seq 0xfffffffe, 0xffffffff, then 0, 1: no gap across the wrap', wrapSteps(
  frame(C0 + 2000, samples(7, 1, 0xfffffffe, C0, [0, 1]), 'data'),
  frame(C0 + 4000, samples(7, 1, 0, C0 + 2000, [2, 3]), 'data')));
trace('sequence-wrap-reordered-first', 'defined', '2 (seq), 6.2', 'the first frame to arrive is the one after the wrap; the earlier one still sorts before it', wrapSteps(
  frame(C0 + 3000, samples(7, 1, 0, C0 + 2000, [2, 3]), 'data'),
  frame(C0 + 4000, samples(7, 1, 0xfffffffe, C0, [0, 1]), 'data')));

trace('equal-timestamps-events', 'defined', '6.2', 'three events at one clock, arriving out of seq order: they fire in seq order', [
  ...start(eventsMap(9, 2)),
  frame(C0 + 1000, events(9, 2, 2, C0, [ev(0, 2, GATE, 1)]), 'data'),
  frame(C0 + 2000, events(9, 2, 0, C0, [ev(0, 1, GATE, 1), ev(0, 0, TRIGGER, 1)]), 'data'),
  due(C0 + 21000, 9, [fired(C0, 1, GATE, 1), fired(C0, 0, TRIGGER, 1), fired(C0, 2, GATE, 1)]),
]);

trace('step-two-samples', 'defined', '4.2, 6.2', 'a step is the old value and the new value at one clock (I, offsets 0 and 0): no ramp before it', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 1000, samples(7, 1, 0, C0, [0, 0, 5], { offsets: [0, 4000, 4000] }), 'data'),
  frame(C0 + 9000, samples(7, 1, 3, C0 + 8000, [5], { offsets: [0] }), 'data'),
  read(C0 + 22000, 7, [0], 'ok'),
  read(C0 + 23999, 7, [0], 'ok'),
  read(C0 + 24000, 7, [5], 'ok'),
  read(C0 + 26000, 7, [5], 'ok'),
]);

trace('invalid-numeric', 'defined', '2 (clock), 4.1 Values, 6', 'a frame with a NaN value and one with a NaN clock are rejected whole and play as loss; i16 extremes scale by min and max', [
  ...start(samplesMap(7, 1), samplesMap(8, 3, { format: 'i16', channels: [{ name: 'v', min: 0, max: 10 }] })),
  frame(C0 + 2000, samples(7, 1, 0, C0, [0, 1]), 'data'),
  frame(C0 + 4000, (() => { const h = samples(7, 1, 2, C0 + 2000, [2, 3]); return h.slice(0, 48) + '0000c07f' + h.slice(56); })(), 'reject:value'),
  frame(C0 + 4000, samples(8, 3, 0, C0, [-32768, 0, 32767], { format: I16 }), 'data'),
  frame(C0 + 6000, samples(7, 1, 4, C0 + 4000, [4, 5]), 'data'),
  frame(C0 + 6500, (() => { const h = samples(7, 1, 6, C0 + 6000, [6, 7]); return h.slice(0, 16) + '000000000000f87f' + h.slice(32); })(), 'reject:clock'),
  read(C0 + 20000, 8, [0], 'ok'),
  read(C0 + 21000, 8, [5], 'ok'),
  read(C0 + 21000, 7, [1], 'gap'),
  read(C0 + 22000, 8, [10], 'ok'),
  read(C0 + 23000, 7, [1], 'gap'),
  read(C0 + 24000, 7, [4], 'ok'),
  read(C0 + 24500, 7, [4.5], 'ok'),
]);

trace('receiver-joins-late', 'defined', '4.1 (held), 6.3', 'data frames arrive before any MAP: held, then played from the MAP on', [
  frame(0, clockFrame(0), 'clock'),
  frame(C0 + 2000, samples(7, 1, 100, C0, [0, 1]), 'held'),
  frame(C0 + 4000, samples(7, 1, 102, C0 + 2000, [2, 3]), 'held'),
  probe(C0 + 4000, 7, { samples: 0, events: 0, held: 2, stale: 0 }),
  frame(C0 + 5000, samplesMap(7, 1), 'map'),
  probe(C0 + 5000, 7, { samples: 4, events: 0, held: 0, stale: 0 }),
  read(C0 + 21000, 7, [1], 'ok'),
  read(C0 + 22500, 7, [2.5], 'ok'),
]);

trace('held-bounded', 'defined', '4.1 (held), 6.6', 'seventy frames for a map that never comes: 64 held, the 6 oldest dropped and counted stale', [
  frame(0, clockFrame(0), 'clock'),
  ...Array.from({ length: 70 }, (_, i) => frame(C0 + 1000 * (i + 1), samples(7, 5, i, C0 + 1000 * i, [i]), 'held')),
  probe(C0 + 71000, 7, { samples: 0, events: 0, held: 64, stale: 6 }),
]);

trace('no-map-period', 'defined', '4.1 Timing, No map', 'map id 0: a regular frame waits for a second frame to give the sample period', [
  frame(0, clockFrame(0), 'clock'),
  frame(C0 + 2000, samples(5, 0, 0, C0, [0, 1]), 'held'),
  frame(C0 + 4000, samples(5, 0, 2, C0 + 2000, [2, 3]), 'data'),
  read(C0 + 21000, 5, [1], 'ok'),
  read(C0 + 22500, 5, [2.5], 'ok'),
]);

trace('no-map-period-reordered', 'defined', '4.1 Timing, No map', 'map id 0, the first two frames swapped: no period from a backwards pair, so playing starts with the third frame', [
  frame(0, clockFrame(0), 'clock'),
  frame(C0 + 4000, samples(5, 0, 2, C0 + 2000, [2, 3]), 'held'),
  frame(C0 + 4500, samples(5, 0, 0, C0, [0, 1]), 'held'),
  frame(C0 + 6000, samples(5, 0, 4, C0 + 4000, [4, 5]), 'data'),
  probe(C0 + 6000, 5, { samples: 6, events: 0, held: 0, stale: 0 }),
  read(C0 + 21000, 5, [1], 'ok'),
  read(C0 + 24500, 5, [4.5], 'ok'),
]);

trace('late-event-threshold', 'defined', '6', 'an event 5 ms past its play time fires at once; one 15 ms past is dropped', [
  ...start(eventsMap(9, 2)),
  frame(C0 + 25000, events(9, 2, 0, C0, [ev(0, 0, TRIGGER, 1)]), 'data'),
  due(C0 + 25500, 9, [fired(C0, 0, TRIGGER, 1)]),
  frame(C0 + 45000, events(9, 2, 1, C0 + 10000, [ev(0, 1, GATE, 0)]), 'data'),
  due(C0 + 46000, 9, []),
  frame(C0 + 51000, events(9, 2, 2, C0 + 50000, [ev(0, 0, TRIGGER, 0.25)]), 'data'),
  due(C0 + 70000, 9, [fired(C0 + 50000, 0, TRIGGER, 0.25)]),
]);

trace('future-timestamp-bounded', 'limitation', '6.6', 'a sample stamped far in the future, then normal ones, into a playout of 4: memory stays at 4, and the far sample is pushed out', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 1000, samples(7, 1, 0, C0, [0]), 'data'),
  frame(C0 + 2000, samples(7, 1, 1, 1e12, [9]), 'data'),
  ...[2, 3, 4, 5, 6].map((i) => frame(C0 + 1000 * (i + 1), samples(7, 1, i, C0 + 1000 * i, [i]), 'data')),
  probe(C0 + 7000, 7, { samples: 4, events: 0, held: 0, stale: 0 }),
  read(C0 + 23000, 7, [3], 'ok'),
  read(C0 + 26000, 7, [6], 'ok'),
], { cap: 4 });

trace('future-timestamp-stall', 'limitation', '6.6', 'the same with room to spare: the far sample stays next in line, so the output creeps toward it and later samples are not reached', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 1000, samples(7, 1, 0, C0, [0]), 'data'),
  frame(C0 + 2000, samples(7, 1, 1, 1e12, [9]), 'data'),
  ...[2, 3, 4, 5, 6].map((i) => frame(C0 + 1000 * (i + 1), samples(7, 1, i, C0 + 1000 * i, [i]), 'data')),
  read(C0 + 24000, 7, [0], 'ok'),
  read(C0 + 26000, 7, [0], 'ok'),
]);

trace('map-change-drops-buffered', 'limitation', '4.3 Lifecycle', 'a new map id arrives while samples of the old map wait to play: they are dropped and the output is empty until the new samples', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 2000, samples(7, 1, 0, C0, [0, 1]), 'data'),
  frame(C0 + 2500, samplesMap(7, 2, { name: 'b' }), 'map'),
  frame(C0 + 4000, samples(7, 2, 2, C0 + 2000, [2, 3]), 'data'),
  read(C0 + 21000, 7, null, 'empty'),
  read(C0 + 22000, 7, [2], 'ok'),
]);

trace('map-reorder-rollback', 'limitation', '4.3 Lifecycle', 'an old MAP delayed past a new one becomes current again: new frames are held until the new MAP is re-sent', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 2500, samplesMap(7, 2, { name: 'b' }), 'map'),
  frame(C0 + 4000, samples(7, 2, 2, C0 + 2000, [2, 3]), 'data'),
  frame(C0 + 4500, samplesMap(7, 1), 'map'),
  frame(C0 + 6000, samples(7, 2, 4, C0 + 4000, [4, 5]), 'held'),
  probe(C0 + 6000, 7, { samples: 0, events: 0, held: 1, stale: 0 }),
  read(C0 + 22000, 7, null, 'empty'),
  frame(C0 + 23000, samplesMap(7, 2, { name: 'b' }), 'map'),
  read(C0 + 24000, 7, [4], 'ok'),
  read(C0 + 25000, 7, [5], 'ok'),
]);

trace('sender-restart-same-id', 'limitation', '6.3', 'a sender restarts on the same stream id and seq 0: its first samples repeat seen seqs and are dropped, and the output ramps from the old value', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 2000, samples(7, 1, 0, C0, [0, 1]), 'data'),
  frame(C0 + 4000, samples(7, 1, 2, C0 + 2000, [2, 3]), 'data'),
  frame(C0 + 101000, samplesMap(7, 1), 'map'),
  frame(C0 + 102000, samples(7, 1, 0, C0 + 100000, [7, 7]), 'data'),
  frame(C0 + 104000, samples(7, 1, 2, C0 + 102000, [7, 7]), 'data'),
  frame(C0 + 106000, samples(7, 1, 4, C0 + 104000, [7, 7]), 'data'),
  probe(C0 + 106000, 7, { samples: 6, events: 0, held: 0, stale: 0 }),
  read(C0 + 121000, 7, [3 + 4 * (98000 / 101000)], 'ok'),
  read(C0 + 124000, 7, [7], 'ok'),
]);

trace('sender-disconnect', 'limitation', '6, 6.3', 'the sender stops: the last value is held, ten seconds later still', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 2000, samples(7, 1, 0, C0, [0, 1]), 'data'),
  read(C0 + 21000, 7, [1], 'ok'),
  read(C0 + 10021000, 7, [1], 'hold'),
]);

// Pending: SPEC.md does not define what should happen. The steps run in both implementations and are compared.
trace('lost-note-off', 'pending', '6.4', 'a note on arrives, both copies of its note off are lost; a MAP later shows the loss', [
  ...start(eventsMap(9, 2)),
  frame(C0 + 1000, events(9, 2, 0, C0, [ev(0, 0, NOTE_ON, 0.8, 60)]), 'data'),
  due(C0 + 21000, 9),
  frame(C0 + 200000, eventsMap(9, 2, 3, 2), 'map'),
  due(C0 + 300000, 9),
]);

trace('step-single-sample', 'pending', '4.2, 6', 'one irregular sample at the step time: linear interpolation ramps toward it from the previous sample', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 1000, samples(7, 1, 0, C0, [0], { offsets: [0] }), 'data'),
  frame(C0 + 5000, samples(7, 1, 1, C0 + 4000, [5], { offsets: [0] }), 'data'),
  read(C0 + 22000, 7),
  read(C0 + 24000, 7),
]);

trace('clock-step-backwards', 'pending', '6.5', 'CLOCK moves the offset by +3 ms mid stream: the read time goes back behind the playhead', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 10000, samples(7, 1, 0, C0, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), 'data'),
  read(C0 + 25000, 7),
  frame(C0 + 25100, clockFrame(3000), 'clock'),
  read(C0 + 26000, 7),
  read(C0 + 29000, 7),
]);

trace('clock-step-forward', 'pending', '6.5', 'CLOCK moves the offset by -5 ms mid stream: events due over 6 ms fire in one call', [
  ...start(eventsMap(9, 2)),
  frame(C0 + 10000, events(9, 2, 0, C0 + 1000, Array.from({ length: 9 }, (_, i) => ev(1000 * i, 0, TRIGGER, 1))), 'data'),
  due(C0 + 22000, 9),
  frame(C0 + 22100, clockFrame(-5000), 'clock'),
  due(C0 + 23000, 9),
]);

trace('unknown-critical-extension', 'pending', '2.1', 'a frame carrying extension type 1 (auth, layout undefined) and one carrying an unassigned type: both are played', [
  ...start(samplesMap(7, 1)),
  frame(C0 + 2000, hex(encode({ type: SAMPLES, stream: 7, seq: 0, clock: C0, channels: 1, format: F32, map: 1, values: [[0], [1]],
    ext: { type: 1, data: new Uint8Array(8).fill(0xaa) } })), 'data'),
  frame(C0 + 4000, hex(encode({ type: SAMPLES, stream: 7, seq: 2, clock: C0 + 2000, channels: 1, format: F32, map: 1, values: [[2], [3]],
    ext: { type: 0x8000, data: new Uint8Array(4) } })), 'data'),
  read(C0 + 22000, 7),
]);

writeFileSync(new URL('./traces.json', import.meta.url), JSON.stringify(traces, null, 1) + '\n');
const count = (s) => traces.filter((t) => t.status === s).length;
console.log(`vectors/traces.json: ${traces.length} traces, ${count('defined')} defined, ${count('limitation')} limitation, ${count('pending')} pending`);
