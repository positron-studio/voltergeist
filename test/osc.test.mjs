import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oscMessage, oscOut, oscName } from '../src/osc.mjs';

const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');

test('a float message is big endian with padded strings (OSC 1.0)', () => {
  // "/a/b" is 4 bytes, so its NUL takes 4 more; ",f" pads to 4; 0.5 is 3f000000 big endian.
  assert.equal(hex(oscMessage('/a/b', 'f', [0.5])), '2f612f6200000000' + '2c660000' + '3f000000');
});

test('the spec\'s own example: /oscillator/4/frequency ,f 440.0', () => {
  assert.equal(hex(oscMessage('/oscillator/4/frequency', 'f', [440])),
    '2f6f7363696c6c61746f722f342f6672657175656e637900' + '2c660000' + '43dc0000');
});

test('int, string, double and blob', () => {
  assert.equal(hex(oscMessage('/x', 'isdb', [-2, 'hi', 1, Uint8Array.of(9)])),
    '2f780000' + '2c697364620000' + '00' + 'fffffffe' + '68690000' + '3ff0000000000000' + '00000001' + '09000000');
});

test('values go out at the reduced rate, latest only, and only when they changed', () => {
  const sent = [];
  const o = oscOut({ send: (b) => sent.push(b), rate: 200 });
  o.value('/s/a', 1); o.tick(0);
  o.value('/s/a', 2); o.value('/s/a', 3); o.tick(1000); // 1 ms later: too soon at 200 Hz
  assert.equal(sent.length, 1);
  o.tick(5000);
  assert.equal(sent.length, 2);
  assert.equal(hex(sent[1]).slice(-8), '40400000'); // 3.0
  o.tick(20000);
  assert.equal(sent.length, 2);
});

test('names lose the characters OSC reserves', () => {
  assert.equal(oscName('cv 1/pitch*'), 'cv_1_pitch_');
});

test('steady mode sends every address every period, changed or not', () => {
  const sent = [];
  const o = oscOut({ send: (b) => sent.push(b), steady: 100 });
  o.value('/s/a', 1); o.value('/s/b', 2); o.tick(0);
  assert.equal(sent.length, 2);
  o.tick(5000); // half a period
  assert.equal(sent.length, 2);
  o.tick(10000); o.tick(20000); o.tick(30000);
  assert.equal(sent.length, 8);
  assert.equal(hex(sent.at(-1)).slice(-8), '40000000'); // 2.0, unchanged since the start
});

test('steady mode keeps its rate when the ticks land late', () => {
  const sent = [];
  const o = oscOut({ send: (b) => sent.push(b), steady: 100 });
  o.value('/s/a', 1);
  for (let t = 0; t < 1e6; t += 1100) o.tick(t); // a 1 ms timer that fires every 1.1 ms, for 1 s
  assert.equal(sent.length, 100);
});
