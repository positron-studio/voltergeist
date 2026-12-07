// OSC 1.0 out (https://opensoundcontrol.stanford.edu/spec-1_0.html): big endian, strings NUL terminated and padded to 4.
// Part of the kit, not of the wire format: a receiver plays out on its clock and hands values to any OSC host.

const te = new TextEncoder();
const pad4 = (n) => (n + 3) & ~3;

function oscString(s) {
  const b = te.encode(s), out = new Uint8Array(pad4(b.length + 1));
  out.set(b);
  return out;
}

// types without the comma: i int32, f float32, d float64, s string, b blob, T and F carry no bytes.
export function oscMessage(address, types, args) {
  const parts = [oscString(address), oscString(',' + types)];
  for (let i = 0; i < types.length; i++) {
    const t = types[i], a = args[i];
    if (t === 'i' || t === 'f') {
      const b = new Uint8Array(4), v = new DataView(b.buffer);
      if (t === 'i') v.setInt32(0, a, false); else v.setFloat32(0, a, false);
      parts.push(b);
    } else if (t === 'd') { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, a, false); parts.push(b); }
    else if (t === 's') parts.push(oscString(a));
    else if (t === 'b') {
      const b = new Uint8Array(4 + pad4(a.length));
      new DataView(b.buffer).setInt32(0, a.length, false); b.set(a, 4); parts.push(b);
    } else if (t !== 'T' && t !== 'F') throw new RangeError(`OSC type ${t}`);
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// A name as one OSC address part: the characters OSC reserves become '_'.
export const oscName = (s) => String(s).replace(/[\s#*,/?[\]{}]/g, '_') || '_';

// Values at a reduced rate per address (default 200 Hz), the latest value, sent only when it changed; events at once.
// steady (Hz) instead sends every address's current value every 1 / steady seconds, changed or not.
export function oscOut({ send, rate = 200, steady = 0 }) {
  const period = 1e6 / (steady > 0 ? steady : rate), slots = new Map();
  return {
    value(address, x) {
      const s = slots.get(address);
      if (s) s.next = x; else slots.set(address, { next: x, sent: undefined, at: -Infinity });
    },
    tick(now) {
      for (const [address, s] of slots) {
        if ((!steady && s.next === s.sent) || now - s.at < period) continue;
        send(oscMessage(address, 'f', [s.next]));
        // Steady keeps its phase, so ticks that land late do not stretch every period (100 Hz read 91.6 Hz in oscdump).
        s.sent = s.next; s.at = steady && now - s.at < 2 * period ? s.at + period : now;
      }
    },
    event(address, types, args) { send(oscMessage(address, types, args)); },
  };
}
