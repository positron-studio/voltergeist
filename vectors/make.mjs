// Writes vectors/*.json. The bytes are built here by hand from PROTOCOL.md's tables, sharing no code with src/, so the
// tests compare two independent readings of the spec. node vectors/make.mjs
import { writeFileSync } from 'node:fs';

const DIR = new URL('./', import.meta.url);

class Bytes {
  constructor() { this.a = []; }
  raw(...b) { this.a.push(...b); return this; }
  num(n, fn, x) { const d = new DataView(new ArrayBuffer(n)); d[fn](0, x, true); this.a.push(...new Uint8Array(d.buffer)); return this; }
  u8(x) { return this.raw(x & 255); }
  u16(x) { return this.num(2, 'setUint16', x); }
  i16(x) { return this.num(2, 'setInt16', x); }
  u32(x) { return this.num(4, 'setUint32', x); }
  i32(x) { return this.num(4, 'setInt32', x); }
  f32(x) { return this.num(4, 'setFloat32', x); }
  f64(x) { return this.num(8, 'setFloat64', x); }
  i24(x) { const u = x < 0 ? x + 0x1000000 : x; return this.raw(u & 255, (u >> 8) & 255, (u >> 16) & 255); }
  text(s) { this.a.push(...new TextEncoder().encode(s)); return this; }
  hex() { return this.a.map((b) => b.toString(16).padStart(2, '0')).join(''); }
}

const CLOCK = 1733480000123456.5;
// byte 0: version 1 in the high nibble, flags X=1 I=2 R=4 reserved=8 in the low one.
const head = (flags, type, stream, seq, clock = CLOCK) => new Bytes().u8(0x10 | flags).u8(type).u16(stream).u32(seq).f64(clock);

const valid = [], skip = [], reject = [];
const ok = (name, about, b, frame) => valid.push({ name, about, hex: b.hex(), frame });

// SAMPLES (type 1): n, format, map id, k, r, reserved u16, [k x i32 offsets], k x n values.
ok('samples-f32', 'two channels, three samples, f32', head(0, 1, 7, 1000).u8(2).u8(1).u16(1).u8(3).u8(0).u16(0)
  .f32(0.5).f32(-1).f32(0.25).f32(1.5).f32(0).f32(-0.125),
{ type: 1, stream: 7, seq: 1000, clock: CLOCK, channels: 2, format: 1, map: 1, redundant: 0,
  values: [[0.5, -1], [0.25, 1.5], [0, -0.125]] });

ok('samples-i16', 'one channel, four samples, i16 extremes', head(0, 1, 2, 0).u8(1).u8(2).u16(9).u8(4).u8(0).u16(0)
  .i16(-32768).i16(-1).i16(0).i16(32767),
{ type: 1, stream: 2, seq: 0, clock: CLOCK, channels: 1, format: 2, map: 9, redundant: 0, values: [[-32768], [-1], [0], [32767]] });

ok('samples-i24', 'two channels, two samples, i24 extremes', head(0, 1, 3, 5).u8(2).u8(3).u16(65535).u8(2).u8(0).u16(0)
  .i24(-8388608).i24(8388607).i24(-1).i24(1),
{ type: 1, stream: 3, seq: 5, clock: CLOCK, channels: 2, format: 3, map: 65535, redundant: 0, values: [[-8388608, 8388607], [-1, 1]] });

ok('samples-irregular', 'I flag: an i32 microsecond offset per sample, the first 0', head(2, 1, 1, 42).u8(1).u8(1).u16(1).u8(3).u8(0).u16(0)
  .i32(0).i32(900).i32(2100).f32(0.75).f32(0.5).f32(0.25),
{ type: 1, stream: 1, seq: 42, clock: CLOCK, channels: 1, format: 1, map: 1, redundant: 0, offsets: [0, 900, 2100], values: [[0.75], [0.5], [0.25]] });

ok('samples-redundant', 'R flag: k 4 of which the first r 2 repeat the previous frame, seq is the first repeated sample',
  head(4, 1, 1, 98).u8(1).u8(1).u16(1).u8(4).u8(2).u16(0).f32(0.125).f32(0.25).f32(0.375).f32(0.5),
{ type: 1, stream: 1, seq: 98, clock: CLOCK, channels: 1, format: 1, map: 1, redundant: 2, values: [[0.125], [0.25], [0.375], [0.5]] });

ok('samples-redundant-irregular', 'I and R together', head(6, 1, 4, 10).u8(1).u8(2).u16(2).u8(2).u8(1).u16(0)
  .i32(0).i32(1000).i16(100).i16(-100),
{ type: 1, stream: 4, seq: 10, clock: CLOCK, channels: 1, format: 2, map: 2, redundant: 1, offsets: [0, 1000], values: [[100], [-100]] });

