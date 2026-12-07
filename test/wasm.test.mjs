// The behavioural traces (vectors/traces.json, PROTOCOL.md 8.1) and the frame vectors through the wasm build of the C core
// (src/wasm.mjs, c/wasm/voltergeist.wasm). Skipped when the .wasm has not been built: sh c/wasm/build.sh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { loadWasm } from '../src/wasm.mjs';
import { decode, encode } from '../src/frame.mjs';
import { runTrace, compareStep, fromHex } from './trace-run.mjs';

const file = new URL('../c/wasm/voltergeist.wasm', import.meta.url);
const skip = existsSync(file) ? false : 'c/wasm/voltergeist.wasm is not built (sh c/wasm/build.sh, in a container)';
const traces = JSON.parse(readFileSync(new URL('../vectors/traces.json', import.meta.url), 'utf8'));
const vg = skip ? null : await loadWasm(file);
const make = (cfg) => vg.createReceiver(cfg);
const failures = (t, mk = make) => {
  const out = runTrace(t, mk);
  return t.steps.map((s, i) => (s.expect === undefined ? null : compareStep(s.expect, out[i]) && `step ${i}: ${compareStep(s.expect, out[i])}`)).filter(Boolean);
};

for (const t of traces) {
  test(`wasm trace ${t.name} (${t.status})`, { skip }, () => {
    if (t.status === 'pending') { assert.deepEqual(runTrace(t, make), runTrace(t)); return; } // agrees with the JS reference
    assert.deepEqual(failures(t), []);
  });
}

test('wasm sabotage: a receiver with a rule switched off fails the traces that pin it', { skip }, () => {
  const byName = (n) => traces.find((t) => t.name === n);
  const off = (over) => (cfg) => vg.createReceiver({ ...cfg, ...over });
  assert.ok(failures(byName('lost-note-off'), off({ closeOnLoss: false })).length > 0);
  assert.ok(failures(byName('invalid-numeric'), off({ mode: 'interpolate' })).length > 0);
  assert.ok(failures(byName('sender-restart-same-id'), off({ stale: Infinity })).length > 0);
  assert.ok(failures(byName('disconnect-fallback-value'), off({ fallbacks: [] })).length > 0);
});

test('wasm decode and encode agree with src/frame.mjs on the valid and reject vectors', { skip }, () => {
  const valid = JSON.parse(readFileSync(new URL('../vectors/valid.json', import.meta.url), 'utf8'));
  const reject = JSON.parse(readFileSync(new URL('../vectors/reject.json', import.meta.url), 'utf8'));
  let n = 0;
  for (const v of valid) {
    const bytes = fromHex(v.hex), js = decode(bytes), w = vg.decode(bytes);
    assert.equal(w.ok, js.ok, v.name);
    if (js.frame.type === 1 || js.frame.type === 2) {
      const { ext, ...want } = js.frame;
      if (!ext) { assert.deepEqual(w.frame, want, v.name); n++; }
      const again = js.frame.type === 1 && !ext && js.frame.format === 1 ? vg.encodeSamples(js.frame) : null;
      if (again) assert.deepEqual(again, encode(js.frame), `${v.name} re-encoded`);
    }
  }
  assert.ok(n > 5, `${n} samples and events vectors compared`);
  for (const v of reject) {
    const js = decode(fromHex(v.hex)), w = vg.decode(fromHex(v.hex));
    assert.equal(w.ok, false, v.name);
    assert.equal(w.error, js.error, v.name);
  }
});
