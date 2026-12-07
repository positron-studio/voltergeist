// MIDI 1.0 bytes with no Node imports, so the browser pages and the Node tools share them: encoders, the message rules
// of the MIDI frame (PROTOCOL.md 4.4), a splitter that turns raw MIDI input into whole messages, and the pages' CC parser.
// Bytes follow the MIDI 1.0 Detailed Specification (CC n and n + 32 as MSB and LSB, NRPN on CC 99, 98, 6, 38).

export const MIDI_MAX = 16383, MIDI_CENTRE = 8192, SYSEX_MAX = 1024;

// A value in min..max to 0..16383, clamped; NaN reads as min.
export function midi14(x, min = -1, max = 1) {
  const t = max === min ? 0 : (x - min) / (max - min);
  return t >= 1 ? MIDI_MAX : t > 0 ? Math.round(t * MIDI_MAX) : 0;
}

// ch is the MIDI channel 0..15 (shown as 1..16). v 0..16383, velocities 0..127.
export const cc14 = (ch, n, v) => [0xb0 | ch, n, v >> 7, 0xb0 | ch, n + 32, v & 127];
export const pitchBend = (ch, v) => [0xe0 | ch, v & 127, v >> 7];
export const nrpn = (ch, param, v) => [0xb0 | ch, 99, param >> 7, 0xb0 | ch, 98, param & 127, 0xb0 | ch, 6, v >> 7, 0xb0 | ch, 38, v & 127];
export const noteOn = (ch, note, vel) => [0x90 | ch, note & 127, Math.max(1, Math.min(127, vel))];
export const noteOff = (ch, note, vel = 0) => [0x80 | ch, note & 127, Math.max(0, Math.min(127, vel))];

// The same messages from values in 0..1, for the browser pages; each returns a list of messages.
const clamp01 = (x) => (x > 1 ? 1 : x > 0 ? x : 0);
export const to14 = (x) => Math.round(clamp01(x) * 16383);
export const to7 = (x) => Math.round(clamp01(x) * 127);
export function cc14Unit(ch, cc, x) {
  const v = to14(x);
  return [[0xb0 | ch, cc & 31, v >> 7], [0xb0 | ch, (cc & 31) + 32, v & 127]];
}
export const cc7 = (ch, cc, x) => [0xb0 | ch, cc & 127, to7(x)];
export const pitchBendUnit = (ch, x) => pitchBend(ch, to14(x));
// A note on of velocity 0 would read as a note off, so the smallest velocity sent is 1.
export const noteOnUnit = (ch, note, vel) => [0x90 | ch, note & 127, Math.max(1, to7(vel))];
export const noteOffUnit = (ch, note, vel = 0) => [0x80 | ch, note & 127, to7(vel)];

// The text lines positron's rig/m1/midisend reads (on, off, cc with a channel 0..15); pitch bend has no line there.
export function midiText(bytes) {
  const lines = [];
  for (let i = 0; i + 2 < bytes.length; i += 3) {
    const st = bytes[i] & 0xf0, ch = bytes[i] & 15, a = bytes[i + 1], b = bytes[i + 2];
    if (st === 0x90) lines.push(`on ${a} ${b} ${ch}`);
    else if (st === 0x80) lines.push(`off ${a} ${b} ${ch}`);
    else if (st === 0xb0) lines.push(`cc ${a} ${b} ${ch}`);
    else throw new RangeError('pitch bend has no midisend line: use --midi-format raw or a cc or nrpn output');
  }
  return lines.map((l) => l + '\n').join('');
}

// The length of a message from its status byte: 0 for SysEx (it runs to F7), -1 for no status or an undefined one.
export function statusLength(s) {
  if (s < 0x80) return -1;
  if (s < 0xf0) return (s & 0xe0) === 0xc0 ? 2 : 3;
  return [0, 2, 3, 2, -1, -1, 1, -1, 1, -1, 1, 1, 1, -1, 1, 1][s & 15];
}