ok('samples-extension', 'X flag: extension type 0x1234 with two words, skipped by a reader that does not know it',
  head(1, 1, 1, 0).u16(0x1234).u16(2).raw(1, 2, 3, 4, 5, 6, 7, 8).u8(1).u8(1).u16(1).u8(1).u8(0).u16(0).f32(1),
{ type: 1, stream: 1, seq: 0, clock: CLOCK, ext: { type: 0x1234, hex: '0102030405060708' }, channels: 1, format: 1, map: 1, redundant: 0, values: [[1]] });

ok('samples-extension-empty', 'X flag with a zero length extension', head(1, 1, 1, 0).u16(7).u16(0)
  .u8(1).u8(1).u16(1).u8(1).u8(0).u16(0).f32(-2),
{ type: 1, stream: 1, seq: 0, clock: CLOCK, ext: { type: 7, hex: '' }, channels: 1, format: 1, map: 1, redundant: 0, values: [[-2]] });

ok('samples-extension-auth', 'extension type 1 is reserved for authentication, layout not defined: a reader that does not implement it skips it',
  head(1, 1, 1, 0).u16(1).u16(3).raw(0, 0, 0, 1, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8).u8(1).u8(1).u16(1).u8(1).u8(0).u16(0).f32(0.5),
{ type: 1, stream: 1, seq: 0, clock: CLOCK, ext: { type: 1, hex: '00000001a1a2a3a4a5a6a7a8' }, channels: 1, format: 1, map: 1, redundant: 0, values: [[0.5]] });

ok('samples-no-map', 'map id 0: no map, raw values; i16 plays as raw / 32767 in -1..1', head(0, 1, 5, 0).u8(2).u8(2).u16(0).u8(1).u8(0).u16(0)
  .i16(32767).i16(-16384),
{ type: 1, stream: 5, seq: 0, clock: CLOCK, channels: 2, format: 2, map: 0, redundant: 0, values: [[32767, -16384]] });

{
  const b = head(0, 1, 65535, 7).u8(255).u8(2).u16(3).u8(1).u8(0).u16(0), row = [];
  for (let c = 0; c < 255; c++) { b.i16(c * 128 - 16384); row.push(c * 128 - 16384); }
  ok('samples-255-channels', 'the most channels a frame holds, i16, stream id 65535', b,
    { type: 1, stream: 65535, seq: 7, clock: CLOCK, channels: 255, format: 2, map: 3, redundant: 0, values: [row] });
}

ok('samples-seq-wrap', 'seq 0xffffffff: the second sample is seq 0', head(0, 1, 1, 0xffffffff).u8(1).u8(1).u16(1).u8(2).u8(0).u16(0).f32(0.5).f32(0.5),
{ type: 1, stream: 1, seq: 4294967295, clock: CLOCK, channels: 1, format: 1, map: 1, redundant: 0, values: [[0.5], [0.5]] });

ok('samples-negative-clock', 'the clock is any finite f64, negative and fractional too', head(0, 1, 1, 1, -1.25).u8(1).u8(1).u16(1).u8(1).u8(0).u16(0).f32(0),
{ type: 1, stream: 1, seq: 1, clock: -1.25, channels: 1, format: 1, map: 1, redundant: 0, values: [[0]] });

// EVENTS (type 2): m, r, map id, then m x (i32 offset, u8 channel, u8 kind, u16 note, f32 value).
ok('events', 'a gate on, a trigger and a note on with exact offsets', head(0, 2, 8, 20).u8(3).u8(0).u16(4)
  .i32(0).u8(0).u8(1).u16(0).f32(1)
  .i32(250).u8(1).u8(2).u16(0).f32(0.5)
  .i32(1000).u8(2).u8(3).u16(60).f32(0.75),
{ type: 2, stream: 8, seq: 20, clock: CLOCK, map: 4, redundant: 0, events: [
  { offset: 0, channel: 0, kind: 1, note: 0, value: 1 },
  { offset: 250, channel: 1, kind: 2, note: 0, value: 0.5 },
  { offset: 1000, channel: 2, kind: 3, note: 60, value: 0.75 }] });

ok('events-redundant', 'R flag: the first event repeats the last of the previous frame', head(4, 2, 8, 22).u8(2).u8(1).u16(4)
  .i32(0).u8(2).u8(3).u16(60).f32(0.75)
  .i32(500000).u8(2).u8(4).u16(60).f32(0),
{ type: 2, stream: 8, seq: 22, clock: CLOCK, map: 4, redundant: 1, events: [
  { offset: 0, channel: 2, kind: 3, note: 60, value: 0.75 },
  { offset: 500000, channel: 2, kind: 4, note: 60, value: 0 }] });

