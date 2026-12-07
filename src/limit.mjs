// Safety limits per channel (PROTOCOL.md 6.1), applied by the receiver before any output: move at most `slew` channel
// units per second toward the value, then clamp to [lo, hi]. The receiver's own limits replace the map's.

// One channel's state. clamp [lo, hi] or null, slew units per second or 0 for none. apply(x, now) with now in us.
// prev: a limit this one replaces, whose last output it starts from, so a changed limit never lets a step through.
// start: the receiver's own start value (PROTOCOL.md 6.1), the output before the first sample, so the first one slews from it.
export function channelLimit({ clamp = null, slew = 0, start = null } = {}, prev = null) {
  let y = prev?.last ?? (Number.isFinite(start) ? start : null), t = prev ? prev.at : null;
  return {
    clamp, slew, start,
    get last() { return y; },
    get at() { return t; },
    apply(x, now) {
      // Slew first, clamp last: the clamp is the hard bound even when a changed limit starts outside it.
      if (slew > 0 && y !== null) {
        const step = t === null ? 0 : (slew * Math.max(0, now - t)) / 1e6;
        x = x > y + step ? y + step : x < y - step ? y - step : x;
      }
      if (clamp) x = x < clamp[0] ? clamp[0] : x > clamp[1] ? clamp[1] : x;
      y = x; t = now;
      return x;
    },
  };
}

// '0:0..5@2=0,cutoff:-1..1,2:@10' to [{ ch, clamp, slew, start }]: a channel index or name, a range, an optional @ slew,
// an optional = start value.
export function parseLimits(s) {
  return String(s).split(',').filter(Boolean).map((part) => {
    const m = /^([^:]+):(?:(-?[\d.]+(?:e-?\d+)?)\.\.(-?[\d.]+(?:e-?\d+)?))?(?:@([\d.]+(?:e-?\d+)?))?(?:=(-?[\d.]+(?:e-?\d+)?))?$/.exec(part.trim());
    if (!m || (m[2] === undefined && m[4] === undefined)) throw new RangeError(`--limit entry ${part}: write <channel>:<lo>..<hi>[@<slew per second>][=<start>] or <channel>:@<slew>[=<start>]`);
    const l = { ch: m[1], clamp: m[2] !== undefined ? [Number(m[2]), Number(m[3])] : null, slew: m[4] !== undefined ? Number(m[4]) : 0,
      start: m[5] !== undefined ? Number(m[5]) : null };
    if (l.start !== null && !Number.isFinite(l.start)) throw new RangeError(`--limit ${part}: start is a number`);
    if (l.clamp && !(Number.isFinite(l.clamp[0]) && Number.isFinite(l.clamp[1]) && l.clamp[0] <= l.clamp[1])) throw new RangeError(`--limit ${part}: lo must not be above hi`);
    if (m[4] !== undefined && !(Number.isFinite(l.slew) && l.slew > 0)) throw new RangeError(`--limit ${part}: slew is a number above 0`);
    return l;
  });
}

// The limits a samples stream's channels play under: the receiver's own entry for a channel (by index or name) wins
// whole over the map's clamp and slew. Channels with neither get null and pass unchanged.
// prev: the limits from before, so a re-sent or changed map keeps each channel's last output.
export function limitsFor(map, own = [], prev = []) {
  return map.channels.map((c, i) => {
    const o = own.find((l) => l.ch === String(i) || l.ch === c.name);
    const src = o ?? { clamp: c.clamp ?? null, slew: c.slew ?? 0 };
    return src.clamp || src.slew > 0 ? channelLimit(src, prev[i]) : null;
  });
}
