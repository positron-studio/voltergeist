// A receiver: decoded frames in, per stream maps, counts and playout out. Streams are keyed by source (an address, or
// anything the transport gives) and stream id, so two senders using the same id do not mix.
import { SAMPLES, EVENTS, MAP, MIDI, CLOCK, FORMAT_ID, FORMAT_NAME } from './frame.mjs';
import { isSysex } from './midi-encode.mjs';
import { limitsFor } from './limit.mjs';
import { toUnit } from './map.mjs';
import { streamStats } from './stats.mjs';
import { samplePlayout, eventPlayout } from './playout.mjs';

// delay in microseconds. record keeps every sample's delay (arrival minus its clock on the receiver's clock) for a report.
// eventLate: an event up to this many microseconds past its play time still fires (counted late fired); later is dropped.
// sysex: MIDI frames' SysEx messages are dropped and counted unless this is true (SPEC.md 4.4).
// limits: the receiver's own [{ ch, clamp, slew }] (src/limit.mjs), which replace the map's for those channels.
// cap, eventCap: the most samples and events one stream's playout holds (SPEC.md 6.6).
export function createReceiver({ delay = 20000, mode = 'hold', maxPending = 64, record = false, eventLate = 10000, sysex = false,
  limits = [], cap = 16384, eventCap = 4096 } = {}) {
  const sources = new Map();
  const source = (key) => {
    let s = sources.get(key);
    if (!s) sources.set(key, (s = { key, offset: null, streams: new Map() }));
    return s;
  };
  const stream = (src, id) => {
    let st = src.streams.get(id);
    if (!st) {
      st = { id, mapId: null, map: null, stats: streamStats(), playout: null, events: null, pending: [], stale: 0, period: null, ref: null,
        frames: 0, minTransit: Infinity, offset: null, sysexDropped: 0, limits: null, limitsMap: null, limitsSig: null, delays: record ? [] : null, wire: record ? [] : null };
      src.streams.set(id, st);
    }
    return st;
  };
  // offset: add to a sender clock to get this receiver's clock. From CLOCK frames, else the smallest transit seen.
  const offsetOf = (src, st) => {
    if (st.offset !== null) return { value: st.offset, how: 'clock' };
    if (src.offset !== null) return { value: src.offset, how: 'clock' };
    return Number.isFinite(st.minTransit) ? { value: st.minTransit, how: 'transit' } : null;
  };
  const fits = (st, f) => st.map && st.mapId === f.map && (f.type === SAMPLES
    ? st.map.kind === 'samples' && st.map.channels.length === f.channels && FORMAT_ID[st.map.format] === f.format
    : st.map.kind === 'events');
  // Map id 0 (SPEC.md 4.1): no map, so the frame itself says the shape, channels are named by index, the stream by its id.
  const rawShape = (st, f) => {
    const kind = f.type === SAMPLES ? 'samples' : 'events', n = f.type === SAMPLES ? f.channels : 0;
    const format = f.type === SAMPLES ? FORMAT_NAME[f.format] : undefined;
    if (st.mapId === 0 && st.map.kind === kind && st.map.channels.length === n && st.map.format === format) return;
    st.mapId = 0; st.period = null; st.ref = null;
    st.map = { name: String(st.id), kind, format, channels: Array.from({ length: n }, (_, c) => ({ name: String(c) })) };
    st.playout = kind === 'samples' ? samplePlayout({ mode, cap }) : null;
    st.events = kind === 'events' ? eventPlayout({ cap: eventCap }) : null;
  };
  // No map means no rate: a regular frame's sample period is the clock difference of two frames over their seq difference.
  const learnPeriod = (st, f) => {
    if (st.period !== null) return;
    if (!st.ref) { st.ref = { seq: f.seq, clock: f.clock }; return; }
    const ds = (f.seq - st.ref.seq) >>> 0, p = (f.clock - st.ref.clock) / ds;
    if (ds > 0 && ds < 0x80000000 && p > 0) st.period = p;
  };
  const timed = (st, f) => f.type !== SAMPLES || !!f.offsets || f.values.length === 1 || st.period !== null;

  function onSamples(src, st, f, arrival) {
    const k = f.values.length, period = st.mapId === 0 ? st.period : 1e6 / st.map.rate;
    const clocks = f.values.map((_, i) => f.clock + (f.offsets ? f.offsets[i] : i * period));
    const last = clocks[k - 1];
    st.minTransit = Math.min(st.minTransit, arrival - last);
    st.stats.transit(arrival, last);
    const off = offsetOf(src, st);
    for (let i = 0; i < k; i++) {
      const e = st.stats.add((f.seq + i) >>> 0);
      if (e < 0) continue;
      if (i < f.redundant) st.stats.countRecovered();
      const d = arrival - (clocks[i] + off.value);
      if (d > delay) st.stats.countLate();
      if (st.delays && off.how === 'clock') st.delays.push(d);
      st.playout.push(e, clocks[i], f.values[i].map((x, c) => toUnit(x, st.map.format, st.map.channels[c])));
    }
    if (st.wire && off.how === 'clock') st.wire.push(arrival - (last + off.value));
  }

  // EVENTS and MIDI frames: each item numbered from seq, timed at clock + offset, fired by the event playout.
  function onTimed(src, st, f, arrival, items, payload) {
    const last = f.clock + items[items.length - 1].offset;
    st.minTransit = Math.min(st.minTransit, arrival - last);
    st.stats.transit(arrival, last);
    const off = offsetOf(src, st);
    items.forEach((ev, i) => {
      const e = st.stats.add((f.seq + i) >>> 0);
      if (e < 0) return;
      if (i < f.redundant) st.stats.countRecovered();
      const t = f.clock + ev.offset, d = arrival - (t + off.value);
      if (st.delays && off.how === 'clock') st.delays.push(d);
      if (d - delay > eventLate) { st.stats.countLate(); return; }
      if (d > delay) st.stats.countLateFired();
      const p = payload(ev);
      if (p) st.events.push(e, t, p);
    });
  }
  const onEvents = (src, st, f, arrival) => onTimed(src, st, f, arrival, f.events,
    (ev) => ({ ...ev, name: st.map.channels[ev.channel]?.name ?? (st.mapId === 0 ? String(ev.channel) : undefined) }));
  const onMidi = (src, st, f, arrival) => onTimed(src, st, f, arrival, f.messages, (m) => {
    if (isSysex(m.bytes) && !sysex) { st.sysexDropped++; return null; }
    return { midi: m.bytes };
  });

  function apply(src, st, f, arrival) {
    st.frames++;
    if (f.type === SAMPLES) onSamples(src, st, f, arrival); else if (f.type === MIDI) onMidi(src, st, f, arrival); else onEvents(src, st, f, arrival);
  }

  return {
    // Returns 'map', 'data', 'held' (waiting for its map, or with map id 0 for a second frame to time it), 'clock' or 'ignored'.
    handle(f, arrival, key = '') {
      const src = source(key);
      if (f.type === CLOCK) {
        if (f.stream === 0) src.offset = f.offset; else stream(src, f.stream).offset = f.offset;
        return 'clock';
      }
      if (f.type !== SAMPLES && f.type !== EVENTS && f.type !== MAP && f.type !== MIDI) return 'ignored';
      const st = stream(src, f.stream);
      // MIDI frames have no map: the stream is named by its id and the bytes are their own description.
      if (f.type === MIDI) {
        if (st.map?.kind !== 'midi') { st.map = { name: String(st.id), kind: 'midi', channels: [] }; st.mapId = 0; st.playout = null; st.events = eventPlayout({ cap: eventCap }); }
        apply(src, st, f, arrival);
        return 'data';
      }
      if (st.map?.kind === 'midi') return 'ignored';
      if (f.type === MAP) {
        const changed = st.mapId !== f.map || st.map?.kind !== f.json.kind;
        st.map = f.json; st.mapId = f.map;
        if (changed || (!st.playout && !st.events)) {
          st.playout = f.json.kind === 'samples' ? samplePlayout({ mode, cap }) : null;
          st.events = f.json.kind === 'events' ? eventPlayout({ cap: eventCap }) : null;
        }
        st.stats.advance(f.seq);
        const waiting = st.pending; st.pending = [];
        for (const p of waiting) { if (fits(st, p.f)) apply(src, st, p.f, p.arrival); else st.pending.push(p); }
        return 'map';
      }
      if (f.map === 0) {
        rawShape(st, f);
        if (f.type === SAMPLES && !f.offsets) learnPeriod(st, f);
        const waiting = st.pending; st.pending = [];
        for (const p of waiting) { if (p.f.map === 0 && timed(st, p.f)) apply(src, st, p.f, p.arrival); else st.pending.push(p); }
        if (timed(st, f)) { apply(src, st, f, arrival); return 'data'; }
      }
      if (f.map === 0 || !fits(st, f)) {
        st.pending.push({ f, arrival });
        if (st.pending.length > maxPending) { st.pending.shift(); st.stale++; }
        return 'held';
      }
      apply(src, st, f, arrival);
      return 'data';
    },
    // The values a samples stream plays at receiver time now: { values, state, names }.
    read(key, id, now) {
      const src = sources.get(key), st = src?.streams.get(id);
      if (!st?.playout) return null;
      const off = offsetOf(src, st);
      const names = st.map.channels.map((c) => c.name);
      if (!off) return { values: null, state: 'empty', names };
      const r = st.playout.read(now - off.value - delay);
      if (st.limitsMap !== st.map) {
        // The map is re-sent every second: rebuild only when a channel's limits changed, and keep each last output.
        const sig = JSON.stringify(st.map.channels.map((c) => [c.name, c.clamp, c.slew]));
        if (sig !== st.limitsSig) { st.limits = limitsFor(st.map, limits, st.limits ?? []); st.limitsSig = sig; }
        st.limitsMap = st.map;
      }
      const values = r.values && st.limits.some(Boolean) ? r.values.map((x, c) => (st.limits[c] ? st.limits[c].apply(x, now) : x)) : r.values;
      return { ...r, values, names };
    },
    // The events of an events stream due by receiver time now.
    due(key, id, now) {
      const src = sources.get(key), st = src?.streams.get(id);
      if (!st?.events) return [];
      const off = offsetOf(src, st);
      return off ? st.events.due(now - off.value - delay) : [];
    },
    stream(key, id) { return sources.get(key)?.streams.get(id) ?? null; },
    offset(key, id) { const src = sources.get(key), st = src?.streams.get(id); return src && st ? offsetOf(src, st) : null; },
    *streams() { for (const src of sources.values()) for (const st of src.streams.values()) yield { key: src.key, ...st, st }; },
    report(key, id) { return sources.get(key)?.streams.get(id)?.stats.report() ?? null; },
  };
}