ok('events-unknown-kind', 'kind 9 is not defined yet: the frame is valid and a player ignores the event', head(0, 2, 8, 30).u8(1).u8(0).u16(4)
  .i32(0).u8(0).u8(9).u16(0).f32(0),
{ type: 2, stream: 8, seq: 30, clock: CLOCK, map: 4, redundant: 0, events: [{ offset: 0, channel: 0, kind: 9, note: 0, value: 0 }] });

ok('events-no-map', 'map id 0: no map, the channel is just an index', head(0, 2, 6, 0).u8(1).u8(0).u16(0)
  .i32(0).u8(3).u8(2).u16(0).f32(1),
{ type: 2, stream: 6, seq: 0, clock: CLOCK, map: 0, redundant: 0, events: [{ offset: 0, channel: 3, kind: 2, note: 0, value: 1 }] });

// MIDI (type 4): m, r, reserved u16, then m x (i32 offset, u16 length L, L bytes of one whole MIDI message), unpadded.
const midiFrame = (flags, stream, seq, r, msgs, b = head(flags, 4, stream, seq)) => {
  b.u8(msgs.length).u8(r).u16(0);
  for (const [offset, bytes] of msgs) b.i32(offset).u16(bytes.length).raw(...bytes);
  return b;
};
const midiOk = (name, about, flags, stream, seq, r, msgs) => ok(name, about, midiFrame(flags, stream, seq, r, msgs),
  { type: 4, stream, seq, clock: CLOCK, redundant: r, messages: msgs.map(([offset, bytes]) => ({ offset, bytes })) });
midiOk('midi-notes', 'a note on, a timing clock between, the note off; every message carries its status byte', 0, 11, 0, 0,
  [[0, [0x90, 60, 100]], [250, [0xf8]], [500, [0x80, 60, 0]]]);
midiOk('midi-two-byte', 'program change, channel pressure, pitch bend, control change on channel 16', 0, 11, 3, 0,
  [[0, [0xc0, 5]], [0, [0xd3, 64]], [10, [0xe1, 0, 0x40]], [20, [0xbf, 7, 127]]]);
midiOk('midi-realtime', 'start, continue, stop, active sensing, reset: one byte each', 0, 11, 7, 0,
  [[0, [0xfa]], [100, [0xfb]], [200, [0xfc]], [300, [0xfe]], [400, [0xff]]]);
midiOk('midi-system-common', 'time code quarter frame, song position, song select, tune request', 0, 11, 12, 0,
  [[0, [0xf1, 0x31]], [0, [0xf2, 0x10, 0x02]], [0, [0xf3, 4]], [0, [0xf6]]]);
midiOk('midi-sysex', 'a SysEx message (General MIDI on) is a valid frame; a receiver drops it unless told to allow SysEx', 0, 12, 0, 0,
  [[0, [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7]]]);
midiOk('midi-sysex-1024', 'the longest SysEx message: 1024 bytes, F0 and F7 included', 0, 12, 1, 0,
  [[0, [0xf0, ...Array.from({ length: 1022 }, (_, i) => i & 127), 0xf7]]]);
midiOk('midi-redundant', 'R flag: the first message repeats the last of the previous frame', 4, 11, 15, 1,
  [[0, [0x90, 62, 90]], [1000, [0x80, 62, 0]]]);

// MAP (type 3): map id, u16 length, UTF-8 JSON. seq is the stream's next seq.
const mapS = { name: 'desk', kind: 'samples', rate: 1000, format: 'f32', channels: [
  { name: 'pitch', node: 'keys', port: 'cv-out', unit: 'V', min: -5, max: 5, voct: 1 },
  { name: 'cutoff', unit: 'V', min: 0, max: 10 }] };
const mapE = { name: 'võre', kind: 'events', channels: [{ name: 'gate' }, { name: 'clock' }, { name: 'keys' }] };
const mapFrame = (stream, id, seq, json, flags = 0) => { const t = JSON.stringify(json), n = new TextEncoder().encode(t).length; return head(flags, 3, stream, seq).u16(id).u16(n).text(t); };
ok('map-samples', 'a samples stream map', mapFrame(7, 1, 1003, mapS), { type: 3, stream: 7, seq: 1003, clock: CLOCK, map: 1, json: mapS });
ok('map-events', 'an events stream map with a non ASCII name', mapFrame(8, 4, 23, mapE), { type: 3, stream: 8, seq: 23, clock: CLOCK, map: 4, json: mapE });
const mapL = { name: 'buchla', kind: 'samples', rate: 500, format: 'f32', channels: [
  { name: 'pitch', unit: 'V', min: -5, max: 5, clamp: [0, 4], slew: 20 }, { name: 'cutoff', unit: 'V', clamp: [-1.5, 10] }, { name: 'free' }] };
