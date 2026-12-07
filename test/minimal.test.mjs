// docs/minimal-receive.mjs, the receiver written from PROTOCOL.md with no library, against the golden vectors of its
// profile: every SAMPLES and MAP frame decodes as the vector says, every head or SAMPLES fault is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseFrame } from '../docs/minimal-receive.mjs';

const load = (f) => JSON.parse(readFileSync(new URL(`../vectors/${f}`, import.meta.url), 'utf8'));
const fromHex = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

test('minimal receiver: SAMPLES and MAP vectors decode as the vector says', () => {
  const vs = load('valid.json').filter((v) => v.frame.type === 1 || v.frame.type === 3);
  assert.ok(vs.length >= 15);
  for (const v of vs) {
    const f = parseFrame(fromHex(v.hex)), w = v.frame;
    assert.equal(f.error, undefined, `${v.name}: ${f.error}`);
    for (const k of ['type', 'stream', 'seq', 'clock', 'map']) assert.equal(f[k], w[k], `${v.name} ${k}`);
    if (w.type === 3) { assert.deepEqual(f.json, w.json, v.name); continue; }
    assert.deepEqual(f.offsets ?? undefined, w.offsets, `${v.name} offsets`);
    assert.equal(f.redundant, w.redundant, v.name);
    assert.deepEqual(f.values.map((r) => r.map((x) => Math.fround(x))), w.values.map((r) => r.map((x) => Math.fround(x))), v.name);
  }
});

test('minimal receiver: head and SAMPLES rejects are refused, unknown types skipped', () => {
  const head = ['short-head', 'empty', 'version-2', 'version-2-samples', 'version-0', 'reserved-flag', 'clock-nan',
    'clock-infinity', 'extension-overrun', 'extension-cut', 'frame-too-long', 'unknown-type-reserved-flag',
    'unknown-type-clock-nan', 'unknown-type-extension-overrun'];
  const vs = load('reject.json').filter((v) => v.name.startsWith('samples-') || head.includes(v.name) ||
    ['map-length', 'map-id-0', 'map-bad-json', 'map-not-object', 'map-bad-utf8', 'map-bom', 'map-irregular-flag', 'map-redundant-flag'].includes(v.name));
  assert.ok(vs.length >= 35, `${vs.length}`);
  for (const v of vs) assert.ok(parseFrame(fromHex(v.hex)).error, `${v.name} was accepted`);
  for (const v of load('skip.json')) assert.equal(parseFrame(fromHex(v.hex)).skip, true, v.name);
});
