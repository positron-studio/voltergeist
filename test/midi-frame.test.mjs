// MIDI frames (PROTOCOL.md 4.4): the message rules, raw input split into whole messages, the receiver's SysEx policy and
// the pass through at playout time; and the browser encoders give the bytes the pages used to make.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, MIDI, CLOCK } from '../src/frame.mjs';
import { createReceiver } from '../src/receiver.mjs';
import { checkMessage, midiSplitter, cc14Unit, cc7, pitchBendUnit, noteOnUnit, noteOffUnit, midiParser, sendable, SYSEX_MAX } from '../src/midi-encode.mjs';
import { midiOut } from '../src/midi.mjs';
import * as fromMidi from '../src/midi.mjs';

const clockFrame = decode(encode({ type: CLOCK, stream: 0, seq: 0, clock: 0, offset: 0, rtt: 1 })).frame;
const midiFrame = (seq, messages, clock = 0) => decode(encode({ type: MIDI, stream: 11, seq, clock, messages })).frame;

test('every message carries its status byte and the length its status says', () => {
  assert.equal(checkMessage([0x90, 60, 100]), null);
  assert.equal(checkMessage([0xc0, 1]), null);
  assert.equal(checkMessage([0xf8]), null);
  assert.equal(checkMessage([60, 100]), 'status', 'running status');
  assert.equal(checkMessage([0xf5]), 'status');
  assert.equal(checkMessage([0x90, 60]), 'midi');
  assert.equal(checkMessage([0xc0, 1, 2]), 'midi');
  assert.equal(checkMessage([0xf0, 1, 2]), 'sysex', 'no F7');
  assert.equal(checkMessage([0xf0, ...new Array(SYSEX_MAX - 2).fill(0), 0xf7]), null);
  assert.equal(checkMessage([0xf0, ...new Array(SYSEX_MAX - 1).fill(0), 0xf7]), 'sysex', '1025 bytes');
});

test('the encoder refuses a message a reader would reject', () => {
  assert.throws(() => encode({ type: MIDI, stream: 1, seq: 0, clock: 0, messages: [{ offset: 0, bytes: [60, 100] }] }), /status/);
  assert.throws(() => encode({ type: MIDI, stream: 1, seq: 0, clock: 0, messages: [] }), /bad midi frame/);
});

test('raw MIDI input becomes whole messages: running status expanded, real time pulled out, long SysEx dropped', () => {
  const got = [], sp = midiSplitter((m) => got.push(m));
  sp.feed([0x90, 60]); sp.feed([100, 62, 0x7f]);            // running status across chunks
  sp.feed([0xb0, 7, 0xf8, 64]);                               // clock inside a control change
  sp.feed([0xf0, 1, 2, 0xf7, 0xc1, 5]);
  sp.feed([0xf0, ...new Array(SYSEX_MAX).fill(3), 0xf7]);     // too long: dropped
  sp.feed([0xf0, 1, 0x80, 60, 0]);                            // cut by a status byte: dropped, the note off kept
  assert.deepEqual(got, [[0x90, 60, 100], [0x90, 62, 0x7f], [0xf8], [0xb0, 7, 64], [0xf0, 1, 2, 0xf7], [0xc1, 5], [0x80, 60, 0]]);
  assert.equal(sp.dropped, 2);
  for (const m of got) assert.equal(checkMessage(m), null, `splitter output ${m} is a valid frame message`);
});

test('the receiver plays MIDI out at its time and drops SysEx unless allowed', () => {
  const msgs = [{ offset: 0, bytes: [0x90, 60, 100] }, { offset: 100, bytes: [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7] }, { offset: 500, bytes: [0x80, 60, 0] }];
  for (const sysex of [false, true]) {
    const rx = createReceiver({ delay: 1000, sysex });
    rx.handle(clockFrame, 0);
    assert.equal(rx.handle(midiFrame(0, msgs), 10), 'data');
    assert.deepEqual(rx.due('', 11, 999).map((e) => e.event.midi), [], 'nothing before its play time');
    const first = rx.due('', 11, 1000).map((e) => e.event.midi), rest = rx.due('', 11, 2000).map((e) => e.event.midi);
    assert.deepEqual(first, [[0x90, 60, 100]]);
    assert.deepEqual(rest, sysex ? [msgs[1].bytes, [0x80, 60, 0]] : [[0x80, 60, 0]]);
    assert.equal(rx.stream('', 11).sysexDropped, sysex ? 0 : 1);
    assert.equal(rx.stream('', 11).map.kind, 'midi');
    assert.equal(rx.read('', 11, 2000), null, 'a MIDI stream has no sampled values for OSC or a DAC');
  }
});

test('a receiver made with no options drops SysEx', () => {
  const rx = createReceiver({ delay: 0 });
  rx.handle(clockFrame, 0);
  rx.handle(midiFrame(0, [{ offset: 0, bytes: [0xf0, 0x43, 0x10, 0xf7] }, { offset: 0, bytes: [0xfc] }]), 0);
  assert.deepEqual(rx.due('', 11, 10).map((e) => e.event.midi), [[0xfc]]);
  assert.equal(rx.stream('', 11).sysexDropped, 1);
});

test('a repeated MIDI frame plays once', () => {
  const rx = createReceiver({ delay: 0 });
  rx.handle(clockFrame, 0);
  rx.handle(midiFrame(5, [{ offset: 0, bytes: [0xfa] }]), 0);
  rx.handle(midiFrame(5, [{ offset: 0, bytes: [0xfa] }]), 1);
  assert.equal(rx.due('', 11, 10).length, 1);
});

test('midiOut passes a frame message through to its sink as it is', () => {
  const log = [], out = midiOut({ send: (b) => log.push([...b]) });
  out.raw([0xf8]); out.raw([0xb3, 74, 12]);
  assert.deepEqual(log, [[0xf8], [0xb3, 74, 12]]);
});

test('the browser encoders give the bytes web/midi-bytes.mjs gave, and src/midi.mjs re-exports them', () => {
  assert.deepEqual(cc14Unit(2, 1, 0.5), [[0xb2, 1, 64], [0xb2, 33, 0]]);
  assert.deepEqual(cc7(0, 74, 1), [0xb0, 74, 127]);
  assert.deepEqual(pitchBendUnit(0, 0.5), [0xe0, 0, 64]);
  assert.deepEqual(noteOnUnit(1, 60, 0), [0x91, 60, 1]);
  assert.deepEqual(noteOffUnit(1, 60), [0x81, 60, 0]);
  const seen = [], p = midiParser({ onValue: (n, x) => seen.push([n, x]) });
  p.parse([0xb0, 1, 64]); p.parse([0xb0, 33, 127]);
  assert.deepEqual(seen, [['cc1', 64 / 127], ['cc1', ((64 << 7) | 127) / 16383]]);
  assert.equal(sendable({ name: 'Circuit MIDI 1' }), false);
  assert.equal(fromMidi.cc14Unit, cc14Unit);
});