// The deepest a MAP may nest: the outer object and 31 arrays under an unknown key (PROTOCOL.md 4.3).
const mapDeep = { name: 'deep', kind: 'events', channels: [{ name: 'a' }], x: JSON.parse('[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[1]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]') };
ok('map-depth-32', 'JSON nested 32 deep, the outer object counting 1: the most a MAP may nest', mapFrame(9, 1, 0, mapDeep), { type: 3, stream: 9, seq: 0, clock: CLOCK, map: 1, json: mapDeep });
ok('map-limits', 'safety limits: clamp [lo, hi] and slew in channel units per second, applied by the receiver before any output',
  mapFrame(9, 2, 0, mapL), { type: 3, stream: 9, seq: 0, clock: CLOCK, map: 2, json: mapL });
const mapH = { name: 'steps', kind: 'samples', rate: 100, format: 'f32', channels: [
  { name: 'gate', interp: 'hold', rest: 0 }, { name: 'pitch', interp: 'linear', rest: -1.5 }, { name: 'later', interp: 'cubic' }] };
ok('map-interp-rest', 'interp per channel ("hold" holds, any other string ramps) and a rest value a receiver may fall back to (PROTOCOL.md 4.3, 6.3)',
  mapFrame(9, 3, 0, mapH), { type: 3, stream: 9, seq: 0, clock: CLOCK, map: 3, json: mapH });
// decodeOnly: a writer never produces these bytes, so the vector is decoded and not encoded (PROTOCOL.md 8).
{
  const t = '{"name":"first","name":"desk","kind":"events","channels":[{"name":"a","name":"gate"}],"channels":[{"name":"gate"}]}';
  valid.push({ name: 'map-duplicate-keys', about: 'a key given twice keeps its last value, at every level', decodeOnly: true,
    hex: head(0, 3, 8, 0).u16(5).u16(new TextEncoder().encode(t).length).text(t).hex(),
    frame: { type: 3, stream: 8, seq: 0, clock: CLOCK, map: 5, json: { name: 'desk', kind: 'events', channels: [{ name: 'gate' }] } } });
}

// Transport messages.
ok('hello-sender', 'HELLO from a sender with a name', head(0, 16, 0, 0).u8(1).u8(0).u16(0).text('laptop'),
  { type: 16, stream: 0, seq: 0, clock: CLOCK, role: 1, name: 'laptop' });
ok('hello-bom', 'a leading U+FEFF (a UTF-8 BOM) in a HELLO name has no special meaning: it is part of the name',
  head(0, 16, 0, 0).u8(1).u8(0).u16(0).raw(0xef, 0xbb, 0xbf).text('pi'), { type: 16, stream: 0, seq: 0, clock: CLOCK, role: 1, name: '\ufeffpi' });
ok('hello-receiver-empty', 'HELLO from a receiver without a name', head(0, 16, 0, 0).u8(2).u8(0).u16(0),
  { type: 16, stream: 0, seq: 0, clock: CLOCK, role: 2, name: '' });
ok('hello-clash', 'HELLO role 4 from a relay: stream id 4660 is already used in room studio by another source (PROTOCOL.md 2, 5.1)',
  head(0, 16, 0x1234, 1).u8(4).u8(0).u16(0).text('studio'), { type: 16, stream: 0x1234, seq: 1, clock: CLOCK, role: 4, name: 'studio' });
ok('ping', 'PING: the head alone, the clock is the asker\'s send time', head(0, 17, 7, 3),
  { type: 17, stream: 7, seq: 3, clock: CLOCK });
ok('ping-extension', 'PING with an extension', head(1, 17, 7, 4).u16(2).u16(1).raw(0xde, 0xad, 0xbe, 0xef),
  { type: 17, stream: 7, seq: 4, clock: CLOCK, ext: { type: 2, hex: 'deadbeef' } });
ok('pong', 'PONG: head clock is the answer\'s send time t2, then t0 (the ping\'s clock) and t1 (its arrival)',
  head(0, 18, 7, 3, CLOCK + 120).f64(CLOCK - 500).f64(CLOCK + 100),
  { type: 18, stream: 7, seq: 3, clock: CLOCK + 120, t0: CLOCK - 500, t1: CLOCK + 100 });
