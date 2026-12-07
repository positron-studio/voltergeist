// MIDI out, 7 + 7 bits: a samples channel as a 14 bit CC pair, pitch bend or NRPN; events as notes; MIDI frames as they
// are. Part of the kit. The bytes come from midi-encode.mjs, which has no Node imports; this file adds the Node sinks.
import { openSync, writeSync, closeSync, constants } from 'node:fs';
import { spawn } from 'node:child_process';

import { MIDI_MAX, midi14, cc14, pitchBend, nrpn, noteOn, noteOff, midiText } from './midi-encode.mjs';

export * from './midi-encode.mjs';
const GATE = 1, TRIGGER = 2, NOTE_ON = 3, NOTE_OFF = 4;

const vel = (x) => Math.round(Math.max(0, Math.min(1, x)) * 127);

// One output spec per source channel: { src, type: 'cc'|'pb'|'nrpn', ch 1..16, cc 0..31, param 0..16383, min, max }.
export function checkOutput(o) {
  if (!['cc', 'pb', 'nrpn'].includes(o.type)) throw new RangeError(`midi output type is cc, pb or nrpn, not ${o.type}`);
  if (!(o.ch >= 1 && o.ch <= 16)) throw new RangeError(`midi channel is 1 to 16, not ${o.ch}`);
  if (o.type === 'cc' && !(Number.isInteger(o.cc) && o.cc >= 0 && o.cc <= 31)) throw new RangeError(`a 14 bit CC pair is CC 0 to 31 (and n + 32), not ${o.cc}`);
  if (o.type === 'nrpn' && !(Number.isInteger(o.param) && o.param >= 0 && o.param <= MIDI_MAX)) throw new RangeError(`NRPN number is 0 to 16383, not ${o.param}`);
  return o;
}

// '0:cc1@1,1:pb@2,2:nrpn300@1' to output specs: source channel, then cc<n>, pb or nrpn<n>, then @ the MIDI channel.
// Pitch bend is one message for all 14 bits but takes a MIDI channel to itself.
export function parseMidiMap(s) {
  return String(s).split(',').filter(Boolean).map((part) => {
    const m = /^(\d+):(cc|pb|nrpn)(\d*)(?:@(\d+))?(?:\[(-?[\d.]+)\.\.(-?[\d.]+)\])?$/.exec(part.trim());
    if (!m) throw new RangeError(`--midi-map entry ${part}: write <channel>:cc<n>@<midi ch>, <channel>:pb@<midi ch> or <channel>:nrpn<n>@<midi ch>`);
    const o = { src: Number(m[1]), type: m[2], ch: m[4] ? Number(m[4]) : 1 };
    if (o.type === 'cc') o.cc = Number(m[3]);
    if (o.type === 'nrpn') o.param = Number(m[3]);
    if (m[5] !== undefined) { o.min = Number(m[5]); o.max = Number(m[6]); }
    return checkOutput(o);
  });
}

// The default map: source channel i to 14 bit CC pair i + 1 on MIDI channel 1 (CC 1 and 33, CC 2 and 34, ...).
export const defaultMidiMap = (n) => Array.from({ length: Math.min(n, 31) }, (_, i) => ({ src: i, type: 'cc', ch: 1, cc: i + 1 }));

