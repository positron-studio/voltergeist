// Playout (SPEC.md, "Playout"): a sample made at sender clock t plays at t + offset + delay on the receiver's clock.
// read(T) takes T on the SENDER's clock (receiver now - offset - delay) so this file needs no clock of its own.

// Between consecutive samples the value is interpolated linearly. Across a gap (samples lost or not yet here) mode
// 'hold' keeps the last value and 'interpolate' draws a line to the next sample when it is already here.
export function samplePlayout({ mode = 'hold' } = {}) {
  const buf = []; // sorted by seq (extended), each { seq, t, v }
  let playhead = -Infinity;
  const find = (seq) => { let lo = 0, hi = buf.length; while (lo < hi) { const m = (lo + hi) >> 1; if (buf[m].seq < seq) lo = m + 1; else hi = m; } return lo; };
  return {
    // false when the sample is already behind the playhead (late) or a repeat.
    push(seq, t, values) {
      if (t < playhead) return false;
      const i = find(seq);
      if (buf[i] && buf[i].seq === seq) return false;
      buf.splice(i, 0, { seq, t, v: values });
      return true;
    },
    read(T) {
      playhead = Math.max(playhead, T);
      let i = -1;
      for (let j = 0; j < buf.length && buf[j].t <= T; j++) i = j;
      if (i < 0) return { values: null, state: 'empty' };
      if (i > 0) buf.splice(0, i);
      const a = buf[0], b = buf[1];
      if (!b) return { values: a.v, state: a.t === T ? 'ok' : 'hold' };
      const gap = b.seq !== a.seq + 1;
      if (gap && mode === 'hold') return { values: a.v, state: 'gap' };
      const w = (T - a.t) / (b.t - a.t);
      return { values: a.v.map((x, c) => x + (b.v[c] - x) * w), state: gap ? 'gap' : 'ok' };
    },
    get size() { return buf.length; },
    get playhead() { return playhead; },
  };
}

// Events fire in clock order once the playhead passes them; a late event fires on the next read (a lost gate off would
// leave a note stuck), and the receiver counts it late.
export function eventPlayout() {
  let buf = [];
  const seen = new Set();
  return {
    push(seq, t, event) {
      if (seen.has(seq)) return false;
      seen.add(seq);
      if (seen.size > 4096) seen.delete(seen.values().next().value);
      buf.push({ seq, t, event });
      return true;
    },
    due(T) {
      const out = buf.filter((e) => e.t <= T).sort((a, b) => a.t - b.t || a.seq - b.seq);
      if (out.length) buf = buf.filter((e) => e.t > T);
      return out;
    },
    get size() { return buf.length; },
  };
}
