import { test } from 'node:test';
import assert from 'node:assert/strict';
import { streamStats } from '../src/stats.mjs';

test('loss is expected minus received, duplicates do not count', () => {
  const s = streamStats();
  for (const q of [0, 1, 2, 5, 6, 6, 7, 9]) s.add(q);
  assert.equal(s.expected, 10);
  assert.equal(s.received, 7);
  assert.equal(s.lost, 3);
});

test('the fraction lost is since the last report, in 256ths', () => {
  const s = streamStats();
  for (let q = 0; q < 100; q++) if (q % 4 !== 2) s.add(q);
  const r1 = s.report();
  assert.equal(r1.fraction, Math.floor((25 * 256) / 100));
  assert.equal(r1.lost, 25);
  for (let q = 100; q < 200; q++) s.add(q);
  const r2 = s.report();
  assert.equal(r2.fraction, 0);
  assert.equal(r2.lost, 25);
  assert.equal(r2.highest, 199);
});

test('sequence numbers extend across the u32 wrap', () => {
  const s = streamStats();
  for (let q = 2 ** 32 - 3; q < 2 ** 32; q++) s.add(q);
  for (let q = 0; q < 3; q++) s.add(q);
  assert.equal(s.lost, 0);
  assert.equal(s.expected, 6);
  assert.equal(s.report().highest, 2);
  assert.equal(s.add(2 ** 32 - 1), -1);
});

test('a late sample that fills a hole lowers the loss', () => {
  const s = streamStats();
  s.add(0); s.add(2);
  assert.equal(s.lost, 1);
  assert.ok(s.add(1) >= 0);
  assert.equal(s.lost, 0);
});

test('advance counts events that never came as lost', () => {
  const s = streamStats();
  s.add(0); s.add(1);
  s.advance(5);
  assert.equal(s.lost, 3);
});

test('jitter follows RFC 3550: a steady line reads 0, alternating 1 ms reads towards 1 ms', () => {
  const a = streamStats();
  for (let i = 0; i < 100; i++) a.transit(i * 10000 + 5000, i * 10000);
  assert.equal(a.jitter, 0);
  const b = streamStats();
  for (let i = 0; i < 500; i++) b.transit(i * 10000 + (i % 2) * 1000, i * 10000);
  assert.ok(Math.abs(b.jitter - 1000) < 1, `${b.jitter}`);
});
