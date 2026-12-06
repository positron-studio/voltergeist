// The golden vectors both ways: decode(hex) gives the frame, encode(frame) gives the hex, and every reject is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encode, decode } from '../src/frame.mjs';

const load = (f) => JSON.parse(readFileSync(new URL(`../vectors/${f}`, import.meta.url), 'utf8'));
const fromHex = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
// Vectors write an extension's bytes as hex; the library holds them as a Uint8Array.
const toVector = (f) => (f.ext ? { ...f, ext: { type: f.ext.type, hex: toHex(f.ext.data) } } : f);
const fromVector = (f) => (f.ext ? { ...f, ext: { type: f.ext.type, data: fromHex(f.ext.hex) } } : f);

const valid = load('valid.json'), skip = load('skip.json'), reject = load('reject.json');

test('vector files are not empty', () => {
  assert.ok(valid.length >= 20 && reject.length >= 40 && skip.length >= 1);
});

for (const v of valid) {
  test(`decode ${v.name}`, () => {
    const r = decode(fromHex(v.hex));
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(toVector(r.frame), v.frame);
  });
  // decodeOnly vectors hold bytes no writer produces (a JSON key given twice), so they are only decoded.
  if (!v.decodeOnly) test(`encode ${v.name}`, () => {
    assert.equal(toHex(encode(fromVector(v.frame))), v.hex);
  });
}

for (const v of skip) {
  test(`skip ${v.name}`, () => {
    const r = decode(fromHex(v.hex));
    assert.equal(r.ok, true);
    assert.equal(r.frame.unknown, true);
    assert.equal(r.frame.type, v.type);
  });
}

for (const v of reject) {
  test(`reject ${v.name}`, () => {
    const r = decode(fromHex(v.hex));
    assert.equal(r.ok, false, `accepted: ${JSON.stringify(r.frame)}`);
    assert.equal(r.error, v.error);
  });
}

test('every byte cut off a valid vector is rejected, never thrown', () => {
  for (const v of valid) {
    const b = fromHex(v.hex);
    for (let n = 0; n < b.length; n++) {
      const r = decode(b.subarray(0, n));
      // HELLO's name runs to the end, so a HELLO cut inside its name is still a HELLO with a shorter name.
      if (v.frame.type === 16 && n >= 20) continue;
      assert.equal(r.ok, false, `${v.name} cut to ${n} bytes was accepted`);
    }
  }
});
