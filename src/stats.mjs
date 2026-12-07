// A receiver's count per stream, for its REPORT (PROTOCOL.md, "REPORT"; RTCP's receiver report, RFC 3550 6.4.1 and A.3, A.8).
// Sequence numbers are u32 and extended past a wrap by picking the cycle nearest the highest seen. The first seq is
// placed in cycle 1, so a frame from just before a wrap that arrives after the first one still sorts before it.

const CYCLE = 2 ** 32, WINDOW = 1 << 16;

export function streamStats() {
  let base = null, highest = null, received = 0, late = 0, lateFired = 0, recovered = 0;
  let expectedPrior = 0, receivedPrior = 0, jitter = 0, lastTransit = null;
  const seen = new Set();
  const extend = (seq) => {
    if (highest === null) return CYCLE + seq;
    const cyc = Math.floor(highest / CYCLE);
    let best = null;
    for (const c of [cyc - 1, cyc, cyc + 1]) {
      const e = c * CYCLE + seq;
      if (e >= 0 && (best === null || Math.abs(e - highest) < Math.abs(best - highest))) best = e;
    }
    return best;
  };
  return {
    // The extended seq when it is new, -1 for a repeat (a redundant copy that was not needed) or anything older than the window.
    add(seq) {
      const e = extend(seq >>> 0);
      if (highest !== null && e <= highest - WINDOW) return -1;
      if (seen.has(e)) return -1;
      seen.add(e); received++;
      if (base === null || e < base) base = e;
      if (highest === null || e > highest) {
        highest = e;
        if (seen.size > 2 * WINDOW) for (const s of seen) if (s <= highest - WINDOW) seen.delete(s);
      }
      return e;
    },
    // A MAP carries the stream's next seq; anything before it that never came is lost (lets events streams count loss).
    advance(nextSeq) {
      if (highest === null) return;
      const e = extend((nextSeq - 1) >>> 0);
      if (e > highest && e - highest < WINDOW) highest = e;
    },
    // RFC 3550 A.8: transit = arrival - clock on any clock; the offset cancels in the difference. Microseconds.
    transit(arrival, clock) {
      const t = arrival - clock;
      if (lastTransit !== null) jitter += (Math.abs(t - lastTransit) - jitter) / 16;
      lastTransit = t;
    },
    countLate(n = 1) { late += n; },
    // Events that arrived late but within the receiver's threshold and were still fired.
    countLateFired(n = 1) { lateFired += n; },
    countRecovered(n = 1) { recovered += n; },
    get expected() { return highest === null ? 0 : highest - base + 1; },
    get received() { return received; },
    get lost() { return highest === null ? 0 : highest - base + 1 - received; },
    get jitter() { return jitter; },
    get late() { return late; },
    get lateFired() { return lateFired; },
    get recovered() { return recovered; },
    get highest() { return highest; },
    // The REPORT body; fraction is lost since the previous report, in 1/256.
    report() {
      const expected = this.expected, ei = expected - expectedPrior, ri = received - receivedPrior, li = ei - ri;
      expectedPrior = expected; receivedPrior = received;
      return { fraction: ei === 0 || li <= 0 ? 0 : Math.min(255, Math.floor((li * 256) / ei)),
        lost: Math.max(-0x80000000, Math.min(0x7fffffff, this.lost)), highest: highest === null ? 0 : highest % CYCLE,
        jitter: Math.min(0xffffffff, Math.round(jitter)), late: late >>> 0, lateFired: lateFired & 0xffff, recovered: recovered >>> 0 };
    },
  };
}
