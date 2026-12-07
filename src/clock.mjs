// Clocks in microseconds, and the NTP style offset estimator (PROTOCOL.md, "Clock").

export const nowUs = () => (performance.timeOrigin + performance.now()) * 1000;

// pong(f, t3): f is a decoded PONG (t0 the ping's clock, t1 the answerer's receive time, f.clock its send time), t3 the
// arrival here. offset = answerer minus this end. From the last `keep` pongs: the fastest third by round trip, and the
// median of their offsets. The single fastest is not used alone: with jitter both ways it is often fast one way only.
export function clockEstimator(keep = 120) {
  const samples = [];
  return {
    pong(f, t3 = nowUs()) {
      const rtt = (t3 - f.t0) - (f.clock - f.t1);
      samples.push({ rtt, offset: ((f.t1 - f.t0) + (f.clock - t3)) / 2 });
      if (samples.length > keep) samples.shift();
      return this.best();
    },
    best() {
      if (!samples.length) return null;
      const fast = samples.slice().sort((a, b) => a.rtt - b.rtt).slice(0, Math.ceil(samples.length / 3));
      const o = fast.map((s) => s.offset).sort((a, b) => a - b), m = o.length >> 1;
      return { offset: o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2, rtt: fast[0].rtt, n: samples.length, used: fast.length };
    },
    reset() { samples.length = 0; },
  };
}
