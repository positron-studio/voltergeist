// Test signals, value in 0..1 at time t seconds. Gate is the events stream's on and off edges at 2 Hz (tools/send.mjs).
export const SIGNALS = {
  ramp: (t) => t % 1,
  sine: (t) => 0.5 + 0.5 * Math.sin(2 * Math.PI * t),
  square: (t) => ((t * 2) % 1 < 0.5 ? 1 : 0),
  off: () => 0,
};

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
