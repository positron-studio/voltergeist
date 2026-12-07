// The live demo on the home page: a sender and a receiver in one page, two sockets in one relay room. Nothing opens
// before Start. When the relay cannot be reached the page says so; it never draws a simulation in its place.
import { encode, decode, MAP, PING, PONG, CLOCK, SAMPLES } from './src/frame.mjs';
import { samplesMap } from './src/map.mjs';
import { sampleBatcher } from './src/batcher.mjs';
import { clockEstimator, nowUs } from './src/clock.mjs';
import { SIGNALS } from './src/signals.mjs';
import { createReceiver } from './src/receiver.mjs';

const q = new URLSearchParams(location.search);
const RATE = 500, BATCH = 10, DELAY_MS = 150, RUN_MS = Number(q.get('run') || 60) * 1000, CONNECT_MS = 6000;
const triangle = (t) => 1 - Math.abs((t % 1) * 2 - 1);
const SOURCES = [SIGNALS.ramp, SIGNALS.sine, SIGNALS.square, triangle];
const NAMES = ['ramp', 'sine', 'square', 'triangle'];

const $ = (s) => document.querySelector(s);
const go = $('#go'), stateEl = $('#state'), failEl = $('#fail'), relayIn = $('#relay'), roomIn = $('#room-in');
// ?relay and ?room fill the advanced settings, so a link can carry them.
if (q.get('relay')) relayIn.value = q.get('relay');
if (q.get('room')) roomIn.value = q.get('room');
const fills = [...document.querySelectorAll('#bars .fill')], vals = [...document.querySelectorAll('#bars .v')];
const dds = [...document.querySelectorAll('#facts dd')];
let run = null;

// The test hook a headless check reads.
const vg = window.__vg = { state: 'idle', room: null, stats: null, error: null };

