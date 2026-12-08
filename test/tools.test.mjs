// The tools as processes: send.mjs into receive.mjs over loopback UDP, and a WebSocket client through bridge.mjs.
// Every child is killed in `after`, whatever happened.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encode, decode, MAP, PING, PONG, REPORT, samplesMap, sampleBatcher, nowUs } from '../src/index.mjs';

const tools = new URL('../tools/', import.meta.url).pathname;
const kids = [], dir = mkdtempSync(join(tmpdir(), 'tools-test-'));
after(() => { for (const k of kids) if (k.exitCode === null) k.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
const start = (script, args) => {
  const p = spawn(process.execPath, [join(tools, script), ...args.map(String)], { stdio: ['ignore', 'pipe', 'pipe'] });
  kids.push(p);
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  return { p, out: () => out, exited: new Promise((r) => p.on('exit', r)) };
};
const port = () => 30000 + Math.floor(Math.random() * 20000);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Resolves once a receive.mjs on this port answers a PING: a fixed wait lost the first frame under a loaded test run.
const ready = async (p) => {
  const { createSocket } = await import('node:dgram');
  const s = createSocket('udp4');
  try {
    for (let i = 0; i < 100; i++) {
      const got = new Promise((r) => { s.once('message', () => r(true)); setTimeout(() => r(false), 50); });
      s.send(encode({ type: PING, stream: 0, seq: i, clock: nowUs() }), p, '127.0.0.1');
      if (await got) return;
    }
    throw new Error(`receive.mjs on ${p} never answered`);
  } finally { s.close(); }
};

test('send.mjs into receive.mjs: every sample arrives and the receiver reports back', async () => {
  const p = port(), file = join(dir, 'rx.json');
  const rx = start('receive.mjs', ['--port', p, '--json', file, '--quiet']);
  await ready(p);
  const tx = start('send.mjs', ['--to', `127.0.0.1:${p}`, '--seconds', 1.5, '--channels', 2, '--gate', '--quiet', '--json']);
  await tx.exited;
  rx.p.kill('SIGTERM');
  await rx.exited;
  const sent = JSON.parse(tx.out().trim().split('\n').at(-1)), got = JSON.parse(readFileSync(file, 'utf8'));
  const s = got.streams.find((x) => x.kind === 'samples'), g = got.streams.find((x) => x.kind === 'events');
  assert.ok(sent.samples >= 1400, `sent ${sent.samples}`);
  assert.equal(s.received, sent.samples);
  assert.equal(s.lost, 0);
  assert.equal(s.offset.how, 'clock');
  assert.ok(g.received >= 6);
  assert.ok(sent.report && sent.report.lost === 0, 'the sender saw a REPORT');
});

// Two receivers on one machine share the port (one address, so only one of them gets a CLOCK; on a LAN each does, see
// docs/cli.md). Skipped where the host has no multicast route.
test('receive.mjs --group: every receiver in a multicast group gets every sample', async (t) => {
  const { createSocket } = await import('node:dgram');
  const G = '239.255.86.72', probe = createSocket({ type: 'udp4', reuseAddr: true });
  const can = await new Promise((r) => probe.bind(0, () => { try { probe.addMembership(G); r(true); } catch { r(false); } }));
  probe.close();
  if (!can) return t.skip('no multicast on this host');
  const p = port(), files = [join(dir, 'g1.json'), join(dir, 'g2.json')];
  const rxs = files.map((file) => start('receive.mjs', ['--port', p, '--group', G, '--json', file, '--quiet']));
  await ready(p); await wait(300);
  const tx = start('send.mjs', ['--to', `${G}:${p}`, '--seconds', 1.5, '--channels', 2, '--quiet', '--json']);
  await tx.exited;
  for (const rx of rxs) { rx.p.kill('SIGTERM'); await rx.exited; }
  const sent = JSON.parse(tx.out().trim().split('\n').at(-1));
  for (const file of files) {
    const s = JSON.parse(readFileSync(file, 'utf8')).streams.find((x) => x.kind === 'samples');
    assert.equal(s.received, sent.samples, file);
    assert.equal(s.lost, 0, file);
  }
});

test('receive.mjs --osc: values and gate events come out as OSC at /<stream>/<channel>', async () => {
  const { createSocket } = await import('node:dgram');
  const sink = createSocket('udp4'), got = [];
  await new Promise((r) => sink.bind(0, '127.0.0.1', r));
  sink.on('message', (m) => got.push(m));
  const p = port();
  start('receive.mjs', ['--port', p, '--delay', 10, '--osc', `127.0.0.1:${sink.address().port}`, '--quiet']);
  await ready(p);
  const tx = start('send.mjs', ['--to', `127.0.0.1:${p}`, '--seconds', 1, '--channels', 2, '--gate', '--name', 'desk', '--quiet']);
  await tx.exited;
  await wait(100);
  sink.close();
  // An OSC message starts with its NUL padded address, then ",f".
  const addr = (m) => m.subarray(0, m.indexOf(0)).toString();
  const addrs = new Set(got.map(addr));
  assert.ok(addrs.has('/desk/ramp1') && addrs.has('/desk/sine2') && addrs.has('/desk/gate'), [...addrs].join(' '));
  const ramp = got.filter((m) => addr(m) === '/desk/ramp1');
  // 1 s at most 200 Hz per channel, so about 200 ramp messages and never many more.
  assert.ok(ramp.length > 100 && ramp.length <= 230, `${ramp.length} ramp messages`);
  assert.equal(ramp[0].subarray(12, 16).toString(), ',f\0\0');
});

test('bridge.mjs: WebSocket frames reach the UDP receiver and its answers come back', async () => {
  const p = port(), w = port();
  start('receive.mjs', ['--port', p, '--quiet']);
  start('bridge.mjs', ['--port', w, '--to', `127.0.0.1:${p}`]);
  await wait(300);
  const page = await fetch(`http://127.0.0.1:${w}/web/send.html`);
  assert.equal(page.status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${w}/src/index.mjs`)).headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal((await fetch(`http://127.0.0.1:${w}/package.json`)).status, 404);

  const ws = new WebSocket(`ws://127.0.0.1:${w}/ws`);
  ws.binaryType = 'arraybuffer';
  const got = [];
  ws.onmessage = (m) => got.push(decode(new Uint8Array(m.data)).frame);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const map = samplesMap({ name: 'web', rate: 1000, channels: ['a'] });
  ws.send(encode({ type: MAP, stream: 3, seq: 0, clock: nowUs(), map: 1, json: map }));
  const b = sampleBatcher({ stream: 3, mapId: 1, map, k: 10, send: (bytes) => ws.send(bytes) });
  const t0 = nowUs();
  for (let i = 0; i < 100; i++) b.push([i / 100], t0 + i * 1000);
  ws.send(encode({ type: PING, stream: 3, seq: 1, clock: nowUs() }));
  await wait(800);
  ws.close();
  assert.ok(got.some((f) => f.type === PONG && f.seq === 1), 'PONG came back');
  const rep = got.filter((f) => f.type === REPORT && f.stream === 3).at(-1);
  assert.ok(rep, 'REPORT came back');
  assert.equal(rep.highest, 99);
  assert.equal(rep.lost, 0);
});

test('receive.mjs --osc-steady: a constant channel keeps arriving every period', async () => {
  const { createSocket } = await import('node:dgram');
  const sink = createSocket('udp4'), got = [];
  await new Promise((r) => sink.bind(0, '127.0.0.1', r));
  sink.on('message', (m) => got.push(m));
  const p = port();
  start('receive.mjs', ['--port', p, '--delay', 10, '--osc', `127.0.0.1:${sink.address().port}`, '--osc-steady', 50, '--quiet']);
  await ready(p);
  const tx = start('send.mjs', ['--to', `127.0.0.1:${p}`, '--seconds', 1, '--channels', 1, '--signals', 'off', '--name', 'flat', '--quiet']);
  await tx.exited;
  await wait(100);
  sink.close();
  const flat = got.filter((m) => m.subarray(0, m.indexOf(0)).toString() === '/flat/off1');
  // Changes only would send this 0 once. Steady at 50 Hz sends it all the while the receiver holds it: about 1.8 s,
  // the second of sending plus send.mjs's 0.7 s wait for its last REPORT and ours.
  assert.ok(flat.length >= 40 && flat.length <= 120, `${flat.length} messages`);
});

test('receive.mjs: MIDI frames reach the MIDI sink at their time, SysEx only with --midi-sysex', async () => {
  const { createSocket } = await import('node:dgram');
  const { MIDI } = await import('../src/frame.mjs');
  const tx = createSocket('udp4');
  const messages = [{ offset: 0, bytes: [0x90, 60, 100] }, { offset: 1000, bytes: [0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7] }, { offset: 2000, bytes: [0x80, 60, 0] }];
  const got = {};
  for (const allow of [false, true]) {
    const p = port(), file = join(dir, `midi-${allow}.bin`);
    const rx = start('receive.mjs', ['--port', p, '--delay', 10, '--midi-cmd', `cat > ${file}`, '--quiet', ...(allow ? ['--midi-sysex'] : [])]);
    await ready(p);
    tx.send(encode({ type: MIDI, stream: 21, seq: 0, clock: nowUs(), messages }), p, '127.0.0.1');
    await wait(300);
    rx.p.kill('SIGTERM');
    await rx.exited;
    await wait(100);
    got[allow] = [...readFileSync(file)];
  }
  tx.close();
  assert.deepEqual(got.false, [0x90, 60, 100, 0x80, 60, 0]);
  assert.deepEqual(got.true, [0x90, 60, 100, 0xf0, 0x7e, 0x7f, 0x09, 0x01, 0xf7, 0x80, 60, 0]);
});

test('receive.mjs --limit: the owner\'s clamp holds every OSC value of the channel', async () => {
  const { createSocket } = await import('node:dgram');
  const sink = createSocket('udp4'), got = [];
  await new Promise((r) => sink.bind(0, '127.0.0.1', r));
  sink.on('message', (m) => got.push(m));
  const p = port();
  start('receive.mjs', ['--port', p, '--delay', 10, '--osc', `127.0.0.1:${sink.address().port}`, '--limit', '0:0.1..0.25', '--quiet']);
  await ready(p);
  const tx = start('send.mjs', ['--to', `127.0.0.1:${p}`, '--seconds', 1, '--channels', 2, '--name', 'desk', '--quiet']);
  await tx.exited;
  await wait(100);
  sink.close();
  const val = (m) => m.readFloatBE(m.length - 4), of = (a) => got.filter((m) => m.subarray(0, m.indexOf(0)).toString() === a).map(val);
  const ramp = of('/desk/ramp1'), sine = of('/desk/sine2');
  assert.ok(ramp.length > 20, `${ramp.length} ramp messages`);
  assert.ok(ramp.every((x) => x >= 0.1 - 1e-6 && x <= 0.25 + 1e-6), `ramp ${Math.min(...ramp)}..${Math.max(...ramp)}`);
  assert.ok(Math.max(...sine) > 0.9, 'the other channel is not limited');
});

test('cli.mjs: lists the tools, runs one with --help, refuses an unknown one', async () => {
  const run = (args) => new Promise((r) => {
    const p = spawn(process.execPath, [join(tools, 'cli.mjs'), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    const t = setTimeout(() => p.kill('SIGKILL'), 5000);
    p.on('exit', (code) => { clearTimeout(t); r({ code, out }); });
  });
  const list = await run(['--help']);
  assert.equal(list.code, 0);
  for (const t of ['send', 'receive', 'measure', 'bridge', 'relay']) assert.match(list.out, new RegExp(`^  ${t} `, 'm'));
  for (const t of ['send', 'receive', 'measure', 'bridge', 'relay']) {
    const h = await run([t, '--help']);
    assert.equal(h.code, 0, t);
    assert.match(h.out, /^defaults: --/m, t);
  }
  assert.equal((await run(['nope'])).code, 2);
});
