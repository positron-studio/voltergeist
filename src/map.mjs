// The stream map (PROTOCOL.md, "MAP"): what a stream's channels mean, its rate and its sample format.

const FORMATS = ['f32', 'i16', 'i24'];
const NUMERIC = ['min', 'max', 'voct', 'rest'];
const FULL = { i16: 32767, i24: 8388607 };

// null when the map is usable, otherwise a short reason.
export function validateMap(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return 'not an object';
  if (typeof m.name !== 'string' || !m.name) return 'name';
  if (m.kind !== 'samples' && m.kind !== 'events') return 'kind';
  if (!Array.isArray(m.channels) || m.channels.length < 1 || m.channels.length > 255) return 'channels';
  for (const c of m.channels) {
    if (!c || typeof c !== 'object' || typeof c.name !== 'string' || !c.name) return 'channel name';
    for (const k of NUMERIC) if (k in c && !Number.isFinite(c[k])) return `channel ${k}`;
    for (const k of ['node', 'port', 'unit']) if (k in c && typeof c[k] !== 'string') return `channel ${k}`;
    // Safety limits (PROTOCOL.md 6.1): a limit that cannot be read is a reject, never silently dropped.
    if ('clamp' in c && !(Array.isArray(c.clamp) && c.clamp.length === 2 && c.clamp.every(Number.isFinite) && c.clamp[0] <= c.clamp[1])) return 'channel clamp';
    if ('slew' in c && !(Number.isFinite(c.slew) && c.slew > 0)) return 'channel slew';
    // interp (PROTOCOL.md 4.3): "hold" holds, any other string interpolates, so a later value degrades to a ramp.
    if ('interp' in c && typeof c.interp !== 'string') return 'channel interp';
  }
  if (m.kind === 'samples') {
    if (!Number.isFinite(m.rate) || m.rate <= 0) return 'rate';
    if (!FORMATS.includes(m.format)) return 'format';
  }
  return null;
}

// A map object for a samples stream: channels are names or { name, node, port, unit, min, max, voct }.
export function samplesMap({ name, rate, format = 'f32', channels }) {
  const m = { name, kind: 'samples', rate, format, channels: channels.map((c) => (typeof c === 'string' ? { name: c } : c)) };
  const err = validateMap(m);
  if (err) throw new RangeError(`map: ${err}`);
  return m;
}

export function eventsMap({ name, channels }) {
  const m = { name, kind: 'events', channels: channels.map((c) => (typeof c === 'string' ? { name: c } : c)) };
  const err = validateMap(m);
  if (err) throw new RangeError(`map: ${err}`);
  return m;
}

// Integer formats carry -1..1 scaled to full scale; with min and max that span is the channel's range in its unit.
// f32 carries the value in its unit as it is.
export function toUnit(raw, format, ch = {}) {
  if (format === 'f32') return raw;
  const x = Math.max(-1, raw / FULL[format]);
  return Number.isFinite(ch.min) && Number.isFinite(ch.max) ? ch.min + ((x + 1) / 2) * (ch.max - ch.min) : x;
}

export function fromUnit(value, format, ch = {}) {
  if (format === 'f32') return value;
  let x = Number.isFinite(ch.min) && Number.isFinite(ch.max) && ch.max !== ch.min
    ? (2 * (value - ch.min)) / (ch.max - ch.min) - 1 : value;
  x = Math.max(-1, Math.min(1, x));
  return Math.round(x * FULL[format]);
}
