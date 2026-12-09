// Test signals, value in 0..1 at time t seconds. Gate is the events stream's on and off edges at 2 Hz (tools/send.mjs).
// 'notes' and 'gate' play together: one pentatonic note per STEP, and a gate high for GATE_DUTY of each step, low
// between, so an envelope on the gate starts again on every note.
export const STEP = 0.25, GATE_DUTY = 0.8;
// C major pentatonic in semitones, as a fraction of NOTE_SPAN, so a 0 to 2 V channel plays it at 1 V per octave.
export const PHRASE = [0, 4, 7, 9, 12, 9, 7, 4], NOTE_SPAN = 24;
export const SIGNALS = {
  ramp: (t) => t % 1,
  sine: (t) => 0.5 + 0.5 * Math.sin(2 * Math.PI * t),
  square: (t) => ((t * 2) % 1 < 0.5 ? 1 : 0),
  notes: (t) => PHRASE[Math.floor(t / STEP + 1e-9) % PHRASE.length] / NOTE_SPAN,
  gate: (t) => ((t / STEP + 1e-9) % 1 < GATE_DUTY ? 1 : 0),
  off: () => 0,
};
// Signals that step: their channels say interp "hold" (PROTOCOL.md 4.3), so a note is not a glide.
export const STEPPED = new Set(['notes', 'gate']);

// Ranges per channel, [min, max] in the channel's unit: an array of pairs, or a string like "0:2,0:5,0:1".
// A channel past the list takes the list again from the start; none given is 0 to 1 for every channel.
export function parseRanges(r) {
  if (r == null || r === '') return [[0, 1]];
  const list = Array.isArray(r) ? r : String(r).split(',').map((s) => s.split(':').map(Number));
  for (const x of list) if (!(Array.isArray(x) && x.length === 2 && x.every(Number.isFinite))) throw new RangeError(`range: ${JSON.stringify(x)}`);
  return list.map(([lo, hi]) => [lo, hi]);
}

// The channels of a test sender and the value of each at t: signal i of `signals` (repeating) scaled into range i.
export function testChannels({ signals, channels, ranges }) {
  const sigs = String(signals).split(',').map((s) => s.trim()), rs = parseRanges(ranges);
  const sig = (c) => sigs[c % sigs.length], range = (c) => rs[c % rs.length];
  const chans = Array.from({ length: Number(channels) }, (_, c) => ({ name: `${sig(c)}${c + 1}`, unit: 'V', min: range(c)[0], max: range(c)[1],
    ...(STEPPED.has(sig(c)) ? { interp: 'hold' } : {}) }));
  const value = (t) => chans.map((_, c) => { const [lo, hi] = range(c); return lo + (hi - lo) * (SIGNALS[sig(c)] ?? SIGNALS.off)(t); });
  return { chans, sigs, value };
}

// A small seeded generator, so a --loss run can be repeated exactly.
export function prng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
