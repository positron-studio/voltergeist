// Playout with a fake clock: every time is a number we choose, nothing waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { samplePlayout, eventPlayout } from '../src/playout.mjs';

test('consecutive samples interpolate, the read sits between them', () => {
  const p = samplePlayout();
  p.push(0, 0, [0]); p.push(1, 1000, [1]);
  assert.deepEqual(p.read(250), { values: [0.25], state: 'ok' });
  assert.deepEqual(p.read(1000), { values: [1], state: 'ok' });
});

test('nothing before the first sample', () => {
  const p = samplePlayout();
  p.push(0, 1000, [3]);
  assert.equal(p.read(999).state, 'empty');
});

test('a gap holds the last value in hold mode', () => {
  const p = samplePlayout({ mode: 'hold' });
  p.push(0, 0, [0]); p.push(3, 3000, [3]);
  assert.deepEqual(p.read(1500), { values: [0], state: 'gap' });
});

test('a gap draws a line in interpolate mode', () => {
  const p = samplePlayout({ mode: 'interpolate' });
  p.push(0, 0, [0]); p.push(3, 3000, [3]);
  assert.deepEqual(p.read(1500), { values: [1.5], state: 'gap' });
});

test('an underrun holds the last value', () => {
  const p = samplePlayout({ mode: 'interpolate' });
  p.push(0, 0, [7]);
  assert.deepEqual(p.read(5000), { values: [7], state: 'hold' });
});

test('a sample behind the playhead is refused as late; a repeat is refused too', () => {
  const p = samplePlayout();
  p.push(0, 0, [0]); p.push(2, 2000, [2]);
  p.read(1500);
  assert.equal(p.push(1, 1000, [1]), false);
  assert.equal(p.push(2, 2000, [2]), false);
  assert.equal(p.push(3, 3000, [3]), true);
});

test('a sample that fills a gap before the playhead reaches it is used', () => {
  const p = samplePlayout({ mode: 'hold' });
  p.push(0, 0, [0]); p.push(2, 2000, [2]);
  p.read(500);
  assert.equal(p.push(1, 1000, [1]), true);
  assert.deepEqual(p.read(1500), { values: [1.5], state: 'ok' });
});

test('the buffer is pruned behind the playhead', () => {
  const p = samplePlayout();
  for (let i = 0; i < 100; i++) p.push(i, i * 1000, [i]);
  p.read(90500);
  assert.equal(p.size, 10);
});

test('events fire once, in clock order, when the playhead passes them', () => {
  const p = eventPlayout();
  p.push(1, 2000, 'b'); p.push(0, 1000, 'a'); p.push(2, 3000, 'c');
  assert.equal(p.push(0, 1000, 'a'), false);
  assert.deepEqual(p.due(500), []);
  assert.deepEqual(p.due(2000).map((e) => e.event), ['a', 'b']);
  assert.deepEqual(p.due(2500), []);
  assert.deepEqual(p.due(9000).map((e) => e.event), ['c']);
});

test('a late event still fires on the next read', () => {
  const p = eventPlayout();
  p.due(5000);
  p.push(0, 1000, 'off');
  assert.deepEqual(p.due(5001).map((e) => e.event), ['off']);
});

test('a full sample playout drops the oldest, or refuses a newcomer that would be the oldest (PROTOCOL.md 6.6)', () => {
  const p = samplePlayout({ cap: 3 });
  for (const s of [5, 6, 7]) assert.equal(p.push(s, s * 1000, [s]), true);
  assert.equal(p.push(8, 8000, [8]), true);
  assert.equal(p.size, 3);
  assert.equal(p.push(4, 4000, [4]), false);
  assert.equal(p.overflow, 2);
  assert.deepEqual(p.read(6000).values, [6]);
});

test('a full event playout refuses the newcomer and does not remember its seq (PROTOCOL.md 6.6)', () => {
  const p = eventPlayout({ cap: 2 });
  assert.equal(p.push(0, 10, { a: 0 }), true);
  assert.equal(p.push(1, 20, { a: 1 }), true);
  assert.equal(p.push(2, 30, { a: 2 }), false);
  assert.equal(p.overflow, 1);
  assert.equal(p.due(20).length, 2);
  assert.equal(p.push(2, 30, { a: 2 }), true);
});