// One message of a MIDI frame (PROTOCOL.md 4.4): null when it is whole, else 'status', 'midi' or 'sysex'.
export function checkMessage(b) {
  if (!b.length) return 'midi';
  const want = statusLength(b[0]);
  if (want < 0) return 'status';
  if (want === 0) {
    if (b.length < 2 || b.length > SYSEX_MAX || b[b.length - 1] !== 0xf7) return 'sysex';
    for (let i = 1; i < b.length - 1; i++) if (b[i] > 0x7f) return 'sysex';
    return null;
  }
  if (b.length !== want) return 'midi';
  for (let i = 1; i < want; i++) if (b[i] > 0x7f) return 'midi';
  return null;
}

export const isSysex = (b) => b[0] === 0xf0;

// Raw MIDI input in chunks of any size (a rawmidi device, a serial line) to whole messages, each with its status byte:
// running status is expanded, real-time bytes inside a message come out on their own, SysEx over SYSEX_MAX is dropped
// and counted. onMessage(bytes) gets a plain array.
export function midiSplitter(onMessage) {
  let msg = [], want = 0, running = 0, sysex = false, dropped = 0;
  return {
    feed(bytes) {
      for (const b of bytes) {
        if (b >= 0xf8) { if (statusLength(b) === 1) onMessage([b]); continue; }
        if (sysex) {
          if (b === 0xf7 || b >= 0x80) {
            if (b === 0xf7 && msg.length < SYSEX_MAX) onMessage([...msg, 0xf7]); else dropped++;
            sysex = false; msg = [];
            if (b === 0xf7) continue;
          } else { if (msg.length <= SYSEX_MAX) msg.push(b); continue; }
        }
        if (b === 0xf0) { sysex = true; msg = [b]; running = 0; continue; }
        if (b >= 0x80) {
          const n = statusLength(b);
          running = b < 0xf0 ? b : 0;
          if (n === 1) { onMessage([b]); msg = []; want = 0; continue; }
          if (n < 0) { msg = []; want = 0; continue; }
          msg = [b]; want = n;
          continue;
        }
        if (!want) { if (!running) continue; msg = [running]; want = statusLength(running); }
        msg.push(b);
        if (msg.length === want) { onMessage(msg); msg = []; want = 0; }
      }
    },
    get dropped() { return dropped; },
  };
}

// MIDI in for the pages: onValue(name, x, ch) for 'cc<n>' and 'bend', onNote(on, note, velocity, ch). A CC n under 32 is
// 7-bit until its fine CC n + 32 is seen, then 14-bit; a coarse value resets the fine part to 0, as MIDI 1.0 says.
export function midiParser({ onValue = () => {}, onNote = () => {}, channel = -1 } = {}) {
  const st = Array.from({ length: 16 }, () => ({ msb: new Array(32).fill(-1), lsb: new Array(32).fill(0), fine: new Array(32).fill(false) }));
  return {
    fine: (ch, n) => st[ch].fine[n],
    parse(b) {
      if (!b || b.length < 2) return;
      const type = b[0] & 0xf0, ch = b[0] & 15, s = st[ch];
      if (channel >= 0 && ch !== channel) return;
      if (type === 0xb0) {
        const n = b[1], v = b[2];
        if (n < 32) { s.msb[n] = v; s.lsb[n] = 0; onValue(`cc${n}`, s.fine[n] ? (v << 7) / 16383 : v / 127, ch); }
        else if (n < 64 && s.msb[n - 32] >= 0) { const c = n - 32; s.fine[c] = true; s.lsb[c] = v; onValue(`cc${c}`, ((s.msb[c] << 7) | v) / 16383, ch); }
        else onValue(`cc${n}`, v / 127, ch);
      } else if (type === 0xe0) onValue('bend', ((b[2] << 7) | b[1]) / 16383, ch);
      else if (type === 0x90) onNote(b[2] > 0, b[1], b[2] / 127, ch);
      else if (type === 0x80) onNote(false, b[1], (b[2] ?? 0) / 127, ch);
    },
  };
}

// Never send to the owner's Novation Circuit: such outputs are left out of every picker.
export const sendable = (port) => !/circuit/i.test(port.name ?? '');
