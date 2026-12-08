// node tools/receive.mjs [--port 9100] [--delay 20] [--mode hold|interpolate] [--event-late 10] [--osc host:port]
//   [--osc-rate 200] [--osc-steady Hz] [--seconds 0] [--json file] [--quiet]
//   [--mcp4728 [bus=1,addr=0x60,ref=vdd|2.048|4.096,channels=0-3,rate=200,min=,max=,stream=]] [--mcp4728-cmd path]
//   [--midi /dev/snd/midiC1D0] [--midi-cmd "<command>"] [--midi-format raw|text] [--midi-map 0:cc1@1,1:pb@2,2:nrpn300@1]
//   [--midi-rate 100] [--midi-note 60] [--midi-channel 1] [--midi-stream name|id] [--midi-sysex]
//   [--limit ch:lo..hi[@slew],...] [--group 239.255.86.71]
// A UDP receiver: answers PING (so no server is needed), plays every stream out --delay ms after its clock, prints, and
// with --osc sends plain OSC 1.0 to /<stream name>/<channel name>, changes only unless --osc-steady sends every period.
// An event up to --event-late ms past its play time still fires; later ones are dropped. A REPORT goes back twice a second.
// --mcp4728 writes a samples stream's channels to an MCP4728 DAC through i2ctransfer; --midi or --midi-cmd sends 14 bit
// MIDI (src/mcp4728.mjs, src/midi.mjs; hardware/README.md has the wiring, docs/cli.md the flags). MIDI frames pass through to the MIDI sink
// at their playout time, SysEx only with --midi-sysex. --limit clamps and slews channels before every output, and replaces
// the sender's map limits for those channels. --group joins a multicast group, and the port is shared so several
// receivers can listen on one machine; each answers the sender's PING and gets its own CLOCK (PROTOCOL.md 6.5).
import dgram from 'node:dgram';
import { writeFileSync } from 'node:fs';
import { parseArgs, hostPort, percentiles, ms } from './args.mjs';
import { mcp4728Out, parseMcpOptions, i2ctransferBus } from '../src/mcp4728.mjs';
import { midiOut, parseMidiMap, defaultMidiMap, rawmidiSink, commandSink } from '../src/midi.mjs';
import { encode, decode, PING, PONG, HELLO, REPORT, GATE, TRIGGER, NOTE_ON, NOTE_OFF, createReceiver, oscOut, oscName,
  nowUs, parseLimits } from '../src/index.mjs';

const o = parseArgs(process.argv.slice(2), { port: 9100, host: '0.0.0.0', delay: 20, mode: 'hold', 'event-late': 10, osc: '', 'osc-rate': 200, 'osc-steady': 0,
  seconds: 0, json: '', quiet: false, mcp4728: '', 'mcp4728-cmd': '', midi: '', 'midi-cmd': '', 'midi-format': 'raw', 'midi-map': '',
  'midi-rate': 100, 'midi-note': 60, 'midi-channel': 1, 'midi-stream': '', 'midi-sysex': false, limit: '', group: '' }, import.meta.url);
const rx = createReceiver({ delay: o.delay * 1000, mode: o.mode, record: !!o.json, eventLate: o['event-late'] * 1000,
  sysex: o['midi-sysex'] === true, limits: o.limit ? parseLimits(o.limit) : [] });
if (o.group && !/^2(2[4-9]|3\d)\./.test(o.group)) throw new Error(`--group ${o.group} is not a multicast address (224.0.0.0 to 239.255.255.255)`);
const sock = dgram.createSocket({ type: 'udp4', reuseAddr: !!o.group });
const peers = new Map(), bad = {}, events = { fired: 0 };
let reportSeq = 0;

let osc = null, oscSock = null;
if (o.osc) {
  const { host, port } = hostPort(o.osc);
  oscSock = dgram.createSocket('udp4');
  osc = oscOut({ send: (b) => oscSock.send(b, port, host), rate: o['osc-rate'], steady: o['osc-steady'] });
}

