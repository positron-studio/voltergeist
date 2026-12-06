import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleBatcher, eventSender } from '../src/batcher.mjs';
import { decode, SAMPLES, EVENTS, GATE } from '../src/frame.mjs';
import { samplesMap } from '../src/map.mjs';

const map = samplesMap({ name: 's', rate: 1000, channels: ['a'] });

function collect(opts) {
  const frames = [];
  const b = sampleBatcher({ stream: 5, mapId: 1, map, send: (bytes) => frames.push(decode(bytes).frame), ...opts });
  return { b, frames };
}

test('k samples make one frame, seq is the first sample, the clock is the first sample\'s', () => {
  const { b, frames } = collect({ k: 4 });
  for (let i = 0; i < 12; i++) b.push([i], 1000 + i * 1000);
  assert.equal(frames.length, 3);
  assert.deepEqual(frames.map((f) => [f.seq, f.clock, f.values.length]), [[0, 1000, 4], [4, 5000, 4], [8, 9000, 4]]);
  assert.equal(frames[0].type, SAMPLES);
  assert.equal(frames[0].offsets, undefined);
});

test('redundancy repeats the end of the previous frame and never outweighs the new samples', () => {
  const { b, frames } = collect({ k: 4, redundant: 4 });
  for (let i = 0; i < 12; i++) b.push([i], i * 1000);
  assert.equal(frames[0].redundant, 0);
  assert.deepEqual(frames[1].values.flat(), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(frames[1].seq, 0);
  assert.equal(frames[1].redundant, 4);
  for (const f of frames) assert.ok(2 * f.redundant <= f.values.length);
  // A short final frame carries no more repeats than it has new samples.
  b.push([12], 12000); b.flush();
  const last = frames.at(-1);
  assert.deepEqual([last.redundant, last.values.flat()], [1, [11, 12]]);
});

test('irregular sends each sample\'s offset from the first', () => {
  const { b, frames } = collect({ k: 3, irregular: true });
  b.push([0], 100); b.push([1], 1100.4); b.push([2], 4000);
  assert.deepEqual(frames[0].offsets, [0, 1000, 3900]);
});

test('setMap flushes what is held under the old map first', () => {
  const { b, frames } = collect({ k: 10 });
  b.push([1], 0); b.push([2], 1000);
  b.setMap(2, samplesMap({ name: 's', rate: 1000, channels: ['a', 'b'] }));
  b.push([3, 4], 2000); b.flush();
  assert.deepEqual(frames.map((f) => [f.map, f.channels, f.seq]), [[1, 1, 0], [2, 2, 2]]);
});

test('events leave at once, numbered one by one, with exact offsets', () => {
  const frames = [];
  const e = eventSender({ stream: 6, mapId: 3, redundant: 1, send: (bytes) => frames.push(decode(bytes).frame) });
  e.send([{ clock: 500, channel: 0, kind: GATE, value: 1 }]);
  e.send([{ clock: 250500, channel: 0, kind: GATE, value: 0 }, { clock: 250750, channel: 0, kind: GATE, value: 1 }]);
  assert.equal(frames[0].type, EVENTS);
  assert.deepEqual(frames.map((f) => [f.seq, f.redundant, f.events.map((x) => x.offset)]), [[0, 0, [0]], [0, 1, [0, 250000, 250250]]]);
});