ok('clock', 'CLOCK: offset (peer minus this sender) and round trip, microseconds; stream 0 means every stream of this source',
  head(0, 19, 0, 12).f64(-1234.5).f64(812.25), { type: 19, stream: 0, seq: 12, clock: CLOCK, offset: -1234.5, rtt: 812.25 });
ok('report', 'REPORT on stream 7: fraction 12/256, 2 events fired late, 40 lost, highest 99999, jitter 850 us, 3 late, 35 recovered',
  head(0, 20, 7, 5).u8(12).u8(0).u16(2).i32(40).u32(99999).u32(850).u32(3).u32(35),
  { type: 20, stream: 7, seq: 5, clock: CLOCK, fraction: 12, lateFired: 2, lost: 40, highest: 99999, jitter: 850, late: 3, recovered: 35 });
ok('report-negative-lost', 'cumulative lost is signed: duplicates can make it negative in RTCP, kept here for the same reason; late fired at its u16 top',
  head(0, 20, 7, 6).u8(0).u8(0).u16(65535).i32(-2).u32(0xffffffff).u32(0).u32(0).u32(0),
  { type: 20, stream: 7, seq: 6, clock: CLOCK, fraction: 0, lateFired: 65535, lost: -2, highest: 4294967295, jitter: 0, late: 0, recovered: 0 });

// A type the reader does not know: skipped, not rejected.
skip.push({ name: 'unknown-type', about: 'type 9 is unassigned: a reader skips the frame', hex: head(0, 9, 1, 1).raw(1, 2, 3).hex(), type: 9 });
skip.push({ name: 'unknown-type-flags', about: 'flags I and R on an unknown type are its own business', hex: head(6, 200, 1, 1).hex(), type: 200 });
skip.push({ name: 'unknown-type-extension', about: 'X on an unknown type: the extension is read (it must fit), the body after it is not',
  hex: head(1, 21, 1, 1).u16(9).u16(1).raw(1, 2, 3, 4).raw(5, 6).hex(), type: 21 });

// Rejects: a reader MUST refuse these. error names the reason the reference reader gives.
const no = (name, about, b, error) => reject.push({ name, about, hex: typeof b === 'string' ? b : b.hex(), error });
const s1 = () => head(0, 1, 1, 0).u8(1).u8(1).u16(1).u8(1).u8(0).u16(0);
no('short-head', '15 bytes', head(0, 17, 0, 0).hex().slice(0, 30), 'short');
no('empty', 'no bytes at all', '', 'short');
no('version-2', 'version 2 in the high nibble', new Bytes().u8(0x20).u8(17).u16(0).u32(0).f64(CLOCK), 'version');
no('version-2-samples', 'a well formed SAMPLES body under version 2: an unknown version is a reject, never a guess',
  new Bytes().u8(0x20).u8(1).u16(1).u32(0).f64(CLOCK).u8(1).u8(1).u16(1).u8(1).u8(0).u16(0).f32(0), 'version');