// The samples stream an output follows: the one named (by map name or stream id), else the first one seen.
const picked = new Map();
const follows = (which, want, s) => {
  if (!picked.has(which) && (!want || want === s.map.name || want === String(s.id))) picked.set(which, `${s.key}/${s.id}`);
  return picked.get(which) === `${s.key}/${s.id}`;
};
const rangeOf = (s, o = {}) => (c) => ({ min: o.min ?? s.map.channels[c]?.min, max: o.max ?? s.map.channels[c]?.max });

let mcp = null, mcpOpts = null, mcpBus = null;
if (o.mcp4728) {
  mcpOpts = parseMcpOptions(o.mcp4728 === true ? '' : o.mcp4728);
  mcpBus = i2ctransferBus({ bus: mcpOpts.bus, cmd: o['mcp4728-cmd'] || undefined, onError: (m) => console.error(`mcp4728: ${m}`) });
  mcp = mcp4728Out({ bus: mcpBus, addr: mcpOpts.addr, ref: mcpOpts.ref, channels: mcpOpts.channels, rate: mcpOpts.rate });
}
let midi = null, midiSink = null, midiMap = null;
if (o.midi === true) throw new Error('--midi takes a device: ls /dev/snd/midi* (or use --midi-cmd)');
if (o.midi || o['midi-cmd']) {
  midiSink = o['midi-cmd'] ? commandSink(o['midi-cmd'], { format: o['midi-format'] }) : rawmidiSink(o.midi);
  midiMap = o['midi-map'] ? parseMidiMap(o['midi-map']) : null;
}

sock.on('message', (msg, rinfo) => {
  const arrival = nowUs(), r = decode(msg);
  if (!r.ok) { bad[r.error] = (bad[r.error] ?? 0) + 1; return; }
  const f = r.frame, key = `${rinfo.address}:${rinfo.port}`;
  peers.set(key, rinfo);
  if (f.type === PING) sock.send(encode({ type: PONG, stream: f.stream, seq: f.seq, clock: nowUs(), t0: f.clock, t1: arrival }), rinfo.port, rinfo.address);
  else if (f.type === HELLO) { if (!o.quiet) console.log(`hello from ${key}: role ${f.role} ${f.name}`); }
  else if (!f.unknown) rx.handle(f, arrival, key);
});

const last = new Map();
function tick() {
  const now = nowUs();
  for (const s of rx.streams()) {
    if (!s.map) continue;
    const base = `/${oscName(s.map.name)}/`;
    if (s.map.kind === 'samples') {
      const r = rx.read(s.key, s.id, now);
      if (!r) continue;
      last.set(`${s.key}/${s.id}`, r);
      if (osc && r.values) r.names.forEach((n, c) => osc.value(base + oscName(n), r.values[c]));
      if (mcp && r.values && follows('mcp', mcpOpts.stream, s)) mcp.set(r.values, rangeOf(s, mcpOpts));
      if (midiSink && r.values && follows('midi', o['midi-stream'], s)) {
        midi ??= midiOut({ outputs: midiMap ?? defaultMidiMap(r.values.length), send: midiSink.send, rate: o['midi-rate'],
          events: { ch: o['midi-channel'], note: o['midi-note'] } });
        if (!midiMap) midi.useOutputs(defaultMidiMap(r.values.length));
        midi.set(r.values, rangeOf(s));
      }
    } else if (s.map.kind === 'midi') {
      // OSC has no MIDI: the messages go to the MIDI sink only.
      for (const { event: e } of rx.due(s.key, s.id, now)) {
        events.fired++;
        if (!midiSink) continue;
        midi ??= midiOut({ outputs: midiMap ?? [], send: midiSink.send, rate: o['midi-rate'], events: { ch: o['midi-channel'], note: o['midi-note'] } });
        midi.raw(e.midi);
      }
    } else {
      for (const { event: e } of rx.due(s.key, s.id, now)) {
        events.fired++;
        const a = base + oscName(e.name ?? `ch${e.channel}`);
        last.set(`${s.key}/${s.id}`, { values: [e.value], state: `kind ${e.kind}`, names: [e.name] });
        if (midiSink) {
          midi ??= midiOut({ outputs: midiMap ?? [], send: midiSink.send, rate: o['midi-rate'], events: { ch: o['midi-channel'], note: o['midi-note'] } });
          midi.event(e);
        }
        if (!osc) continue;
        if (e.kind === GATE || e.kind === TRIGGER) osc.event(a, 'f', [e.value]);
        else if (e.kind === NOTE_ON) osc.event(a, 'if', [e.note, e.value]);
        else if (e.kind === NOTE_OFF) osc.event(a, 'if', [e.note, 0]);
      }
    }
  }
  if (osc) osc.tick(now);
  mcp?.tick(now);
  midi?.tick(now);
}