function start() {
  const RELAY = (relayIn.value.trim() || 'wss://ws.positron.studio').replace(/\/+$/, '');
  const room = roomIn.value.trim() || `vg-demo-${Math.random().toString(36).slice(2, 10)}`;
  const url = `${RELAY}/room/${encodeURIComponent(room)}/ws`;
  const stream = 1 + Math.floor(Math.random() * 65533);
  const map = samplesMap({ name: 'demo', rate: RATE, channels: NAMES.map((name) => ({ name, min: 0, max: 1 })) });
  const rx = createReceiver({ delay: DELAY_MS * 1000 });
  const est = clockEstimator();
  const timers = [], ages = [];
  const r = { room, stream, open: 0, closed: false, best: null, sent: 0 };
  vg.room = room; vg.state = 'connecting'; vg.error = null;
  const unreachable = `Could not reach the relay at ${RELAY}. Nothing was received, and nothing was simulated in its place. The timing simulation below needs no relay.`;

  const socket = (onmessage) => {
    let ws;
    try { ws = new WebSocket(url); } catch { ws = { readyState: 3, close() {}, send() {} }; queueMicrotask(() => stop(unreachable, true)); return ws; }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { r.open++; if (r.open === 2) begin(); };
    ws.onclose = () => { if (!r.closed) stop(r.open < 2 ? unreachable : 'The relay closed the connection.', true); };
    ws.onerror = () => {};
    ws.onmessage = (m) => { if (typeof m.data !== 'string') onmessage(new Uint8Array(m.data)); };
    return ws;
  };
  const sendOn = (ws, b) => { if (ws.readyState === 1) ws.send(b); };

  // The receiver: answers PINGs, takes MAP, CLOCK and SAMPLES for this page's stream. The relay echoes its own PONGs back.
  const rxWs = socket((u8) => {
    const arrival = nowUs(), d = decode(u8);
    if (!d.ok || d.frame.stream !== stream) return;
    const f = d.frame;
    if (f.type === PING) sendOn(rxWs, encode({ type: PONG, stream, seq: f.seq, clock: nowUs(), t0: f.clock, t1: arrival }));
    else if (f.type === MAP || f.type === CLOCK) rx.handle(f, arrival, '');
    else if (f.type === SAMPLES) {
      rx.handle(f, arrival, '');
      const off = rx.offset('', stream);
      if (off?.how === 'clock') { ages.push((arrival - f.clock - off.value) / 1000); if (ages.length > 500) ages.shift(); }
    }
  });

  // The sender: the relay echoes everything it sends back to it, so it reads only PONGs, which only the receiver writes.
  let pingSeq = 0, clockSeq = 0;
  const batcher = sampleBatcher({ stream, mapId: 1, map, k: BATCH, send: (b) => { r.sent++; sendOn(txWs, b); } });
  const txWs = socket((u8) => {
    const t3 = nowUs(), d = decode(u8);
    if (!d.ok || d.frame.type !== PONG || d.frame.stream !== stream) return;
    const first = !r.best;
    r.best = est.pong(d.frame, t3);
    if (first) sendClock();
  });
  const sendMap = () => sendOn(txWs, encode({ type: MAP, stream, seq: batcher.nextSeq, clock: nowUs(), map: 1, json: map }));
  const sendClock = () => { if (r.best) sendOn(txWs, encode({ type: CLOCK, stream, seq: clockSeq++, clock: nowUs(), offset: r.best.offset, rtt: r.best.rtt })); };

  timers.push(setTimeout(() => { if (r.open < 2) stop(`${unreachable} No answer in ${CONNECT_MS / 1000} s.`, true); }, CONNECT_MS));

  function begin() {
    vg.state = 'running';
    const t0 = nowUs();
    let i = 0;
    sendMap();
    timers.push(
      setInterval(() => {
        const due = Math.floor(((nowUs() - t0) * RATE) / 1e6);
        for (; i <= due; i++) { const t = t0 + (i * 1e6) / RATE, s = (t - t0) / 1e6; batcher.push(SOURCES.map((fn) => fn(s)), t); }
      }, 4),
      setInterval(sendMap, 1000),
      setInterval(() => sendOn(txWs, encode({ type: PING, stream, seq: pingSeq++, clock: nowUs() })), 250),
      setInterval(sendClock, 1000),
      setTimeout(() => stop(`stopped after ${RUN_MS / 1000} s`), RUN_MS),
    );
  }

  let raf = 0;
  const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '-');
  function draw() {
    raf = requestAnimationFrame(draw);
    const s = [...rx.streams()].find((x) => x.id === stream && x.map);
    const st = s?.stats, off = rx.offset('', stream);
    const v = s ? rx.read('', stream, nowUs())?.values : null;
    if (v) v.forEach((x, k) => { const u = Math.min(1, Math.max(0, x)); fills[k].style.transform = `scaleX(${u.toFixed(3)})`; vals[k].textContent = x.toFixed(2); });
    const sorted = ages.slice().sort((a, b) => a - b), p95 = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : NaN;
    const clock = !off ? '-' : off.how === 'clock' ? 'synced' : 'estimating';
    const cells = [st?.received ?? '-', st?.lost ?? '-', st?.late ?? '-', r.best ? fmt(r.best.rtt / 1000) : '-', clock, fmt(p95)];
    cells.forEach((c, k) => { dds[k].textContent = String(c); });
    stateEl.textContent = vg.state === 'running' ? `connected, room ${room}` : vg.state === 'connecting' ? `connecting to ${RELAY}` : vg.state;
    vg.stats = st ? { received: st.received, lost: st.lost, late: st.late, rttMs: r.best ? r.best.rtt / 1000 : null, clock, ageP95: p95, sent: r.sent } : null;
  }
  draw();

  function stop(why = 'stopped', failed = false) {
    if (r.closed) return;
    r.closed = true;
    timers.forEach((t) => { clearInterval(t); clearTimeout(t); });
    cancelAnimationFrame(raf);
    for (const ws of [rxWs, txWs]) try { ws.close(); } catch { /* gone */ }
    vg.state = failed ? 'failed' : why;
    vg.error = failed ? why : null;
    stateEl.textContent = failed ? 'failed, disconnected' : `disconnected, ${why}`;
    if (failed) { failEl.textContent = why; failEl.hidden = false; }
    go.textContent = 'Start again';
    go.dataset.on = 'false';
    run = null;
  }
  return { stop };
}

go.onclick = () => {
  if (run) { run.stop('stopped'); return; }
  failEl.hidden = true;
  failEl.textContent = '';
  go.textContent = 'Stop and disconnect';
  go.dataset.on = 'true';
  run = start();
};