no('version-0', 'version 0', new Bytes().u8(0x00).u8(17).u16(0).u32(0).f64(CLOCK), 'version');
no('reserved-flag', 'flag bit 3 set', head(8, 17, 0, 0), 'flags');
no('clock-nan', 'the head clock is NaN', head(0, 17, 0, 0, NaN), 'clock');
no('clock-infinity', 'the head clock is infinite', head(0, 17, 0, 0, Infinity), 'clock');
no('extension-overrun', 'the extension says 2 words, 1 follows', head(1, 17, 0, 0).u16(1).u16(2).raw(0, 0, 0, 0), 'short');
no('extension-cut', 'X flag set, extension header cut', head(1, 17, 0, 0).u16(1), 'short');
no('samples-short-body', 'samples body cut before k', head(0, 1, 1, 0).u8(1).u8(1).u16(1), 'short');
no('samples-channels-0', 'n 0', head(0, 1, 1, 0).u8(0).u8(1).u16(1).u8(1).u8(0).u16(0), 'channels');
no('samples-format-4', 'format 4 is not defined', head(0, 1, 1, 0).u8(1).u8(4).u16(1).u8(1).u8(0).u16(0).f32(0), 'format');
no('samples-format-0', 'format 0', head(0, 1, 1, 0).u8(1).u8(0).u16(1).u8(1).u8(0).u16(0).f32(0), 'format');
no('samples-k-0', 'k 0', head(0, 1, 1, 0).u8(1).u8(1).u16(1).u8(0).u8(0).u16(0), 'count');
no('samples-trailing', 'one byte more than k x n values', s1().f32(0).u8(0), 'length');
no('samples-missing', 'one byte less', s1().raw(0, 0, 0), 'length');
no('samples-r-without-flag', 'r 1 but the R flag is clear', head(0, 1, 1, 0).u8(1).u8(1).u16(1).u8(2).u8(1).u16(0).f32(0).f32(0), 'redundant');
no('samples-flag-without-r', 'R flag set but r 0', head(4, 1, 1, 0).u8(1).u8(1).u16(1).u8(2).u8(0).u16(0).f32(0).f32(0), 'redundant');
no('samples-r-too-many', 'r 2 of k 3: more repeated than new', head(4, 1, 1, 0).u8(1).u8(1).u16(1).u8(3).u8(2).u16(0).f32(0).f32(0).f32(0), 'redundant');
no('samples-irregular-first', 'the first offset is not 0', head(2, 1, 1, 0).u8(1).u8(1).u16(1).u8(2).u8(0).u16(0).i32(5).i32(10).f32(0).f32(0), 'offsets');
no('samples-irregular-backwards', 'offsets go back', head(2, 1, 1, 0).u8(1).u8(1).u16(1).u8(3).u8(0).u16(0).i32(0).i32(10).i32(9).f32(0).f32(0).f32(0), 'offsets');
no('samples-irregular-missing-offsets', 'I flag set and the offsets are absent', head(2, 1, 1, 0).u8(1).u8(1).u16(1).u8(2).u8(0).u16(0).f32(0).f32(0), 'length');
no('samples-nan', 'an f32 value is NaN', s1().f32(NaN), 'value');
no('samples-infinity', 'an f32 value is infinite', s1().f32(-Infinity), 'value');
no('events-irregular-flag', 'I flag on EVENTS', head(2, 2, 1, 0).u8(1).u8(0).u16(1).i32(0).u8(0).u8(1).u16(0).f32(1), 'flags');
no('events-count-0', 'm 0', head(0, 2, 1, 0).u8(0).u8(0).u16(1), 'count');
no('events-kind-0', 'kind 0 is reserved', head(0, 2, 1, 0).u8(1).u8(0).u16(1).i32(0).u8(0).u8(0).u16(0).f32(1), 'kind');
no('events-negative-offset', 'an offset before the head clock', head(0, 2, 1, 0).u8(1).u8(0).u16(1).i32(-1).u8(0).u8(1).u16(0).f32(1), 'offsets');
no('events-backwards', 'offsets go back', head(0, 2, 1, 0).u8(2).u8(0).u16(1).i32(10).u8(0).u8(1).u16(0).f32(1).i32(5).u8(0).u8(1).u16(0).f32(0), 'offsets');
no('events-length', 'one byte short of the last event', head(0, 2, 1, 0).u8(1).u8(0).u16(1).i32(0).u8(0).u8(1).u16(0).raw(0, 0, 0), 'length');
no('events-r-too-many', 'r 1 of m 1', head(4, 2, 1, 0).u8(1).u8(1).u16(1).i32(0).u8(0).u8(1).u16(0).f32(1), 'redundant');
no('events-flag-without-r', 'R flag set on EVENTS but r 0', head(4, 2, 1, 0).u8(2).u8(0).u16(1).i32(0).u8(0).u8(2).u16(0).f32(1).i32(1).u8(0).u8(2).u16(0).f32(1), 'redundant');
no('events-r-without-flag', 'r 1 on EVENTS but the R flag is clear', head(0, 2, 1, 0).u8(2).u8(1).u16(1).i32(0).u8(0).u8(2).u16(0).f32(1).i32(1).u8(0).u8(2).u16(0).f32(1), 'redundant');
no('map-bad-json', 'not JSON', head(0, 3, 1, 0).u16(1).u16(3).text('{a}'), 'json');
no('map-not-object', 'JSON but an array', head(0, 3, 1, 0).u16(1).u16(2).text('[]'), 'json');
no('map-bad-utf8', 'invalid UTF-8', head(0, 3, 1, 0).u16(1).u16(2).raw(0xc3, 0x28), 'json');
no('map-length', 'length says 10, 2 follow', head(0, 3, 1, 0).u16(1).u16(10).text('{}'), 'length');
no('map-id-0', 'a MAP cannot carry map id 0, which means no map', mapFrame(1, 0, 0, mapS), 'map-id');
no('map-no-channels', 'a samples map without channels', mapFrame(1, 1, 0, { name: 'x', kind: 'samples', rate: 1000, format: 'f32' }), 'map');
no('map-no-rate', 'a samples map without a rate', mapFrame(1, 1, 0, { name: 'x', kind: 'samples', format: 'f32', channels: [{ name: 'a' }] }), 'map');
no('map-bad-format', 'format f64 is not defined', mapFrame(1, 1, 0, { name: 'x', kind: 'samples', rate: 1, format: 'f64', channels: [{ name: 'a' }] }), 'map');
no('map-no-name', 'a channel without a name', mapFrame(1, 1, 0, { name: 'x', kind: 'events', channels: [{ unit: 'V' }] }), 'map');
const limitMap = (ch) => mapFrame(1, 1, 0, { name: 'x', kind: 'samples', rate: 100, format: 'f32', channels: [{ name: 'a', ...ch }] });
no('map-clamp-reversed', 'clamp lo above hi', limitMap({ clamp: [5, 0] }), 'map');
no('map-clamp-three', 'clamp with three numbers', limitMap({ clamp: [0, 1, 2] }), 'map');
no('map-clamp-string', 'clamp with a string in it', limitMap({ clamp: [0, '5'] }), 'map');
no('map-clamp-number', 'clamp as one number, not a pair', limitMap({ clamp: 5 }), 'map');
no('map-slew-0', 'slew 0 would freeze the channel: slew is a number above 0', limitMap({ slew: 0 }), 'map');
no('map-slew-negative', 'slew -1', limitMap({ slew: -1 }), 'map');
no('map-slew-string', 'slew as a string', limitMap({ slew: '10' }), 'map');
no('map-interp-number', 'interp is a string', limitMap({ interp: 0 }), 'map');
no('map-rest-string', 'rest is a finite number', limitMap({ rest: '0' }), 'map');
no('map-irregular-flag', 'I flag on MAP', mapFrame(1, 1, 0, mapE, 2), 'flags');
no('map-redundant-flag', 'R flag on MAP: R is allowed only on SAMPLES, EVENTS and MIDI', mapFrame(1, 1, 0, mapE, 4), 'flags');
no('clock-redundant-flag', 'R flag on CLOCK', head(4, 19, 0, 0).f64(1).f64(2), 'flags');
no('hello-role-0', 'role 0', head(0, 16, 0, 0).u8(0).u8(0).u16(0), 'role');
no('hello-short', 'HELLO without its 4 byte body', head(0, 16, 0, 0).u8(1), 'short');
no('ping-body', 'PING with a byte after the head', head(0, 17, 0, 0).u8(0), 'length');
no('ping-redundant-flag', 'R flag on PING', head(4, 17, 0, 0), 'flags');
no('pong-short', 'PONG with t0 only', head(0, 18, 0, 0).f64(1), 'length');
no('pong-nan', 'PONG t1 NaN', head(0, 18, 0, 0).f64(1).f64(NaN), 'value');
no('clock-long', 'CLOCK with 4 extra bytes', head(0, 19, 0, 0).f64(1).f64(2).u32(0), 'length');
no('report-long', 'REPORT with 4 extra bytes', head(0, 20, 0, 0).u8(0).u8(0).u16(0).i32(0).u32(0).u32(0).u32(0).u32(0).u32(0), 'length');
no('unknown-type-reserved-flag', 'flag bit 3 on an unknown type: the head is checked whatever the type', head(8, 9, 1, 1), 'flags');
no('unknown-type-clock-nan', 'an unknown type with a NaN clock', head(0, 9, 1, 1, NaN), 'clock');
no('unknown-type-extension-overrun', 'an unknown type whose extension says 2 words and 1 follows', head(1, 9, 1, 1).u16(1).u16(2).raw(0, 0, 0, 0), 'short');
no('map-bom', 'a MAP whose JSON starts with a UTF-8 BOM: U+FEFF is not JSON whitespace (RFC 8259 8.1)',
  (() => { const t = '{"name":"x","kind":"events","channels":[{"name":"a"}]}'; return head(0, 3, 1, 0).u16(1).u16(t.length + 3).raw(0xef, 0xbb, 0xbf).text(t); })(), 'json');
