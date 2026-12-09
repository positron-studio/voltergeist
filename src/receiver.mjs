// A receiver: decoded frames in, per stream maps, counts and playout out. Streams are keyed by source (an address, or
// anything the transport gives) and stream id, so two senders using the same id do not mix.
import { SAMPLES, EVENTS, MAP, MIDI, CLOCK, FORMAT_ID, FORMAT_NAME, GATE, NOTE_ON, NOTE_OFF } from './frame.mjs';
import { isSysex } from './midi-encode.mjs';
import { limitsFor } from './limit.mjs';
import { toUnit } from './map.mjs';
import { streamStats } from './stats.mjs';
import { samplePlayout, eventPlayout } from './playout.mjs';

// delay in microseconds. record keeps every sample's delay (arrival minus its clock on the receiver's clock) for a report.
// eventLate: an event up to this many microseconds past its play time still fires (counted late fired); later is dropped.
// sysex: MIDI frames' SysEx messages are dropped and counted unless this is true (PROTOCOL.md 4.4).
// limits: the receiver's own [{ ch, clamp, slew, start }] (src/limit.mjs), which replace the map's for those channels.
// cap, eventCap: the most samples and events one stream's playout holds (PROTOCOL.md 6.6).
// closeOnLoss: when loss is detected on an events stream, close the gates and end the notes it holds open (PROTOCOL.md 6.4).
// stale: microseconds of silence after which a stream is stale: outputs fall back, open gates and notes close, and the
// next frame starts the stream afresh (PROTOCOL.md 6.3). forget: the longer silence after which the stream is dropped whole.
// fallback: what a samples channel does once stale, 'hold', 'rest' (the map's rest value, else hold) or a number;
// fallbacks: [{ ch, to, after }] per channel by index or name, after in microseconds (default stale).
// restartBack: a MAP whose clock is this far behind the newest clock of the stream starts it afresh (PROTOCOL.md 4.3).
// offsetSlew: microseconds per second a CLOCK correction moves the offset, 0 to apply it at once; a change larger than
// offsetStep applies at once (PROTOCOL.md 6.5). clockSane: microseconds a CLOCK offset may differ from the smallest transit.
export function createReceiver({ delay = 20000, mode = 'hold', maxPending = 64, record = false, eventLate = 10000, sysex = false,
  limits = [], cap = 16384, eventCap = 4096, closeOnLoss = true, stale = 3e6, forget = 60e6, fallback = 'hold', fallbacks = [],
  restartBack = 1e6, offsetSlew = 1000, offsetStep = 1e5, clockSane = 1e7 } = {}) {
  const sources = new Map();
  const source = (key) => {
    let s = sources.get(key);
    if (!s) sources.set(key, (s = { key, offset: null, streams: new Map() }));
    return s;
  };
  const fresh = (id) => ({ id, mapId: null, map: null, mapClock: -Infinity, latest: -Infinity, stats: streamStats(), playout: null, events: null,
    pending: [], stale: 0, period: null, ref: null, frames: 0, minTransit: Infinity, offset: null, off: null, sysexDropped: 0, limits: null,
    limitsMap: null, limitsSig: null, delays: record ? [] : null, wire: record ? [] : null, last: null, wentStale: false, restarts: 0,
    lastRaw: null, gaps: [], marks: [], open: new Map() });
  const stream = (src, id) => {
    let st = src.streams.get(id);
    if (!st) src.streams.set(id, (st = fresh(id)));
    return st;
  };
  // offset: add to a sender clock to get this receiver's clock. From CLOCK frames, else the smallest transit seen.
  const offsetOf = (src, st) => {
    if (st.offset !== null) return { value: st.offset, how: 'clock' };
    if (src.offset !== null) return { value: src.offset, how: 'clock' };
    return Number.isFinite(st.minTransit) ? { value: st.minTransit, how: 'transit' } : null;
  };
  // The offset the stream plays by at receiver time now (PROTOCOL.md 6.5): a CLOCK correction moves it at most offsetSlew
  // per second, unless it is larger than offsetStep. The first CLOCK and the transit guess apply at once.
  const offNow = (src, st, now) => {
    const want = offsetOf(src, st);
    if (!want) return null;
    const o = st.off;
    if (!o || o.how !== want.how || want.how !== 'clock' || offsetSlew <= 0 || Math.abs(want.value - o.value) > offsetStep) {
      st.off = { value: want.value, how: want.how, at: Math.max(now, o?.at ?? -Infinity) };
    } else if (now > o.at) {
      const max = (offsetSlew * (now - o.at)) / 1e6, d = want.value - o.value;
      o.value += d > max ? max : d < -max ? -max : d;
      o.at = now;
    }
    return st.off;
  };
  const playouts = (st, kind) => {
    st.playout = kind === 'samples' ? samplePlayout({ mode, cap, interp: st.map.channels.map((c) => c.interp === 'hold') }) : null;
    st.events = kind === 'events' || kind === 'midi' ? eventPlayout({ cap: eventCap }) : null;
    st.lastRaw = null;
  };
  const fits = (st, f) => st.map && st.mapId === f.map && (f.type === SAMPLES
    ? st.map.kind === 'samples' && st.map.channels.length === f.channels && FORMAT_ID[st.map.format] === f.format
    : st.map.kind === 'events');
  // Map id 0 (PROTOCOL.md 4.1): no map, so the frame itself says the shape, channels are named by index, the stream by its id.
  const rawShape = (st, f) => {
    const kind = f.type === SAMPLES ? 'samples' : 'events', n = f.type === SAMPLES ? f.channels : 0;
    const format = f.type === SAMPLES ? FORMAT_NAME[f.format] : undefined;
    if (st.mapId === 0 && st.map.kind === kind && st.map.channels.length === n && st.map.format === format) return;
    st.mapId = 0; st.period = null; st.ref = null;
    st.map = { name: String(st.id), kind, format, channels: Array.from({ length: n }, (_, c) => ({ name: String(c) })) };
    playouts(st, kind);
  };
  // No map means no rate: a regular frame's sample period is the clock difference of two frames over their seq
  // difference. Deprecated (PROTOCOL.md 4.1): a sender of regular frames sends a MAP or sets I.
  const learnPeriod = (st, f) => {
    if (st.period !== null) return;
    if (!st.ref) { st.ref = { seq: f.seq, clock: f.clock }; return; }
    const ds = (f.seq - st.ref.seq) >>> 0, p = (f.clock - st.ref.clock) / ds;
    if (ds > 0 && ds < 0x80000000 && p > 0) st.period = p;
  };
  const timed = (st, f) => f.type !== SAMPLES || !!f.offsets || f.values.length === 1 || st.period !== null;

  // Lost state (PROTOCOL.md 6.4): a gate off or note off for every gate and note the stream fired open, at sender clock t.
  const closes = (st, t) => {
    const out = [...st.open.values()].sort((a, b) => a.channel - b.channel || a.kind - b.kind || a.note - b.note).map((o) => ({
      seq: null, t, event: { channel: o.channel, kind: o.kind === GATE ? GATE : NOTE_OFF, note: o.note, value: 0, lost: true,
        name: st.map?.channels[o.channel]?.name ?? String(o.channel) } }));
    st.open.clear();
    return out;
  };
  const track = (st, ev) => {
    if (ev.kind === GATE) { const k = `${ev.channel}:g`; if (ev.value !== 0) st.open.set(k, { channel: ev.channel, kind: GATE, note: 0 }); else st.open.delete(k); }
    else if (ev.kind === NOTE_ON) st.open.set(`${ev.channel}:n${ev.note}`, { channel: ev.channel, kind: NOTE_ON, note: ev.note });
    else if (ev.kind === NOTE_OFF) st.open.delete(`${ev.channel}:n${ev.note}`);
  };
  // A loss of state noticed at receiver time now: open gates and notes close at the stream's play time of now.
  const markLoss = (src, st, now) => {
    if (!closeOnLoss || st.map?.kind !== 'events') return;
    const off = offNow(src, st, now);
    if (off) st.marks.push(now - off.value - delay);
  };
  // Starts a stream afresh (PROTOCOL.md 4.3, 6.3): sequence numbers, buffers, held frames and the period go; the map, the
  // limits (each channel's last output), the open gates and notes and the last values played stay, so an output slews
  // on from where it is and what is open can still be closed.
  const restart = (st) => {
    st.stats = streamStats(); st.pending = []; st.period = null; st.ref = null; st.gaps = []; st.minTransit = Infinity;
    st.latest = -Infinity; st.mapClock = -Infinity; st.restarts++;
    const keep = st.lastRaw;
    if (st.map) playouts(st, st.map.kind);
    st.lastRaw = keep;
  };
  // A seq gap on an events stream (PROTOCOL.md 6.4): the missing range is lost unless a copy arrives before the playhead
  // reaches `at`, the clock of what showed the gap.
  const gap = (st, lo, hi, at) => {
    if (!closeOnLoss || hi < lo) return;
    st.gaps.push({ lo, hi, at });
    if (st.gaps.length > 64) st.gaps.shift();
  };
  const filled = (st, e) => {
    const i = st.gaps.findIndex((g) => e >= g.lo && e <= g.hi);
    if (i < 0) return;
    const g = st.gaps[i], parts = [];
    if (e > g.lo) parts.push({ lo: g.lo, hi: e - 1, at: g.at });
    if (e < g.hi) parts.push({ lo: e + 1, hi: g.hi, at: g.at });
    st.gaps.splice(i, 1, ...parts);
  };

  function onSamples(src, st, f, arrival) {
    const k = f.values.length, period = st.mapId === 0 ? st.period : 1e6 / st.map.rate;
    const clocks = f.values.map((_, i) => f.clock + (f.offsets ? f.offsets[i] : i * period));
    const last = clocks[k - 1];
    st.latest = Math.max(st.latest, last);
    st.minTransit = Math.min(st.minTransit, arrival - last);
    st.lastTransit = src.lastTransit = arrival - last;
    st.stats.transit(arrival, last);
    const off = offNow(src, st, arrival);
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
    st.latest = Math.max(st.latest, last);
    st.minTransit = Math.min(st.minTransit, arrival - last);
    st.lastTransit = src.lastTransit = arrival - last;
    st.stats.transit(arrival, last);
    const off = offNow(src, st, arrival);
    items.forEach((ev, i) => {
      const before = st.stats.highest, e = st.stats.add((f.seq + i) >>> 0);
      if (e < 0) return;
      const t = f.clock + ev.offset;
      if (before !== null && e > before + 1) gap(st, before + 1, e - 1, t); else if (before !== null && e < before) filled(st, e);
      if (i < f.redundant) st.stats.countRecovered();
      const d = arrival - (t + off.value);
      if (st.delays && off.how === 'clock') st.delays.push(d);
      if (d - delay > eventLate) {
        // A gate or note event dropped for lateness is lost state too (PROTOCOL.md 6.4).
        st.stats.countLate();
        if (closeOnLoss && f.type === EVENTS && ev.kind >= GATE && ev.kind <= NOTE_OFF && ev.kind !== 2) st.marks.push(t);
        return;
      }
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

  function onMap(src, st, f, arrival) {
    // PROTOCOL.md 4.3: a MAP much older than the stream's newest clock is a restarted sender; one older than the current
    // MAP is a delayed copy and is ignored.
    if (st.latest > -Infinity && f.clock < st.latest - restartBack) { markLoss(src, st, arrival); restart(st); }
    else if (f.clock < st.mapClock) return 'ignored';
    const old = st.map;
    // A change that keeps the shape (kind, channel count, format) keeps the buffered samples and events.
    const same = old && old.kind === f.json.kind && (f.json.kind !== 'samples'
      || (old.channels.length === f.json.channels.length && old.format === f.json.format));
    st.map = f.json; st.mapId = f.map; st.mapClock = f.clock; st.latest = Math.max(st.latest, f.clock);
    if (!same || (!st.playout && !st.events)) playouts(st, f.json.kind);
    else if (st.playout) st.playout.interp = f.json.channels.map((c) => c.interp === 'hold');
    const before = st.stats.highest;
    st.stats.advance(f.seq);
    if (st.events && before !== null && st.stats.highest > before) gap(st, before + 1, st.stats.highest, f.clock);
    const waiting = st.pending; st.pending = [];
    for (const p of waiting) { if (fits(st, p.f)) apply(src, st, p.f, p.arrival); else st.pending.push(p); }
    return 'map';
  }

  function onData(src, st, f, arrival) {
    // MIDI frames have no map: the stream is named by its id and the bytes are their own description.
    if (f.type === MIDI) {
      if (st.map?.kind !== 'midi') { st.map = { name: String(st.id), kind: 'midi', channels: [] }; st.mapId = 0; playouts(st, 'midi'); }
      apply(src, st, f, arrival);
      return 'data';
    }
    if (st.map?.kind === 'midi') return 'ignored';
    if (f.type === MAP) return onMap(src, st, f, arrival);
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
  }

  // A stream silent for `forget` is dropped; one silent for `stale` closes its open state, once (PROTOCOL.md 6.3).
  const alive = (src, st, now) => {
    if (st.last === null) return true;
    if (now - st.last >= forget) { src.streams.delete(st.id); return false; }
    if (now - st.last >= stale && !st.wentStale) { st.wentStale = true; markLoss(src, st, st.last + stale); }
    return true;
  };
  const fallbackOf = (st) => st.map.channels.map((c, i) => {
    const o = fallbacks.find((x) => String(x.ch) === String(i) || x.ch === c.name);
    return { to: o?.to ?? fallback, after: o?.after ?? stale };
  });

  return {
    // Returns 'map', 'data', 'held' (waiting for its map, or with map id 0 for a second frame to time it), 'clock' or
    // 'ignored' (a type this receiver does not play, or a MAP older than the current one).
    handle(f, arrival, key = '') {
      const src = source(key);
      if (f.type === CLOCK) {
        // The offset is measured against whichever receiver answered the PING; in a room with two receivers on different
        // clock bases it can be years off for this one. One further than clockSane from the last frame's transit is ignored.
        const t = f.stream === 0 ? src.lastTransit : src.streams.get(f.stream)?.lastTransit;
        if (Number.isFinite(t) && Math.abs(f.offset - t) > clockSane) return 'ignored';
        if (f.stream === 0) src.offset = f.offset; else stream(src, f.stream).offset = f.offset;
        return 'clock';
      }
      if (f.type !== SAMPLES && f.type !== EVENTS && f.type !== MAP && f.type !== MIDI) return 'ignored';
      let st = stream(src, f.stream);
      if (st.last !== null) {
        if (!alive(src, st, arrival)) st = stream(src, f.stream);
        else if (arrival - st.last >= stale) restart(st);
      }
      st.last = arrival; st.wentStale = false;
      return onData(src, st, f, arrival);
    },
    // The values a samples stream plays at receiver time now: { values, state, names }. state is 'ok', 'hold', 'gap',
    // 'empty' or 'stale' (silent past the stale timeout; each channel then plays its fallback).
    read(key, id, now) {
      const src = sources.get(key), st = src?.streams.get(id);
      if (!st?.playout || !alive(src, st, now)) return null;
      const off = offNow(src, st, now);
      const names = st.map.channels.map((c) => c.name);
      if (!off) return { values: null, state: 'empty', names };
      let r = st.playout.read(now - off.value - delay);
      // After a restart the buffer is empty: the output holds the last values played until a new sample plays.
      if (!r.values && st.lastRaw) r = { values: st.lastRaw, state: 'hold' };
      if (r.values) st.lastRaw = r.values;
      let values = r.values;
      const silent = st.last === null ? 0 : now - st.last;
      if (values && silent > 0) {
        const fb = fallbackOf(st);
        values = values.map((x, c) => {
          const to = fb[c].to;
          if (silent < fb[c].after || to === 'hold') return x;
          if (to === 'rest') return Number.isFinite(st.map.channels[c].rest) ? st.map.channels[c].rest : x;
          return Number.isFinite(to) ? to : x;
        });
      }
      if (st.limitsMap !== st.map) {
        // The map is re-sent every second: rebuild only when a channel's limits changed, and keep each last output.
        const sig = JSON.stringify(st.map.channels.map((c) => [c.name, c.clamp, c.slew]));
        if (sig !== st.limitsSig) { st.limits = limitsFor(st.map, limits, st.limits ?? []); st.limitsSig = sig; }
        st.limitsMap = st.map;
      }
      values = values && st.limits.some(Boolean) ? values.map((x, c) => (st.limits[c] ? st.limits[c].apply(x, now) : x)) : values;
      return { ...r, state: silent >= stale ? 'stale' : r.state, values, names };
    },
    // The events of an events stream due by receiver time now. With closeOnLoss, a gate off (value 0) or note off for
    // every gate and note held open goes in at the time loss was detected, with lost: true and seq null.
    due(key, id, now) {
      const src = sources.get(key), st = src?.streams.get(id);
      if (!st?.events || !alive(src, st, now)) return [];
      const off = offNow(src, st, now);
      if (!off) return [];
      const T = now - off.value - delay;
      const out = st.events.due(T);
      if (!closeOnLoss || st.map?.kind !== 'events') return out;
      // A mark ahead of the playhead (after a clock step back, PROTOCOL.md 6.5) waits for it.
      const marks = st.marks.filter((t) => t <= T);
      st.marks = st.marks.filter((t) => t > T);
      st.gaps = st.gaps.filter((g) => (g.at <= T ? (marks.push(g.at), false) : true));
      marks.sort((a, b) => a - b);
      const res = [];
      let m = 0;
      for (const e of out) {
        while (m < marks.length && marks[m] <= e.t) res.push(...closes(st, marks[m++]));
        track(st, e.event);
        res.push(e);
      }
      while (m < marks.length) res.push(...closes(st, marks[m++]));
      return res;
    },
    stream(key, id) { return sources.get(key)?.streams.get(id) ?? null; },
    offset(key, id) { const src = sources.get(key), st = src?.streams.get(id); return src && st ? st.off ?? offsetOf(src, st) : null; },
    *streams() { for (const src of sources.values()) for (const st of src.streams.values()) yield { key: src.key, ...st, st }; },
    report(key, id) { return sources.get(key)?.streams.get(id)?.stats.report() ?? null; },
    // A new playout delay in microseconds, from the next read on: a page's delay slider moves it without losing the streams.
    setDelay(us) { if (!(us >= 0)) throw new Error(`setDelay: ${us} is not a delay in microseconds`); delay = us; },
    get delay() { return delay; },
  };
}