// outputs: specs as above. events: { ch 1..16, note } for gates and triggers. send(bytes) gets each batch of messages.
// rate: per output, at most this many messages a second (default 500 Hz), and only when the 14 bit value changed.
export function midiOut({ outputs = [], send, rate = 500, events = { ch: 1, note: 60 } }) {
  outputs.forEach(checkOutput);
  const period = 1e6 / rate, slots = outputs.map((o) => ({ o, next: null, sent: null, at: -Infinity }));
  const held = new Map(); // gate notes on, so a gate off turns off the note it turned on
  let messages = 0;
  const out = (bytes) => { if (bytes.length) { send(Uint8Array.from(bytes)); messages++; } };
  return {
    // values by source channel; range(c) gives { min, max } of source channel c (an output's own min and max win).
    set(values, range = () => ({})) {
      for (const s of slots) {
        const x = values?.[s.o.src];
        if (x === undefined) continue;
        const r = range(s.o.src) ?? {};
        s.next = midi14(x, s.o.min ?? r.min ?? -1, s.o.max ?? r.max ?? 1);
      }
    },
    tick(now) {
      const bytes = [];
      for (const s of slots) {
        if (s.next === null || s.next === s.sent || now - s.at < period) continue;
        const { o } = s, ch = o.ch - 1;
        bytes.push(...(o.type === 'cc' ? cc14(ch, o.cc, s.next) : o.type === 'pb' ? pitchBend(ch, s.next) : nrpn(ch, o.param, s.next)));
        s.sent = s.next; s.at = now;
      }
      out(bytes);
      return bytes.length ? Uint8Array.from(bytes) : null;
    },
    // A voltergeist event { kind, note, value, channel }: gates and triggers on the configured note, notes as notes.
    event(e) {
      const ch = (events.ch ?? 1) - 1, bytes = [];
      if (e.kind === GATE) {
        const key = e.channel ?? 0, on = held.get(key);
        if (e.value !== 0 && on === undefined) { const n = events.note + key; bytes.push(...noteOn(ch, n, vel(e.value))); held.set(key, n); }
        else if (e.value === 0 && on !== undefined) { bytes.push(...noteOff(ch, on)); held.delete(key); }
      } else if (e.kind === TRIGGER) bytes.push(...noteOn(ch, events.note + (e.channel ?? 0), vel(e.value)), ...noteOff(ch, events.note + (e.channel ?? 0)));
      else if (e.kind === NOTE_ON) bytes.push(...noteOn(ch, Math.min(127, e.note), vel(e.value)));
      else if (e.kind === NOTE_OFF) bytes.push(...noteOff(ch, Math.min(127, e.note), vel(e.value)));
      out(bytes);
      return bytes.length ? Uint8Array.from(bytes) : null;
    },
    // A message of a MIDI frame at its playout time, passed through as it is (PROTOCOL.md 4.4).
    raw(bytes) {
      out(Array.from(bytes));
      return bytes.length ? Uint8Array.from(bytes) : null;
    },
    // Outputs for a sink first made by an events stream: receive.mjs makes one midiOut for whichever stream ticks first.
    useOutputs(list) {
      if (slots.length) return false;
      list.forEach(checkOutput);
      slots.push(...list.map((o) => ({ o, next: null, sent: null, at: -Infinity })));
      return true;
    },
    // Note off for every gate still held: on exit, so nothing keeps sounding (PROTOCOL.md 6.4).
    release() {
      const ch = (events.ch ?? 1) - 1, bytes = [];
      for (const n of held.values()) bytes.push(...noteOff(ch, n));
      held.clear();
      out(bytes);
      return bytes.length ? Uint8Array.from(bytes) : null;
    },
    get messages() { return messages; },
  };
}

// Linux: an ALSA rawmidi device file (/dev/snd/midiC<card>D<dev>), plain writes, no dependency. A full device buffer
// drops the batch and counts it rather than blocking playout.
export function rawmidiSink(path, { onError = (m) => console.error(m) } = {}) {
  if (/circuit/i.test(path)) throw new RangeError(`refusing ${path}: voltergeist does not write to a device named Circuit`);
  let fd;
  try { fd = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK); }
  catch (err) { throw new Error(`cannot open ${path} for MIDI: ${err.code === 'ENOENT' ? 'no such device (ls /dev/snd/midi*)' : err.code === 'EACCES' ? 'no permission (add the user to the audio group)' : err.message}`); }
  let dropped = 0;
  return {
    send(bytes) {
      try { writeSync(fd, bytes); } catch (err) { dropped++; if (dropped === 1) onError(`MIDI write to ${path} failed (${err.code}); counting drops`); }
    },
    close() { closeSync(fd); },
    get dropped() { return dropped; },
  };
}

// macOS (or anywhere): a command that reads MIDI on stdin, raw bytes or midisend's text lines, held open for the run.
export function commandSink(cmd, { format = 'raw', onError = (m) => console.error(m), spawnFn = spawn } = {}) {
  const p = spawnFn(cmd, { shell: true, stdio: ['pipe', 'inherit', 'inherit'] });
  let dead = null, closing = false;
  p.on('error', (err) => { dead = err; onError(`--midi-cmd ${cmd}: ${err.message}`); });
  p.on('exit', (code) => { if (!dead && !closing) { dead = { code }; onError(`--midi-cmd ${cmd} exited with ${code}`); } });
  p.stdin.on('error', () => {});
  return {
    send(bytes) { if (!dead) p.stdin.write(format === 'text' ? midiText(bytes) : Buffer.from(bytes)); },
    close() { closing = true; p.stdin.end(); },
  };
}