no('map-min-infinite', 'min 1e999 parses as infinity: min, max and voct are finite numbers',
  (() => { const t = '{"name":"x","kind":"events","channels":[{"name":"a","min":1e999}]}'; return head(0, 3, 1, 0).u16(1).u16(t.length).text(t); })(), 'map');
no('map-depth-33', 'JSON nested 33 deep, one level more than a MAP may nest', mapFrame(9, 1, 0, { name: 'deep', kind: 'events', channels: [{ name: 'a' }], x: JSON.parse('[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[1]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]') }), 'json');
no('map-rate-0', 'rate 0', mapFrame(1, 1, 0, { name: 'x', kind: 'samples', rate: 0, format: 'f32', channels: [{ name: 'a' }] }), 'map');
no('map-rate-infinite', 'rate 1e999 parses as infinity: rate is a finite number above 0',
  (() => { const t = '{"name":"x","kind":"samples","rate":1e999,"format":"f32","channels":[{"name":"a"}]}'; return head(0, 3, 1, 0).u16(1).u16(t.length).text(t); })(), 'map');
{
  // 65536 bytes with every field in agreement: 20 + 228 extension bytes, then 255 channels x 64 samples of f32 zeros.
  const b = head(1, 1, 1, 0).u16(0x1234).u16(57).raw(...new Array(228).fill(0)).u8(255).u8(1).u16(1).u8(64).u8(0).u16(0);
  for (let i = 0; i < 255 * 64 * 4; i++) b.a.push(0);
  if (b.a.length !== 65536) throw new Error(`frame-too-long is ${b.a.length} bytes`);
  no('frame-too-long', 'a SAMPLES frame of 65536 bytes whose fields agree: a frame is at most 65535 bytes (PROTOCOL.md 1.2)', b, 'length');
}
no('report-short', 'REPORT cut by 4 bytes', head(0, 20, 0, 0).u8(0).u8(0).u16(0).i32(0).u32(0).u32(0).u32(0), 'length');

