// node web/check.mjs [--only local|bridge|relay|webrtc] [--relay wss://ws.positron.studio]
// Drives send.html and receive.html in headless Chrome (muted, a temp profile, closed on every way out) over CDP on a pipe.
// local: both pages through web/serve.mjs. bridge: send.html through tools/bridge.mjs to a UDP socket here. relay: both
// pages through the Cloudflare relay in a random room, a few seconds. No MIDI port is used: the pages' __vg hooks say
// which bytes they produced. Exit 1 on any red.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import dgram from 'node:dgram';
import { createServer } from 'node:net';
import { parseArgs } from '../tools/args.mjs';
import { decode, encode, PING, PONG, SAMPLES, EVENTS, MAP, NOTE_ON, NOTE_OFF } from '../src/frame.mjs';

const o = parseArgs(process.argv.slice(2), { only: '', relay: 'wss://ws.positron.studio', delay: 0 });
const root = new URL('..', import.meta.url).pathname;
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (cond, what, got) => { if (cond) pass++; else fail++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}${got !== undefined ? `: ${typeof got === 'string' ? got : JSON.stringify(got)}` : ''}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const procs = [], dirs = [];
const cleanup = () => {
  for (const p of procs) { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
};
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanup(); process.exit(130); });

const freePort = () => new Promise((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

async function startNode(script, args, ready) {
  const p = spawn(process.execPath, [join(root, script), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(p);
  let text = '';
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`${script} did not start: ${text}`)), 5000);
    p.stdout.on('data', (d) => { text += d; if (ready.test(text)) { clearTimeout(t); res(); } });
    p.stderr.on('data', (d) => { text += d; });
  });
  return p;
}

