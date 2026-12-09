// The test signals and a test sender's channels (src/signals.mjs): notes on semitones, a gate that drops between
// notes, ranges per channel. Several are negative controls: a gate that never drops, a note that glides, a range ignored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SIGNALS, STEP, GATE_DUTY, PHRASE, NOTE_SPAN, parseRanges, testChannels } from '../src/signals.mjs';

const at = (step, frac) => (step + frac) * STEP;

test('notes: one phrase note per step, held through the step, on a semitone of a 0 to 2 V range', () => {
  const { value } = testChannels({ signals: 'notes', channels: 1, ranges: '0:2' });
  for (let k = 0; k < PHRASE.length * 2; k++) {
    const v = value(at(k, 0.01))[0], w = value(at(k, 0.95))[0];
    assert.equal(v, w, `step ${k} holds one value`);
    assert.ok(Math.abs(v * 12 - Math.round(v * 12)) < 1e-9, `step ${k}: ${v} V is a whole semitone at 1 V per octave`);
    assert.ok(Math.abs(v - PHRASE[k % PHRASE.length] / 12) < 1e-9, `step ${k} plays the phrase`);
  }
  // NEGATIVE CONTROL: a phrase that never moves would pass the checks above with one note.
  assert.ok(new Set(PHRASE).size >= 4, 'the phrase has at least four notes');
  assert.ok(PHRASE.every((s) => [0, 2, 4, 7, 9].includes(s % 12)), 'every note is in C major pentatonic');
  assert.ok(Math.max(...PHRASE) <= NOTE_SPAN && Math.min(...PHRASE) >= 0, 'the phrase fits NOTE_SPAN, so 0..1 holds');
});

test('gate: high for most of each step, low at its end, so every note retriggers', () => {
  const g = SIGNALS.gate;
  for (let k = 0; k < 16; k++) {
    assert.equal(g(at(k, 0)), 1, `step ${k} starts high`);
    assert.equal(g(at(k, GATE_DUTY - 0.05)), 1, `step ${k} is high before the duty ends`);
    assert.equal(g(at(k, GATE_DUTY + 0.05)), 0, `step ${k} is low after it`);
  }
  // NEGATIVE CONTROL: at the sender's 200 Hz the low part must hold several samples, or a receiver could miss it.
  const rate = 200, lows = Array.from({ length: rate * 2 }, (_, i) => g(i / rate)).filter((x) => x === 0).length;
  assert.ok(lows >= 2 / STEP * 5, `${lows} low samples in 2 s at ${rate} Hz, at least 5 a step`);
  assert.ok(GATE_DUTY > 0.5 && GATE_DUTY < 1, 'the duty is most of a step and not all of it');
});

test('notes and gate change in step: the pitch moves only where the gate rises', () => {
  const { value } = testChannels({ signals: 'notes,gate', channels: 2, ranges: '0:2,0:5' });
  const rate = 200;
  let prev = value(0);
  for (let i = 1; i < rate * 4; i++) {
    const v = value(i / rate);
    if (v[0] !== prev[0]) assert.ok(prev[1] === 0 && v[1] === 5, `sample ${i}: the note changes as the gate goes 0 to 5 V`);
    assert.ok(v[1] === 0 || v[1] === 5, 'the gate is 0 or 5 V and nothing between');
    prev = v;
  }
});

test('ranges: per channel, repeating, and refused when unreadable', () => {
  assert.deepEqual(parseRanges('0:2,0:5'), [[0, 2], [0, 5]]);
  assert.deepEqual(parseRanges([[-5, 5]]), [[-5, 5]]);
  assert.deepEqual(parseRanges(undefined), [[0, 1]]);
  assert.throws(() => parseRanges('0:x'), RangeError);
  assert.throws(() => parseRanges([[1]]), RangeError);
  const { chans, value } = testChannels({ signals: 'notes,gate,sine', channels: 3, ranges: [[0, 2], [0, 5]] });
  assert.deepEqual(chans.map((c) => [c.name, c.min, c.max, c.interp]), [['notes1', 0, 2, 'hold'], ['gate2', 0, 5, 'hold'], ['sine3', 0, 2, undefined]]);
  // NEGATIVE CONTROL: a sender that ignored the range would send the gate at 1 and the sine at its 0..1.
  const v = value(0.25 / 4);
  assert.equal(v[1], 5);
  assert.ok(v[2] > 1, `the sine is scaled into 0 to 2 V (${v[2]})`);
  // The default stays what every existing sender sends: 0 to 1, no interp.
  const old = testChannels({ signals: 'ramp,sine', channels: 2 });
  assert.deepEqual(old.chans, [{ name: 'ramp1', unit: 'V', min: 0, max: 1 }, { name: 'sine2', unit: 'V', min: 0, max: 1 }]);
  assert.equal(old.value(0.5)[0], 0.5);
});
