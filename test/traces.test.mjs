// Behavioural conformance traces (vectors/traces.json, SPEC.md 8.1) through the reference receiver. Defined and
// limitation traces must match their expected outputs step by step; pending traces must only run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createReceiver } from '../src/receiver.mjs';
import { runTrace, compareStep } from './trace-run.mjs';

const traces = JSON.parse(readFileSync(new URL('../vectors/traces.json', import.meta.url), 'utf8'));

test('trace file covers the three statuses', () => {
  for (const s of ['defined', 'limitation', 'pending']) assert.ok(traces.some((t) => t.status === s), s);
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
});