// CDP over --remote-debugging-pipe: fd 3 into Chrome, fd 4 out of it, each message JSON ended by a NUL.
function startChrome() {
  if (!existsSync(CHROME)) throw new Error(`no Chrome at ${CHROME} (set CHROME)`);
  const dir = mkdtempSync(join(tmpdir(), 'vg-check-'));
  dirs.push(dir);
  const p = spawn(CHROME, ['--headless=new', '--remote-debugging-pipe', '--mute-audio', `--user-data-dir=${dir}`, '--no-first-run',
    '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  procs.push(p);
  const [, , , input, output] = p.stdio;
  let id = 0, buf = '';
  const waiting = new Map();
  output.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      const w = waiting.get(msg.id);
      if (w) { waiting.delete(msg.id); msg.error ? w.rej(new Error(msg.error.message)) : w.res(msg.result); }
    }
  });
  const call = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const n = ++id;
    waiting.set(n, { res, rej });
    input.write(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
  return {
    async open(url) {
      const { targetId } = await call('Target.createTarget', { url });
      const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
      const page = {
        async eval(expr) {
          const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sessionId);
          if (r.exceptionDetails) throw new Error(`${expr.slice(0, 60)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
          return r.result.value;
        },
        async until(expr, ms = 8000) {
          const end = Date.now() + ms;
          for (;;) { try { const v = await page.eval(expr); if (v) return v; } catch { /* not loaded yet */ } if (Date.now() > end) return null; await sleep(100); }
        },
        close: () => call('Target.closeTarget', { targetId }),
      };
      return page;
    },
    async close() { try { await call('Browser.close'); } catch { /* gone */ } p.kill('SIGKILL'); },
  };
}

// MIDI fed into send.html, and the bytes receive.html must produce for it.
const FEED = [[0xb0, 1, 100], [0xb0, 33, 37], [0xb0, 74, 90], [0xe0, 0x12, 0x34], [0xb0, 7, 0]];
async function feed(send) { for (const b of FEED) await send.eval(`__vg.midiIn(${JSON.stringify(b)}, 0)`); }
async function sweep(send, ms) {
  for (let t = 0, v = 0; t < ms; t += 20, v = (v + 3) % 128) { await send.eval(`__vg.midiIn([0xb0, 7, ${v}], 0)`); await sleep(20); }
}
async function notes(send) {
  await send.eval('__vg.midiIn([0x90, 60, 100], 0)'); await sleep(150);
  await send.eval('__vg.midiIn([0x80, 60, 0], 0)'); await sleep(50);
  await send.eval('__vg.midiIn([0x90, 64, 1], 0)'); await send.eval('__vg.midiIn([0x90, 64, 0], 0)');
}

async function checkMidiPair(label, send, recv) {
  const got = await send.until('__vg && __vg.st.state === "sending" && __vg', 8000);
  ok(!!got, `${label}: send.html connected`, got ? undefined : 'no');
  if (!got) return;
  ok(await recv.until('__vg.conn.state === "open"'), `${label}: receive.html connected`);
  await feed(send);
  await sweep(send, 1500);
  await notes(send);
  await sleep(600);
  const ch = await send.eval('__vg.channels');
  ok(same(ch, ['cc1', 'cc74', 'bend', 'cc7']), `${label}: send.html made channels cc1 cc74 bend cc7 from MIDI`, ch);
  const streams = await recv.eval('__vg.streams()');
  const s = streams.find((x) => x.kind === 'samples'), e = streams.find((x) => x.kind === 'events');
  ok(!!s && same(s.channels.map((c) => c.name), ['cc1', 'cc74', 'bend', 'cc7']), `${label}: receive.html decoded the samples stream and its map`, s?.channels.map((c) => c.name));
  ok(!!e && e.name === 'browser', `${label}: receive.html decoded the notes stream`, e?.name);
  if (!s) return;
  ok(s.frames > 50, `${label}: samples frames arrived`, s.frames);
  ok(s.stats.lost === 0, `${label}: none lost`, s.stats.lost);
  ok(s.offset?.how === 'clock', `${label}: clock offset from CLOCK`, s.offset);
  ok(same(s.channels.map((c) => c.mode), ['cc14', 'cc7', 'bend', 'cc7']), `${label}: targets chosen from the map (cc1 14-bit, cc74 7-bit, bend, cc7 7-bit)`, s.channels.map((c) => c.mode));
  await recv.until('__vg.sent.filter((x) => x.target === "browser/notes").length >= 4', 3000);
  const last = await recv.eval('__vg.last'), counts = await recv.eval('__vg.counts'), sent = await recv.eval('__vg.sent');
  ok(same(last['browser/cc1'], [[0xb0, 1, 100], [0xb0, 33, 37]]), `${label}: cc1 14-bit pair out is B0 01 64, B0 21 25`, last['browser/cc1']);
  ok(same(last['browser/cc74'], [0xb0, 74, 90]), `${label}: cc74 out is B0 4A 5A`, last['browser/cc74']);
  ok(counts['browser/cc74'] === 1, `${label}: a steady channel is sent once (changes only)`, counts['browser/cc74']);
  ok(same(last['browser/bend'], [0xe0, 0x12, 0x34]), `${label}: pitch bend out is E0 12 34`, last['browser/bend']);
  ok(counts['browser/cc7'] > 20, `${label}: a swept 7-bit CC moves`, counts['browser/cc7']);
  const ev = sent.filter((x) => x.target === 'browser/notes').map((x) => x.msgs[0]);
  ok(same(ev, [[0x90, 60, 100], [0x80, 60, 0], [0x90, 64, 1], [0x80, 64, 0]]), `${label}: notes out in order (note on 60 100, off, on 64 1, on with velocity 0 read as off)`, ev);
  const w1 = await recv.eval('[...document.querySelectorAll(".bar span")].map((b) => b.style.width)');
  await sweep(send, 400); await sleep(200);
  const w2 = await recv.eval('[...document.querySelectorAll(".bar span")].map((b) => b.style.width)');
  ok(w1.length === 4 && w1[3] !== w2[3], `${label}: the cc7 bar moves`, `${w1[3]} then ${w2[3]}`);
  const sendSt = await send.eval('__vg.st');
  ok(sendSt.best && sendSt.report, `${label}: send.html got PONG and REPORT back`, { rtt: sendSt.best?.rtt, report: !!sendSt.report });
  const conn = await recv.eval('__vg.conn');
  ok(Object.keys(conn.rejected).length === 0, `${label}: nothing rejected`, conn.rejected);
}

async function local(chrome) {
  const port = await freePort();
  await startNode('web/serve.mjs', ['--port', port], /serve:/);
  const base = `http://127.0.0.1:${port}/web`;
  // MIDI source, both pages in room "local" (/ws)
  let recv = await chrome.open(`${base}/receive.html`), send = await chrome.open(`${base}/send.html?source=midi&start`);
  await checkMidiPair('local MIDI', send, recv);
  await send.close(); await recv.close();
  // Test signal, with a rate cap of 100 Hz on the receiver
  recv = await chrome.open(`${base}/receive.html?cap=100`);
  const full = await chrome.open(`${base}/receive.html`);
  send = await chrome.open(`${base}/send.html?start`);
  await send.until('__vg && __vg.st.state === "sending"');
  await sleep(1000);
  const c0 = await recv.eval('__vg.counts["browser/ramp1"] ?? 0');
  const f0 = await full.eval('__vg.counts["browser/ramp1"] ?? 0');
  await sleep(2000);
  const c1 = await recv.eval('__vg.counts["browser/ramp1"] ?? 0'), rate = (c1 - c0) / 2;
  const f1 = await full.eval('__vg.counts["browser/ramp1"] ?? 0'), frate = (f1 - f0) / 2;
  ok(frate > 300 && frate <= 505, 'test signal: ramp1 out near the default 500 Hz cap', `${frate} a second`);
  await full.close();
  ok(rate > 60 && rate <= 105, 'test signal: ramp1 out at the 100 Hz cap', `${rate} a second`);
  const streams = await recv.eval('__vg.streams()'), s = streams[0];
  ok(same(s?.channels.map((c) => c.name), ['ramp1', 'sine2', 'square3', 'ramp4']), 'test signal: four channels', s?.channels.map((c) => c.name));
  ok(same(s?.channels.map((c) => c.cc), [1, 2, 3, 4]), 'test signal: unnamed channels default to CC 1, 2, 3, 4 as src/midi.mjs does', s?.channels.map((c) => c.cc));
  const m = (await recv.eval('__vg.last["browser/sine2"]'));
  ok(Array.isArray(m) && m.length === 2 && m[0][1] === 2 && m[1][1] === 34 && m[0][0] === 0xb0, 'test signal: sine2 as a CC 2 and 34 pair', m);
  ok(s?.stats.lost === 0 && s?.frames > 100, 'test signal: frames, none lost', { frames: s?.frames, lost: s?.stats.lost });
  // Learn: only the chosen channel is sent while it is on
  await recv.eval('__vg.learn(__vg.streams()[0].id, "sine2")');
  await sleep(300);
  const before = await recv.eval('__vg.counts["browser/ramp1"]');
  await sleep(500);
  const after = await recv.eval('__vg.counts["browser/ramp1"]'), sine = await recv.eval('__vg.counts["browser/sine2"]');
  ok(before === after && sine > 0, 'learn: other channels go quiet', { ramp1: after - before });
  await send.close(); await recv.close();
}

async function bridge(chrome) {
  const port = await freePort(), udp = dgram.createSocket('udp4');
  const got = { [MAP]: [], [SAMPLES]: [], [EVENTS]: [], bad: 0 };
  udp.on('message', (msg, r) => {
    const t = Date.now() * 1000, d = decode(msg);
    if (!d.ok) { got.bad++; return; }
    if (d.frame.type === PING) udp.send(encode({ type: PONG, stream: d.frame.stream, seq: d.frame.seq, clock: t, t0: d.frame.clock, t1: t }), r.port, r.address);
    else got[d.frame.type]?.push(d.frame);
  });
  await new Promise((res) => udp.bind(0, '127.0.0.1', res));
  try {
    await startNode('tools/bridge.mjs', ['--port', port, '--to', `127.0.0.1:${udp.address().port}`], /bridge:/);
    const send = await chrome.open(`http://127.0.0.1:${port}/web/send.html?source=midi&start`);
    ok(await send.until('__vg && __vg.st.state === "sending"'), 'bridge: send.html connected to tools/bridge.mjs');
    await feed(send); await notes(send); await sleep(800);
    const maps = got[MAP].map((f) => f.json), last = got[SAMPLES].at(-1);
    ok(maps.some((m) => m.kind === 'samples' && m.channels.map((c) => c.name).join() === 'cc1,cc74,bend,cc7'), 'bridge: MAP of the MIDI channels arrived over UDP');
    ok(maps.some((m) => m.kind === 'events' && m.channels[0].name === 'notes'), 'bridge: MAP of the notes stream arrived');
    const cc1 = maps.find((m) => m.kind === 'samples' && m.channels[0].midi?.bits === 14);
    ok(!!cc1, 'bridge: the map marks cc1 as 14-bit after its fine CC', cc1?.channels[0]);
    ok(last && Math.abs(last.values.at(-1)[0] - (100 * 128 + 37) / 16383) < 1e-6, 'bridge: SAMPLES carry cc1 as (100 << 7 | 37) / 16383', last?.values.at(-1));
    const ev = got[EVENTS].flatMap((f) => f.events.map((e) => [e.kind, e.note]));
    ok(same(ev, [[NOTE_ON, 60], [NOTE_OFF, 60], [NOTE_ON, 64], [NOTE_OFF, 64]]), 'bridge: EVENTS carry the notes', ev);
    ok(got.bad === 0, 'bridge: every datagram decodes', got.bad);
    ok(await send.until('__vg.st.best'), 'bridge: send.html clock from the PONGs');
    await send.close();
  } finally { udp.close(); }
}

async function relay(chrome) {
  const port = await freePort();
  await startNode('web/serve.mjs', ['--port', port], /serve:/);
  const room = `vg-test-${Math.random().toString(36).slice(2, 10)}`, qs = `relay=${encodeURIComponent(o.relay)}&room=${room}${o.delay ? `&delay=${o.delay}` : ''}`;
  console.log(`relay: ${o.relay}/room/${room}/ws`);
  const recv = await chrome.open(`http://127.0.0.1:${port}/web/receive.html?${qs}`);
  ok(await recv.until('__vg.conn.state === "open"', 10000), 'relay: receive.html joined the room');
  const send = await chrome.open(`http://127.0.0.1:${port}/web/send.html?${qs}&source=midi&start`);
  await checkMidiPair('relay', send, recv);
  const s = (await recv.eval('__vg.streams()')).find((x) => x.kind === 'samples');
  if (s) console.log(`relay: delay ${await recv.eval('__vg.delayMs')} ms, jitter ${s.stats.jitterMs.toFixed(2)} ms, late ${s.stats.late} of ${s.stats.received} received, offset ${s.offset?.ms.toFixed(1)} ms, first sample age at arrival p50 ${s.ageMs?.p50.toFixed(1)} p95 ${s.ageMs?.p95.toFixed(1)} max ${s.ageMs?.max.toFixed(1)} ms`);
  const e = (await recv.eval("__vg.streams()")).find((x) => x.kind === "events");
  if (e) console.log(`relay: notes stream late ${e.stats.late}, late fired ${e.stats.lateFired}, age max ${e.ageMs?.max.toFixed(1)} ms`);
  await send.close(); await recv.close();
}

// webrtc: the relay run again with ?carrier=webrtc. The room carries the handshake, the frames go over a data channel
// between the two pages (web/rtc.mjs). Both in one Chrome on one machine: this shows the mechanism, not a network's gain.
async function webrtc(chrome) {
  const port = await freePort();
  await startNode('web/serve.mjs', ['--port', port], /serve:/);
  const room = `vg-test-${Math.random().toString(36).slice(2, 10)}`, qs = `relay=${encodeURIComponent(o.relay)}&room=${room}&carrier=webrtc${o.delay ? `&delay=${o.delay}` : ''}`;
  console.log(`webrtc: handshake through ${o.relay}/room/${room}/ws`);
  const recv = await chrome.open(`http://127.0.0.1:${port}/web/receive.html?${qs}`);
  ok(await recv.until('__vg.conn.state === "open"', 10000), 'webrtc: receive.html joined the room');
  const send = await chrome.open(`http://127.0.0.1:${port}/web/send.html?${qs}&source=midi&start`);
  const t = Date.now(), up = await send.until('__vg && __vg.carrier === "webrtc"', 15000);
  ok(!!up, 'webrtc: the data channel opened (send.html)', up ? `${Date.now() - t} ms after the page opened` : await send.eval('JSON.stringify(__vg && __vg.rtc)'));
  ok(await recv.until('__vg.carrier === "webrtc"', 5000), 'webrtc: the data channel opened (receive.html)', await recv.eval('JSON.stringify(__vg.rtc)'));
  if (up) {
    const before = await recv.eval('__vg.conn.messages');
    await checkMidiPair('webrtc', send, recv);
    ok(await recv.eval('__vg.carrier') === 'webrtc', 'webrtc: still on the data channel at the end');
    const s = (await recv.eval('__vg.streams()')).find((x) => x.kind === 'samples');
    if (s) console.log(`webrtc: delay ${await recv.eval('__vg.delayMs')} ms, jitter ${s.stats.jitterMs.toFixed(2)} ms, late ${s.stats.late} of ${s.stats.received} received, first sample age p50 ${s.ageMs?.p50?.toFixed(1)} p95 ${s.ageMs?.p95?.toFixed(1)} max ${s.ageMs?.max?.toFixed(1)} ms (${(await recv.eval('__vg.conn.messages')) - before} messages)`);
  }
  await send.close(); await recv.close();
}

const chrome = startChrome();
try {
  for (const [name, fn] of [['local', local], ['bridge', bridge], ['relay', relay], ['webrtc', webrtc]]) {
    if (o.only && o.only !== name) continue;
    try { await fn(chrome); } catch (err) { ok(false, `${name} threw`, err.message); }
  }
} finally {
  await chrome.close();
  cleanup();
}
console.log(`\n${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
