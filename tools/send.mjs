// node tools/send.mjs [--to 127.0.0.1:9100] [--rate 1000] [--channels 4] [--batch 10] [--redundant [r]] [--loss pct]
//   [--signals ramp,sine,square] [--gate] [--format f32|i16|i24] [--irregular] [--name test] [--stream id]
//   [--seconds 0] [--seed 1] [--quiet] [--json] [--ttl 1]
// A UDP sender of test signals. Pings the receiver for the clock, sends CLOCK, prints the receiver's REPORTs.
// --loss drops that per cent of data frames before they leave (for testing); --gate adds an events stream (stream + 1).
// --redundant without a number repeats a whole batch. Without --stream the id is random (PROTOCOL.md 2); events go twice.
// --to a multicast group (224.0.0.0 to 239.255.255.255) reaches every receiver that joined it (receive --group). Each
// receiver that answers PING keeps its own clock estimate here and gets its own CLOCK (PROTOCOL.md 6.5). --ttl: hops.
// A relay's clash HELLO (role 4) for one of its ids makes it pick new random ids and send its maps again.
import dgram from 'node:dgram';
import { parseArgs, hostPort, ms } from './args.mjs';
import { encode, decode, MAP, PING, PONG, CLOCK, REPORT, GATE, samplesMap, eventsMap, sampleBatcher, eventSender,
  clockEstimator, nowUs, SIGNALS, prng, isClash, pickStreamId } from '../src/index.mjs';

const o = parseArgs(process.argv.slice(2), { to: '127.0.0.1:9100', rate: 1000, channels: 4, batch: 10, redundant: 0,
  loss: 0, signals: 'ramp,sine,square', gate: false, format: 'f32', irregular: false, name: 'test', stream: 0,
  seconds: 0, seed: 1, quiet: false, json: false, ttl: 1, 'map-every': 1, 'ping-every': 250 }, import.meta.url);
if (o.redundant === true) o.redundant = o.batch;
const { host, port } = hostPort(o.to);
const sigs = String(o.signals).split(',');
const chans = Array.from({ length: o.channels }, (_, i) => ({ name: `${sigs[i % sigs.length]}${i + 1}`, unit: 'V', min: 0, max: 1, ...(sigs[i % sigs.length] === 'square' ? { interp: 'hold' } : {}) }));
const map = samplesMap({ name: o.name, rate: o.rate, format: o.format, channels: chans });
const gateMap = eventsMap({ name: o.name, channels: ['gate'] });
let STREAM = o.stream || 1 + Math.floor(Math.random() * 65534), GATE_STREAM = STREAM + 1;
const clashes = [];   // { from, to } per clash HELLO acted on
const rnd = prng(o.seed), sock = dgram.createSocket('udp4');
const count = { frames: 0, dropped: 0, samples: 0, events: 0, bytes: 0 };
// Each receiver that answered PING, by address: its own estimator, best offset and REPORTs. The first is the one printed
// as `clock` and `report`, as before, when there is only one.
const peers = new Map();
const first = () => peers.values().next().value;
const multicast = /^2(2[4-9]|3\d)\./.test(host);
let mapSeq = 0, pingSeq = 0, clockSeq = 0;

const out = (bytes) => { count.bytes += bytes.length; sock.send(bytes, port, host); };
const data = (bytes) => { count.frames++; if (rnd() * 100 < o.loss) count.dropped++; else out(bytes); };

const batcher = sampleBatcher({ stream: STREAM, mapId: 1, map, k: o.batch, redundant: o.redundant, irregular: !!o.irregular,
  send: (bytes, f) => { count.samples += f.values.length - f.redundant; data(bytes); } });
// Each events frame leaves a second time 5 ms later (PROTOCOL.md 4.2); the receiver drops the copy by seq.
const gates = eventSender({ stream: GATE_STREAM, mapId: 1, send: (bytes, f) => {
  count.events += f.events.length; data(bytes);
  setTimeout(() => data(bytes), 5);
} });

const sendMaps = () => {
  out(encode({ type: MAP, stream: STREAM, seq: batcher.nextSeq, clock: nowUs(), map: 1, json: map }));
  if (o.gate) out(encode({ type: MAP, stream: GATE_STREAM, seq: gates.nextSeq, clock: nowUs(), map: 1, json: gateMap }));
  mapSeq++;
};
const ping = () => out(encode({ type: PING, stream: STREAM, seq: pingSeq++, clock: nowUs() }));
const clockTo = (p) => { const b = encode({ type: CLOCK, stream: 0, seq: clockSeq++, clock: nowUs(), offset: p.best.offset, rtt: p.best.rtt }); count.bytes += b.length; sock.send(b, p.port, p.address); };
const sendClock = () => { for (const p of peers.values()) if (p.best) clockTo(p); };