// MIDI rejects: every message carries its status byte, its length matches the status, SysEx ends with F7 within 1024.
const midiNo = (name, about, msgs, error, flags = 0, r = 0) => no(name, about, midiFrame(flags, 11, 0, r, msgs), error);
midiNo('midi-running-status', 'a message without its status byte (running status is not allowed)', [[0, [0x90, 60, 100]], [10, [62, 100]]], 'status');
midiNo('midi-running-status-joined', 'two note ons in one record, the second by running status', [[0, [0x90, 60, 100, 62, 100]]], 'midi');
midiNo('midi-short', 'a note on of two bytes', [[0, [0x90, 60]]], 'midi');
midiNo('midi-data-high', 'a data byte with its top bit set', [[0, [0x90, 0xbc, 100]]], 'midi');
midiNo('midi-empty-message', 'a record of length 0', [[0, []]], 'midi');
midiNo('midi-undefined-status', 'F4 is undefined in MIDI 1.0', [[0, [0xf4]]], 'status');
midiNo('midi-lone-eox', 'F7 on its own, outside a SysEx', [[0, [0xf7]]], 'status');
midiNo('midi-sysex-no-eox', 'a SysEx message that does not end with F7', [[0, [0xf0, 0x7e, 0x7f, 0x09, 0x01]]], 'sysex');
midiNo('midi-sysex-status-inside', 'a status byte inside a SysEx message', [[0, [0xf0, 0x01, 0x90, 0xf7]]], 'sysex');
midiNo('midi-sysex-too-long', 'a SysEx message of 1025 bytes', [[0, [0xf0, ...new Array(1023).fill(1), 0xf7]]], 'sysex');
midiNo('midi-offsets-backwards', 'offsets go back', [[10, [0xf8]], [5, [0xf8]]], 'offsets');
midiNo('midi-negative-offset', 'an offset before the head clock', [[-1, [0xf8]]], 'offsets');
midiNo('midi-irregular-flag', 'I flag on MIDI', [[0, [0xf8]]], 'flags', 2);
midiNo('midi-r-too-many', 'r 1 of m 1', [[0, [0xf8]]], 'redundant', 4, 1);
midiNo('midi-flag-without-r', 'R flag on MIDI (allowed, PROTOCOL.md 2) but r 0', [[0, [0xf8]], [1, [0xf8]]], 'redundant', 4, 0);
midiNo('midi-r-without-flag', 'r 1 on MIDI but the R flag is clear', [[0, [0xf8]], [1, [0xf8]]], 'redundant', 0, 1);
no('midi-count-0', 'm 0', head(0, 4, 11, 0).u8(0).u8(0).u16(0), 'count');
no('midi-record-overrun', 'the record says 3 bytes, 2 follow', head(0, 4, 11, 0).u8(1).u8(0).u16(0).i32(0).u16(3).raw(0x90, 60), 'length');
no('midi-trailing', 'a byte after the last record', midiFrame(0, 11, 0, 0, [[0, [0xf8]]]).u8(0), 'length');
no('midi-short-body', 'the body cut before r', head(0, 4, 11, 0).u8(1), 'short');

const out = (file, list) => writeFileSync(new URL(file, DIR), JSON.stringify(list, null, 1) + '\n');
out('valid.json', valid); out('skip.json', skip); out('reject.json', reject);
console.log(`${valid.length} valid, ${skip.length} skip, ${reject.length} reject`);