function reportAll() {
  for (const s of rx.streams()) {
    const p = peers.get(s.key);
    if (!p || !s.frames) continue;
    sock.send(encode({ type: REPORT, stream: s.id, seq: reportSeq++, clock: nowUs(), ...rx.report(s.key, s.id) }), p.port, p.address);
  }
}

function status() {
  for (const s of rx.streams()) {
    const st = s.stats, off = rx.offset(s.key, s.id), v = last.get(`${s.key}/${s.id}`);
    const vals = v?.values ? v.values.slice(0, 4).map((x) => x.toFixed(3)).join(' ') : '-';
    console.log(`${s.key} stream ${s.id} ${s.map?.name ?? '?'} (${s.map?.kind ?? 'no map'}): ${s.frames} frames, ${st.received} received, ` +
      `${st.lost} lost, ${st.recovered} recovered,${s.sysexDropped ? ` ${s.sysexDropped} sysex dropped,` : ''} ${st.late} late, ${st.lateFired} fired late, jitter ${ms(st.jitter)} ms, offset ${off ? `${ms(off.value, 3)} ms (${off.how})` : '-'}, ` +
      `${v?.state ?? '-'} ${vals}`);
  }
  if (mcp) console.log(`mcp4728: ${mcp.writes} writes, ${mcpBus.done} done, ${mcpBus.failed} failed, codes ${mcp.codes.join(' ')}`);
  if (midi) console.log(`midi: ${midi.messages} batches${midiSink.dropped ? `, ${midiSink.dropped} dropped` : ''}`);
  if (Object.keys(bad).length) console.log('rejected:', JSON.stringify(bad));
}

const timers = [];
sock.bind(o.port, o.host, () => {
  if (o.group) sock.addMembership(o.group);
  if (!o.quiet) console.log(`receive: udp ${o.host}:${o.port}${o.group ? `, group ${o.group}` : ''}, delay ${o.delay} ms, ${o.mode}${o.osc ? `, osc to ${o.osc}${o['osc-steady'] ? ` steady ${o['osc-steady']} Hz` : ''}` : ''}`);
  timers.push(setInterval(tick, osc || midi || midiSink ? 1 : mcp ? 2 : 5), setInterval(reportAll, 500));
  if (!o.quiet) timers.push(setInterval(status, 1000));
  if (o.seconds > 0) setTimeout(finish, o.seconds * 1000);
});

let done = false;
function finish() {
  if (done) return; done = true;
  for (const t of timers) clearInterval(t);
  if (!o.quiet) status();
  if (o.json) {
    const streams = [...rx.streams()].map((s) => ({ key: s.key, id: s.id, name: s.map?.name, kind: s.map?.kind, frames: s.frames,
      received: s.stats.received, expected: s.stats.expected, lost: s.stats.lost, recovered: s.stats.recovered, late: s.stats.late, lateFired: s.stats.lateFired,
      jitterMs: s.stats.jitter / 1000, stale: s.stale, sysexDropped: s.sysexDropped, pending: s.pending.length, offset: rx.offset(s.key, s.id),
      delayMs: percentiles(s.delays), wireMs: percentiles(s.wire) }));
    writeFileSync(o.json, JSON.stringify({ delayMs: o.delay, mode: o.mode, streams, rejected: bad, eventsFired: events.fired }, null, 1));
  }
  midi?.release();
  sock.close(); oscSock?.close(); midiSink?.close();
}
process.on('SIGINT', finish); process.on('SIGTERM', finish);