sock.on('message', (msg, rinfo) => {
  const t3 = nowUs(), r = decode(msg);
  if (!r.ok) return;
  const f = r.frame, key = `${rinfo.address}:${rinfo.port}`;
  const peer = () => { let p = peers.get(key); if (!p) peers.set(key, (p = { key, address: rinfo.address, port: rinfo.port, est: clockEstimator(), best: null, reports: new Map() })); return p; };
  if (f.type === PONG) { const p = peer(), was = p.best; p.best = p.est.pong(f, t3); if (!was && p.best) clockTo(p); }
  else if (f.type === REPORT) peer().reports.set(f.stream, f);
  else if (isClash(f, [STREAM, GATE_STREAM])) {
    // The gate stream stays at id + 1, so the new id is never 65535 and never lands either stream on an old one.
    const from = STREAM;
    STREAM = pickStreamId([from - 1, from, from + 1, 65535]); GATE_STREAM = STREAM + 1;
    batcher.setStream(STREAM); gates.setStream(GATE_STREAM);
    clashes.push({ from, to: STREAM });
    if (!o.quiet) console.log(`send: stream id ${from} clashed at the relay${f.name ? ` (room ${f.name})` : ''}, now ${STREAM}`);
    sendMaps();
  }
});

const t0 = nowUs();
let i = 0, gateN = 0;
function tick() {
  const now = nowUs(), due = Math.floor(((now - t0) * o.rate) / 1e6);
  for (; i <= due; i++) {
    const t = t0 + (i * 1e6) / o.rate, ts = (t - t0) / 1e6;
    batcher.push(chans.map((_, c) => (SIGNALS[sigs[c % sigs.length]] ?? SIGNALS.off)(ts)), o.irregular ? now : t);
  }
  // The gate: on and off every 250 ms, each edge at its exact microsecond.
  for (; o.gate && t0 + gateN * 250000 <= now; gateN++) gates.send([{ clock: t0 + gateN * 250000, channel: 0, kind: GATE, value: gateN % 2 ? 0 : 1 }]);
}

const line = (p) => {
  const r = p?.reports.get(STREAM), best = p?.best;
  const rep = r ? `report lost ${r.lost} (${((r.fraction / 256) * 100).toFixed(1)} % now), recovered ${r.recovered}, late ${r.late}, jitter ${ms(r.jitter)} ms` : 'no report yet';
  return `clock ${best ? `${ms(best.offset, 3)} ms rtt ${ms(best.rtt, 3)}` : '-'}, ${rep}`;
};
const status = () => {
  console.log(`send: ${count.frames} frames (${count.dropped} dropped by --loss), ${count.samples} samples, ${line(first())}`);
  if (peers.size > 1) for (const p of peers.values()) console.log(`  receiver ${p.key}: ${line(p)}`);
};

sock.bind(0, () => {
  if (multicast) { sock.setMulticastTTL(o.ttl); sock.setMulticastLoopback(true); }
  sendMaps(); setTimeout(sendMaps, 50); setTimeout(sendMaps, 100);
  for (let k = 0; k < 8; k++) setTimeout(ping, k * 25);
  timers.push(setInterval(tick, 1), setInterval(sendMaps, o['map-every'] * 1000), setInterval(ping, o['ping-every']),
    setInterval(sendClock, 1000));
  if (!o.quiet) timers.push(setInterval(status, 1000));
  if (o.seconds > 0) setTimeout(finish, o.seconds * 1000);
});
const timers = [];

let done = false;
function finish() {
  if (done) return; done = true;
  for (const t of timers) clearInterval(t);
  batcher.flush(); sendMaps();
  // Wait for the last REPORT, then leave.
  setTimeout(() => {
    if (!o.quiet) status();
    if (o.json) console.log(JSON.stringify({ ...count, rate: o.rate, channels: o.channels, batch: o.batch, redundant: o.redundant,
      loss: o.loss, stream: STREAM, clashes, clock: first()?.best ?? null, report: first()?.reports.get(STREAM) ?? null,
      receivers: [...peers.values()].map((p) => ({ from: p.key, clock: p.best, report: p.reports.get(STREAM) ?? null })) }));
    sock.close();
  }, 700);
}
process.on('SIGINT', finish); process.on('SIGTERM', finish);
