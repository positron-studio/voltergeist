// Runs one behavioural trace (vectors/traces.json, PROTOCOL.md 8.1) through the reference receiver on a virtual clock and
// returns every step's observed output. c/gen-traces.mjs uses it too, so the C runner can be compared on pending traces.
import { decode } from '../src/frame.mjs';
import { createReceiver } from '../src/receiver.mjs';

export const fromHex = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

// make(config) builds the receiver; a test passes a broken one to prove the harness can fail, or the wasm one.
export function runTrace(trace, make = createReceiver) {
  const rx = make({ ...trace.config });
  let last = -Infinity;
  return trace.steps.map((s) => {
    if (s.at < last) throw new Error(`${trace.name}: step at ${s.at} goes back in time`);
    last = s.at;
    if (s.hex !== undefined) {
      if (rx.handleBytes) return rx.handleBytes(fromHex(s.hex), s.at); // a receiver that decodes for itself (src/wasm.mjs)
      const r = decode(fromHex(s.hex));
      return r.ok ? rx.handle(r.frame, s.at) : `reject:${r.error}`;
    }
    if (s.read !== undefined) {
      const r = rx.read('', s.read, s.at);
      return r ? { values: r.values ? Array.from(r.values) : null, state: r.state } : { values: null, state: 'empty' };
    }
    if (s.due !== undefined) {
      return rx.due('', s.due, s.at).map((e) => ({ t: e.t, channel: e.event.channel, kind: e.event.kind, note: e.event.note, value: e.event.value }));
    }
    if (s.probe !== undefined) {
      const st = rx.stream('', s.probe);
      return { samples: st?.playout?.size ?? 0, events: st?.events?.size ?? 0, held: st?.pending.length ?? 0, stale: st?.stale ?? 0 };
    }
    throw new Error(`${trace.name}: a step with nothing to do`);
  });
}

const close = (a, b) => Math.abs(a - b) <= 1e-6;
// null when observed matches expected, else a short description of the first difference.
export function compareStep(expected, observed) {
  if (typeof expected === 'string') return expected === observed ? null : `expected ${expected}, got ${observed}`;
  if (Array.isArray(expected)) {
    if (!Array.isArray(observed) || observed.length !== expected.length) return `expected ${expected.length} events, got ${JSON.stringify(observed)}`;
    for (let i = 0; i < expected.length; i++) {
      const e = expected[i], o = observed[i];
      if (!close(e.t, o.t) || e.channel !== o.channel || e.kind !== o.kind || e.note !== o.note || !close(e.value, o.value)) {
        return `event ${i}: expected ${JSON.stringify(e)}, got ${JSON.stringify(o)}`;
      }
    }
    return null;
  }
  if ('values' in expected) {
    if (expected.state !== observed.state) return `expected state ${expected.state}, got ${observed.state} (${JSON.stringify(observed.values)})`;
    if (expected.values === null || observed.values === null) return expected.values === observed.values ? null : `expected ${JSON.stringify(expected.values)}, got ${JSON.stringify(observed.values)}`;
    if (expected.values.length !== observed.values.length || expected.values.some((x, i) => !close(x, observed.values[i]))) {
      return `expected ${JSON.stringify(expected.values)}, got ${JSON.stringify(observed.values)}`;
    }
    return null;
  }
  for (const k of Object.keys(expected)) if (expected[k] !== observed[k]) return `expected ${k} ${expected[k]}, got ${observed[k]}`;
  return null;
}
