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
function fakeDoc() {
  const el = (value) => {
    const on = [];
    return { value, disabled: true, textContent: '', innerHTML: '', classList: { toggle() {} },
      addEventListener(type, fn, { signal } = {}) { const h = { type, fn }; on.push(h); signal?.addEventListener('abort', () => on.splice(on.indexOf(h), 1)); },
      fire(type) { for (const h of on.slice()) if (h.type === type) h.fn(); }, get listeners() { return on.length; } };
  };
  const els = { wave: el('sine'), jitter: el('100'), buffer: el('120'), timeline: el(), result: el(), jv: el(), bv: el(), reset: el() };
  return { els, getElementById: (id) => els[id] ?? null };
}

test('Reset returns to the defaults, and a second mount does not double the listeners', () => {
  const doc = fakeDoc(), { els } = doc;
  mount(doc);
  mount(doc);
  assert.equal(els.reset.listeners, 1);
  assert.equal(els.jitter.listeners, 1);
  els.jitter.value = '0'; els.buffer.value = '30'; els.wave.value = 'square';
  els.jitter.fire('input');
  assert.equal(els.jv.textContent, '0 ms');
  els.reset.fire('click');
  assert.deepEqual([els.wave.value, els.jitter.value, els.buffer.value], ['sine', '100', '120']);
  assert.equal(els.result.textContent, draw(DEFAULTS).result);
  globalThis.__vgTiming?.abort();
});
