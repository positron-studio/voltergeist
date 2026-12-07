// MIDI out, 7 + 7 bits: exact bytes per the MIDI 1.0 specification, the rate cap, changes only, and the text form.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { midi14, cc14, pitchBend, nrpn, midiOut, parseMidiMap, defaultMidiMap, midiText, rawmidiSink } from '../src/midi.mjs';

const sink = () => { const log = []; return { log, send: (b) => log.push([...b]) }; };

test('a 14 bit CC pair: CC n carries the top 7 bits, CC n + 32 the low 7', () => {
  assert.deepEqual(cc14(0, 1, 0x1234 >> 0 & 16383), [0xb0, 1, 0x24, 0xb0, 33, 0x34]);
  assert.deepEqual(cc14(15, 31, 16383), [0xbf, 31, 127, 0xbf, 63, 127]);
  const s = sink(), out = midiOut({ outputs: [{ src: 0, type: 'cc', ch: 3, cc: 7 }], send: s.send });
  out.set([0.5], () => ({ min: 0, max: 1 })); out.tick(0);
  assert.deepEqual(s.log, [[0xb2, 7, 0x40, 0xb2, 39, 0x00]]);
});

test('pitch bend: one message, LSB first; centre 8192 is 00 40, the ends 00 00 and 7f 7f', () => {
  assert.deepEqual(pitchBend(0, 8192), [0xe0, 0x00, 0x40]);
  assert.deepEqual(pitchBend(1, 0), [0xe1, 0x00, 0x00]);
  assert.deepEqual(pitchBend(1, 16383), [0xe1, 0x7f, 0x7f]);
  assert.equal(midi14(0), 8192); assert.equal(midi14(-1), 0); assert.equal(midi14(1), 16383);
  assert.equal(midi14(7, -5, 5), 16383); assert.equal(midi14(-7, -5, 5), 0); assert.equal(midi14(NaN), 0);
});

test('NRPN: CC 99 and 98 select the number, CC 6 and 38 carry the value', () => {
  assert.deepEqual(nrpn(0, 300, 10000), [0xb0, 99, 2, 0xb0, 98, 44, 0xb0, 6, 78, 0xb0, 38, 16]);
});

test('gates and triggers become notes on the configured note, notes stay notes', () => {
  const s = sink(), out = midiOut({ send: s.send, events: { ch: 2, note: 36 } });
  out.event({ kind: 1, channel: 0, value: 1 });      // gate on
  out.event({ kind: 1, channel: 0, value: 0.5 });    // still on: nothing
  out.event({ kind: 1, channel: 0, value: 0 });      // gate off
  out.event({ kind: 2, channel: 1, value: 0.5 });    // trigger on note 37
  out.event({ kind: 3, note: 64, value: 0 });        // note on velocity 0 still sounds: velocity 1
  out.event({ kind: 4, note: 64, value: 1 });        // note off with release velocity
  out.event({ kind: 9, note: 64, value: 1 });        // unknown kind: nothing
  assert.deepEqual(s.log, [[0x91, 36, 127], [0x81, 36, 0], [0x91, 37, 64, 0x81, 37, 0], [0x91, 64, 1], [0x81, 64, 127]]);
});

test('the rate cap is per output and only changes are sent', () => {
  const s = sink(), out = midiOut({ outputs: [{ src: 0, type: 'pb', ch: 1 }, { src: 1, type: 'cc', ch: 1, cc: 2 }], send: s.send, rate: 500 });
  out.set([0, 0]); out.tick(0);
  out.set([0.5, 0]);
  assert.equal(out.tick(1000), null, '1 ms later the bend is capped (2 ms period) and the cc is unchanged');
  assert.ok(out.tick(2000), 'now the bend goes');
  out.set([0.5, 0]); out.tick(10000);               // nothing changed
  assert.deepEqual(s.log, [[0xe0, 0, 0x40, 0xb0, 2, 0x40, 0xb0, 34, 0], [0xe0, 0x7f, 0x5f]]);
});

test('--midi-map, the default map, and the midisend text form', () => {
  assert.deepEqual(parseMidiMap('0:cc1@1,1:pb@2,2:nrpn300@16,3:cc5[0..10]'), [
    { src: 0, type: 'cc', ch: 1, cc: 1 }, { src: 1, type: 'pb', ch: 2 }, { src: 2, type: 'nrpn', ch: 16, param: 300 },
    { src: 3, type: 'cc', ch: 1, cc: 5, min: 0, max: 10 }]);
  assert.throws(() => parseMidiMap('0:cc40'), /CC 0 to 31/);
  assert.throws(() => parseMidiMap('0:pb@17'), /1 to 16/);
  assert.deepEqual(defaultMidiMap(2), [{ src: 0, type: 'cc', ch: 1, cc: 1 }, { src: 1, type: 'cc', ch: 1, cc: 2 }]);
  assert.equal(midiText([0xb2, 7, 64, 0xb2, 39, 0, 0x91, 36, 127, 0x81, 36, 0]), 'cc 7 64 2\ncc 39 0 2\non 36 127 1\noff 36 0 1\n');
  assert.throws(() => midiText([0xe0, 0, 64]), /pitch bend has no midisend line/);
});

test('a device named Circuit is refused before it is opened; a missing device says so', () => {
  assert.throws(() => rawmidiSink('/dev/snd/by-name/Circuit'), /does not write to a device named Circuit/);
  assert.throws(() => rawmidiSink('/nonexistent/midiC9D9'), /no such device/);
});

test('a sink an events stream made first still gets the samples outputs', () => {
  const s = sink(), out = midiOut({ outputs: [], send: s.send });
  out.event({ kind: 1, value: 1, channel: 0 });
  assert.equal(out.useOutputs(defaultMidiMap(2)), true);
  assert.equal(out.useOutputs(defaultMidiMap(4)), false);
  out.set([0.5, -0.5], () => ({ min: -1, max: 1 })); out.tick(0);
  assert.ok(s.log.some((b) => b[0] === 0xb0), 'a CC went out');
});

test('release turns off every gate still held, once', () => {
  const s = sink(), out = midiOut({ outputs: [], send: s.send, events: { ch: 1, note: 60 } });
  out.event({ kind: 1, value: 1, channel: 0 });
  out.event({ kind: 1, value: 1, channel: 2 });
  const off = out.release();
  assert.deepEqual([...off], [0x80, 60, 0, 0x80, 62, 0]);
  assert.equal(out.release(), null);
});
