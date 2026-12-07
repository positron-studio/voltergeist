// Behavioural conformance traces (vectors/traces.json, PROTOCOL.md 8.1) through the reference receiver. Defined and
// limitation traces must match their expected outputs step by step; pending traces must only run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createReceiver } from '../src/receiver.mjs';
import { runTrace, compareStep } from './trace-run.mjs';

const traces = JSON.parse(readFileSync(new URL('../vectors/traces.json', import.meta.url), 'utf8'));

test('trace file: every trace has a known status and profile, and every expected step an expectation', () => {
  for (const s of ['defined', 'limitation']) assert.ok(traces.some((t) => t.status === s), s);
  for (const t of traces) { assert.ok(['defined', 'limitation', 'pending'].includes(t.status), t.name); assert.ok(['core', 'events'].includes(t.profile), t.name); }
  for (const t of traces.filter((x) => x.status !== 'pending')) assert.ok(t.steps.every((s) => s.expect !== undefined), `${t.name} has a step without an expectation`);
});

const failures = (t, make) => {
  const out = runTrace(t, make);
  return t.steps.map((s, i) => (s.expect === undefined ? null : compareStep(s.expect, out[i]) && `step ${i} at ${s.at}: ${compareStep(s.expect, out[i])}`)).filter(Boolean);
};

for (const t of traces) {
  test(`trace ${t.name} (${t.status})`, () => {
    if (t.status === 'pending') { runTrace(t); return; }
    assert.deepEqual(failures(t), []);
  });
}

// The harness can fail: a receiver whose event playout fires equal clocks newest first, and one that interpolates over
// loss, each break the trace that pins that rule.
test('sabotage: broken receivers fail the traces that pin them', () => {
  const tieReversed = (cfg) => {
    const rx = createReceiver(cfg);
    return { ...rx, due: (k, id, now) => rx.due(k, id, now).sort((a, b) => a.t - b.t || b.seq - a.seq) };
  };
  const byName = (n) => traces.find((t) => t.name === n);
  assert.ok(failures(byName('equal-timestamps-events'), tieReversed).length > 0);
  assert.deepEqual(failures(byName('duplicate-trigger'), tieReversed), []);

  // A receiver that interpolates across loss where the trace asks for hold fails the loss trace.
  const interpolating = (cfg) => createReceiver({ ...cfg, mode: 'interpolate' });
  assert.ok(failures(byName('invalid-numeric'), interpolating).length > 0);

  // Each receiver behaviour of PROTOCOL.md 4.3 and 6.1 to 6.5 switched off or broken fails the traces that pin it.
  const off = (over) => (cfg) => createReceiver({ ...cfg, ...over });
  assert.ok(failures(byName('lost-note-off'), off({ closeOnLoss: false })).length > 0);
  assert.ok(failures(byName('gate-closed-on-silence'), off({ closeOnLoss: false })).length > 0);
  assert.ok(failures(byName('sender-restart-same-id'), off({ stale: Infinity })).length > 0);
  assert.ok(failures(byName('sender-restart-boot-clock'), off({ restartBack: Infinity })).length > 0);
  assert.ok(failures(byName('clock-step-backwards'), off({ offsetSlew: 0 })).length > 0);
  assert.ok(failures(byName('disconnect-fallback-value'), off({ fallbacks: [] })).length > 0);
  assert.ok(failures(byName('slew-from-start'), off({ limits: [{ ch: '0', clamp: null, slew: 1000 }] })).length > 0);
  // A receiver that takes every MAP as it arrives (the old rule) fails the rollback trace.
  const lastMapWins = (cfg) => {
    const rx = createReceiver(cfg);
    return { ...rx, handle: (f, at, key) => (f.type === 3 ? (rx.stream(key ?? '', f.stream) && (rx.stream(key ?? '', f.stream).mapClock = -Infinity), rx.handle(f, at, key)) : rx.handle(f, at, key)) };
  };
  assert.ok(failures(byName('map-rollback-ignored'), lastMapWins).length > 0);
  for (const n of ['lost-note-off', 'sender-restart-same-id', 'clock-step-backwards']) assert.deepEqual(failures(byName(n)), [], n);
});
