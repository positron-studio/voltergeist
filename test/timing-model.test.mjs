// The home page's timing model (site-src/timing-model.mjs): the numbers the page states about it, and Reset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draw, mount, DEFAULTS } from '../site-src/timing-model.mjs';

test('55 ms is the smallest playback delay that plays everything with no jitter, as the page says', () => {
  assert.equal(draw({ wave: 'sine', jitter: 0, delay: 55 }).late, 0);
  assert.equal(draw({ wave: 'sine', jitter: 0, delay: 54 }).late, 12);
});

test('the same settings always draw the same picture', () => {
  assert.equal(draw(DEFAULTS).svg, draw({ ...DEFAULTS }).svg);
  assert.ok(draw(DEFAULTS).late > 0, 'the defaults show at least one late packet');
});

// A stand-in document: just the elements mount() looks up, with addEventListener honouring an AbortSignal.

