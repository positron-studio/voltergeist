// A browser receiver with no page: joins a socket (tools/bridge.mjs, web/serve.mjs or a relay room), answers clock
// pings, plays each stream a fixed delay after its clock and sends it to a MIDI output. receive.html and the site's
// /try draw it; this file draws nothing.
import { encode, decode, PING, PONG, REPORT, CLOCK, SAMPLES, EVENTS, MAP, GATE, TRIGGER, NOTE_ON, NOTE_OFF } from '../src/frame.mjs';
import { createReceiver } from '../src/receiver.mjs';
import { nowUs } from '../src/clock.mjs';
import { cc14Unit as cc14, cc7, pitchBendUnit as pitchBend, noteOnUnit as noteOn, noteOffUnit as noteOff, to14, to7, sendable } from '../src/midi-encode.mjs';
import { perfMs } from './common.mjs';
import { rtcCarrier } from './rtc.mjs';

const LOOK_MS = 5; // MIDI leaves this far ahead with a timestamp, so it is spaced evenly despite the timer's 4 ms steps
const KEY = ''; // every frame comes down one socket, so streams are keyed by id alone

// onPlay(stream, values, t): every value read out, on the receiver's clock, for a picture of what was played.
export function startListener({ url, carrier = 'websocket', delayMs = 40, mode = 'hold', cap = 500, onPlay = null }) {
  let delay = delayMs;
  const rx = createReceiver({ delay: delay * 1000, mode });
  const conn = { url, state: 'connecting', messages: 0, bytes: 0, rejected: {}, skipped: 0, pings: 0 };
  let out = null, solo = null, ws = null, reportSeq = 0, closed = false;
  const vg = { conn, sent: [], last: {}, counts: {} };

  function emit(target, msgs, ts) {
    if (out) for (const m of msgs) { try { out.send(m, ts); } catch { /* port gone */ } }
    vg.last[target] = msgs.length === 1 ? msgs[0] : msgs;
    vg.counts[target] = (vg.counts[target] ?? 0) + 1;
    vg.sent.push({ target, msgs, at: performance.now() });
    if (vg.sent.length > 2000) vg.sent.splice(0, 500);
  }

  // Per channel MIDI target. A channel named cc<n> or bend (a MIDI input on the sender) goes back to the same controller.
  const cfgs = new Map();
  function defaults(c, i) {
    const m = /^cc(\d+)$/.exec(c.name), n = Number.isInteger(c.midi?.cc) ? c.midi.cc : m ? Number(m[1]) : null;
    if (c.name === 'bend' || c.midi?.bend) return { mode: 'bend', cc: 0 };
    if (n !== null && n < 128) return { mode: n < 32 && c.midi?.bits !== 7 ? 'cc14' : 'cc7', cc: n };
    return i < 31 ? { mode: 'cc14', cc: i + 1 } : { mode: 'off', cc: 0 };
  }
  const cfgOf = (id, c, i) => {
    const k = `${id}/${c.name}`;
    if (!cfgs.has(k)) cfgs.set(k, { k, ch: 0, note: 60, lastQ: null, x: null, value: null, ...defaults(c, i) });
    return cfgs.get(k);
  };
  // No min and max reads as -1..1, as src/midi.mjs does.
  const norm = (v, c) => {
    const x = Number.isFinite(c.min) && Number.isFinite(c.max) && c.max !== c.min ? (v - c.min) / (c.max - c.min) : (v + 1) / 2;
    return x > 1 ? 1 : x > 0 ? x : 0;
  };

  function playSamples(s, r, t) {
    onPlay?.(s, r.values, t);
    s.map.channels.forEach((c, i) => {
      const g = cfgOf(s.id, c, i), x = norm(r.values[i], c);
      g.x = x; g.value = r.values[i];
      if (g.mode === 'off' || (solo && solo !== g.k)) return;
      const qv = g.mode === 'cc7' ? to7(x) : to14(x);
      if (qv === g.lastQ) return; // changes only
      g.lastQ = qv;
      const msgs = g.mode === 'cc14' ? cc14(g.ch, g.cc, x) : g.mode === 'cc7' ? [cc7(g.ch, g.cc, x)] : [pitchBend(g.ch, x)];
      emit(`${s.map.name}/${c.name}`, msgs, perfMs(t) + LOOK_MS);
    });
  }

  const lastEvents = new Map();
  function playEvent(s, e, t) {
    const c = s.map.channels[e.channel] ?? { name: String(e.channel) }, g = cfgOf(s.id, c, e.channel);
    const off = rx.offset(KEY, s.id), ts = perfMs(t + (off?.value ?? 0) + delay * 1000) + LOOK_MS, name = `${s.map.name}/${c.name}`;
    if (e.kind === NOTE_ON) emit(name, [noteOn(g.ch, e.note, e.value)], ts);
    else if (e.kind === NOTE_OFF) emit(name, [noteOff(g.ch, e.note, e.value)], ts);
    else if (e.kind === GATE) emit(name, [e.value ? noteOn(g.ch, g.note, Math.min(1, Math.abs(e.value))) : noteOff(g.ch, g.note)], ts);
    else if (e.kind === TRIGGER) { emit(name, [noteOn(g.ch, g.note, Math.min(1, Math.abs(e.value)))], ts); emit(name, [noteOff(g.ch, g.note)], ts + 10); }
    else return;
    const kind = { [GATE]: 'gate', [TRIGGER]: 'trigger', [NOTE_ON]: 'note on', [NOTE_OFF]: 'note off' }[e.kind];
    lastEvents.set(name, `${kind}${e.kind >= NOTE_ON ? ` ${e.note}` : ''} ${e.value.toFixed(2)}`);
  }

  // Reads every 1/cap seconds of receiver time since the last tick, so a 4 ms timer still gives up to cap values a second.
  const nextRead = new Map();
  function tick() {
    const now = nowUs();
    for (const s of rx.streams()) {
      if (!s.map) continue;
      if (s.map.kind === 'samples') {
        const step = 1e6 / cap;
        let t = nextRead.get(s.id) ?? now;
        if (now - t > 100000) t = now; // after a stall, do not replay the past
        for (; t <= now; t += step) { const r = rx.read(KEY, s.id, t); if (r?.values) playSamples(s, r, t); }
        nextRead.set(s.id, t);
      } else for (const { t, event } of rx.due(KEY, s.id, now)) playEvent(s, event, t);
    }
  }

  // WebRTC through a relay (not this page's own server): the room carries the handshake, then frames come peer to peer.
  const wantRtc = carrier === 'webrtc' && !url.includes(`//${location.host}/`);
  let rtc = null;
  const via = () => (rtc?.open ? 'WebRTC' : 'WebSocket');

  function connect() {
    if (closed) return;
    conn.state = 'connecting';
    ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    rtc?.close();
    rtc = wantRtc ? rtcCarrier({ ws, role: 'answer', onFrame: incoming }) : null;
    ws.onopen = () => { conn.state = 'open'; rtc?.hello(); };
    ws.onclose = () => { if (closed) return; conn.state = 'closed, retrying'; setTimeout(connect, 1000); };
    ws.onmessage = (m) => { if (typeof m.data === 'string') rtc?.onSignal(m.data); else incoming(m.data); };
  }
  function incoming(data) {
    const arrival = nowUs(), u8 = new Uint8Array(data);
    conn.messages++; conn.bytes += u8.length;
    const r = decode(u8);
    if (!r.ok) { conn.rejected[r.error] = (conn.rejected[r.error] ?? 0) + 1; return; }
    const f = r.frame;
    if (f.unknown) { conn.skipped++; return; }
    // A relay echoes this page's own PONG and REPORT back to it; only PING, CLOCK and data are for a receiver.
    if (f.type === PING) { conn.pings++; send(encode({ type: PONG, stream: f.stream, seq: f.seq, clock: nowUs(), t0: f.clock, t1: arrival })); }
    else if (f.type === CLOCK || f.type === MAP) rx.handle(f, arrival, KEY);
    else if (f.type === SAMPLES || f.type === EVENTS) { rx.handle(f, arrival, KEY); age(f, arrival); }
  }
  const send = (b) => { if (rtc?.open) rtc.send(b); else if (ws?.readyState === 1) ws.send(b); };

  // How old a frame's first sample or event is when it arrives, on the shared clock: the delay has to cover the worst of it.
  const ages = new Map();
  function age(f, arrival) {
    const off = rx.offset(KEY, f.stream);
    if (off?.how !== 'clock') return;
    let a = ages.get(f.stream);
    if (!a) ages.set(f.stream, (a = []));
    a.push((arrival - f.clock - off.value) / 1000);
    if (a.length > 1000) a.shift();
  }
  const ageStats = (id) => {
    const a = (ages.get(id) ?? []).slice().sort((x, y) => x - y);
    return a.length ? { p50: a[a.length >> 1], p95: a[Math.floor(a.length * 0.95)], max: a[a.length - 1], n: a.length } : null;
  };

  function reportAll() {
    for (const s of rx.streams()) if (s.frames) send(encode({ type: REPORT, stream: s.id, seq: reportSeq++, clock: nowUs(), ...rx.report(KEY, s.id) }));
  }

  const streams = () => [...rx.streams()].filter((s) => s.map).map((s) => {
    const off = rx.offset(KEY, s.id);
    return { id: s.id, name: s.map.name, kind: s.map.kind, rate: s.map.rate, format: s.map.format, map: s.map, mapId: s.mapId, frames: s.frames, held: s.pending.length,
      stats: { received: s.stats.received, lost: s.stats.lost, late: s.stats.late, lateFired: s.stats.lateFired, recovered: s.stats.recovered, jitterMs: s.stats.jitter / 1000 },
      offset: off ? { ms: off.value / 1000, how: off.how } : null, ageMs: ageStats(s.id),
      channels: s.map.channels.map((c, i) => { const g = cfgOf(s.id, c, i); return { name: c.name, value: g.value, x: g.x, mode: g.mode, cc: g.cc, ch: g.ch, cfg: g, last: lastEvents.get(`${s.map.name}/${c.name}`) }; }) };
  });

  connect();
  const timers = [setInterval(tick, 2), setInterval(reportAll, 500)];
  return {
    vg, conn, streams, cfgs,
    get carrier() { return via(); },
    get carrierSays() { return rtc && !rtc.open ? `WebSocket (WebRTC ${rtc.st.state})` : via(); },
    get rtc() { return rtc ? { ...rtc.st } : null; },
    get delayMs() { return delay; },
    setDelay(ms) { delay = ms; rx.setDelay(ms * 1000); },
    get cap() { return cap; },
    setCap(v) { if (v > 0) cap = v; },
    get output() { return out; },
    // the Circuit is never sent to (sendable() in src/midi-encode.mjs)
    setOutput(p) { out = p && sendable(p) ? p : null; for (const g of cfgs.values()) g.lastQ = null; },
    // Learn sends only this channel, at once, so a host's MIDI learn picks up this one and no other.
    get solo() { return solo; },
    learn(k) { solo = k; if (k && cfgs.has(k)) cfgs.get(k).lastQ = null; },
    panic() { for (let ch = 0; ch < 16; ch++) emit('panic', [[0xb0 | ch, 123, 0]], 0); },
    stop() { closed = true; timers.forEach(clearInterval); rtc?.close(); ws?.close(); conn.state = 'stopped'; },
  };
}
