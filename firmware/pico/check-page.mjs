// node firmware/pico/check-page.mjs [--sabotage]
// Loads web/serial.html in headless Chrome (muted, a temp profile, closed and removed on every way out):
// 1. it loads with no exception, and its own test source makes exactly the bytes of vector.h (what host-test.c feeds the
//    firmware); 2. without Web Serial it says so; 3. with a fake serial port that answers as the firmware does (PONG,
//    REPORT, status HELLO), the bytes it writes are a clean byte stream of MAP, PING, CLOCK and SAMPLES at 100 a second,
//    and the CLOCK carries the Pico's offset plus the delay above 20 ms. --sabotage flips one expected byte and one
//    expected offset, and both checks must then fail. Exit 1 on any red.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { decode, MAP, PING, CLOCK, SAMPLES, EVENTS } from '../../src/frame.mjs';
import { streamReader } from '../../src/stream.mjs';

const sabotage = process.argv.includes('--sabotage');
const root = new URL('../..', import.meta.url).pathname;
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (cond, what, got) => { if (cond) pass++; else fail++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}${got !== undefined ? `: ${typeof got === 'string' ? got : JSON.stringify(got)}` : ''}`); };

const procs = [], dirs = [];
const cleanup = () => {
  for (const p of procs) { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
};
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { cleanup(); process.exit(130); });

const freePort = () => new Promise((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

async function serve() {
  const port = await freePort();
  const p = spawn(process.execPath, [join(root, 'web/serve.mjs'), '--port', port], { stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(p);
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('web/serve.mjs did not start')), 5000);
    p.stdout.on('data', (d) => { if (/serve:/.test(d)) { clearTimeout(t); res(); } });
  });
  return `http://127.0.0.1:${port}/web/serial.html`;
}

// CDP over --remote-debugging-pipe; events are kept per session so exceptions can be read back.
function chrome() {
  if (!existsSync(CHROME)) throw new Error(`no Chrome at ${CHROME} (set CHROME)`);
  const dir = mkdtempSync(join(tmpdir(), 'vg-serial-'));
  dirs.push(dir);
  const p = spawn(CHROME, ['--headless=new', '--remote-debugging-pipe', '--mute-audio', `--user-data-dir=${dir}`, '--no-first-run',
    '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  procs.push(p);
  const [, , , input, output] = p.stdio;
  let id = 0, buf = '';
  const waiting = new Map(), events = new Map();
  output.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (msg.id) { const w = waiting.get(msg.id); if (w) { waiting.delete(msg.id); msg.error ? w.rej(new Error(msg.error.message)) : w.res(msg.result); } }
      else if (msg.sessionId) { if (!events.has(msg.sessionId)) events.set(msg.sessionId, []); events.get(msg.sessionId).push(msg); }
    }
  });
  const call = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const n = ++id;
    waiting.set(n, { res, rej });
    input.write(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
  return {
    async open(url, before = '') {
      const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
      await call('Runtime.enable', {}, sessionId);
      if (before) await call('Page.addScriptToEvaluateOnNewDocument', { source: before }, sessionId);
      await call('Page.enable', {}, sessionId);
      await call('Page.navigate', { url }, sessionId);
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
        exceptions: () => (events.get(sessionId) ?? []).filter((m) => m.method === 'Runtime.exceptionThrown' || (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error'))
          .map((m) => m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? m.params.args?.map((a) => a.value ?? a.description).join(' ')),
        close: () => call('Target.closeTarget', { targetId }),
      };
      return page;
    },
    async close() { try { await call('Browser.close'); } catch { /* gone */ } p.kill('SIGKILL'); },
  };
}

// vector.h's byte array, as host-test.c sees it.
function vectorBytes() {
  const text = readFileSync(new URL('./vector.h', import.meta.url), 'utf8');
  const body = /vec_bytes\[\d+\] = \{([^}]*)\}/.exec(text)[1];
  return body.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
}

// A serial port that is not there: writes are kept, and a fake Pico answers PING with PONG (its clock 1.5 s from the
// page's, as a Pico's time since boot would be), and once a second sends a REPORT and its status HELLO.
const FAKE = `(() => {
  const fake = window.__fake = { written: [], signals: [], picoOffset: 1500000 - (performance.timeOrigin + performance.now()) * 1000 };
  let push = null;
  const readable = new ReadableStream({ start(c) { push = c; } });
  const writable = new WritableStream({ write(chunk) { fake.written.push(...chunk); fake.onWrite?.(chunk); } });
  const port = { open: async () => {}, close: async () => {}, setSignals: async (s) => { fake.signals.push(s); },
    getInfo: () => ({ usbVendorId: 0x2e8a, usbProductId: 9 }), readable, writable };
  const serial = new EventTarget();
  serial.requestPort = async () => port; serial.getPorts = async () => [port];
  Object.defineProperty(Navigator.prototype, 'serial', { get: () => serial, configurable: true });
  fake.send = (bytes) => push.enqueue(bytes);
})();`;
const PICO = `(async () => {
  const { encode, decode, PING, PONG, REPORT, HELLO } = await import('/src/frame.mjs');
  const { encodeStream, streamReader } = await import('/src/stream.mjs');
  const fake = window.__fake, now = () => (performance.timeOrigin + performance.now()) * 1000 + fake.picoOffset;
  const rd = streamReader({ onFrame(u8) {
    const r = decode(u8);
    if (r.ok && r.frame.type === PING) { const t = now(); fake.send(encodeStream(encode({ type: PONG, stream: r.frame.stream, seq: r.frame.seq, clock: t, t0: r.frame.clock, t1: t }))); }
  } });
  fake.onWrite = (chunk) => rd.push(chunk);
  let seq = 0;
  setInterval(() => {
    fake.send(encodeStream(encode({ type: REPORT, stream: 7, seq: seq++, clock: now(), fraction: 0, lost: 3, highest: 1234, jitter: 450, late: 2, lateFired: 1, recovered: 0 })));
    fake.send(encodeStream(encode({ type: HELLO, stream: 0, seq, clock: now(), role: 2, name: 'vgrx 1 i2c=ok writes=99 i2cerr=0 frames=10 rejected=0 skipped=0 stale=0 oversize=0 link=ok delay=20' })));
  }, 1000);
  return true;
})()`;

const url = await serve();
const c = chrome();
try {
  // 1. plain load
  let page = await c.open(url);
  ok(await page.until('window.__vg'), 'serial.html loads and publishes __vg');
  const supported = await page.eval('__vg.supported');
  console.log(`     Web Serial in headless Chrome: ${supported ? 'present' : 'absent'}`);
  const got = await page.eval('__vg.vectorBytes()'), want = vectorBytes();
  if (sabotage) want[100] ^= 1;
  const firstDiff = got.findIndex((b, i) => b !== want[i]);
  ok(got.length === want.length && firstDiff < 0, `the page's own code makes the ${want.length} bytes of vector.h that host-test.c feeds the firmware`, firstDiff < 0 ? undefined : `first difference at byte ${firstDiff}`);
  ok(page.exceptions().length === 0, 'no exception on load', page.exceptions());
  await page.close();

  // 2. no Web Serial
  page = await c.open(url, 'delete Navigator.prototype.serial;');
  await page.until('window.__vg');
  const ns = await page.eval('({ s: __vg.supported, shown: !document.querySelector("#nosupport").hidden, off: document.querySelector("#connect").disabled, text: document.querySelector("#nosupport").textContent })');
  ok(!ns.s && ns.shown && ns.off, 'without Web Serial the page says Chrome or Edge on a desktop is needed, and Connect is off', ns.text);
  await page.close();

  // 3. a fake port and a fake Pico
  page = await c.open(url, FAKE);
  await page.until('window.__vg && window.__fake');
  await page.eval(PICO);
  await page.eval('document.querySelector("#connect").click()');
  ok(await page.until('__vg.link !== null && !document.querySelector("#go").disabled', 3000), 'Connect opens the (fake) port and enables Start');
  await page.eval('document.querySelector("#go").click()');
  const t0 = Date.now();
  await sleep(2500);
  const secs = (Date.now() - t0) / 1000;
  const fake = await page.eval('({ written: __fake.written, signals: __fake.signals, picoOffset: __fake.picoOffset })');
  const frames = [];
  let broken = null;
  const rd = streamReader({ onFrame: (u8) => frames.push(decode(u8)), onError: (e) => { broken = e; } });
  rd.push(Uint8Array.from(fake.written));
  ok(!broken && rd.pending === 0 && frames.length > 0 && frames.every((f) => f.ok), 'everything written is whole length-prefixed frames that decode', { frames: frames.length, broken, pending: rd.pending, bad: frames.filter((f) => !f.ok).length });
  ok(JSON.stringify(fake.signals) === JSON.stringify([{ dataTerminalReady: false }, { dataTerminalReady: true }]), 'DTR is dropped and raised on open, so the firmware restarts its byte stream', fake.signals);
  const fs = frames.filter((f) => f.ok).map((f) => f.frame);
  const firstSamples = fs.findIndex((f) => f.type === SAMPLES), maps = fs.filter((f) => f.type === MAP);
  ok(maps.length >= 2 && fs.findIndex((f) => f.type === MAP) < firstSamples, 'both MAPs go before the first SAMPLES', maps.map((m) => m.json.name));
  ok(maps.some((m) => m.json.channels.map((x) => x.name).join() === 'ramp1,sine2,square3,ramp4'), 'the samples map has the four DAC channels');
  const samples = fs.filter((f) => f.type === SAMPLES), rate = samples.length / secs;
  ok(rate > 70 && rate < 115, 'SAMPLES at about 100 frames a second (k 10 at 1 kHz)', `${rate.toFixed(1)} a second`);
  const gaps = samples.slice(1).filter((f, i) => f.seq !== samples[i].seq + samples[i].values.length).length;
  ok(gaps === 0, 'sample seqs run on with no gap', gaps);
  ok(fs.some((f) => f.type === EVENTS), 'gate EVENTS go out too');
  const pings = fs.filter((f) => f.type === PING), clocks = fs.filter((f) => f.type === CLOCK);
  ok(pings.length >= 6, 'PINGs four times a second', pings.length);
  const wantOffset = fake.picoOffset + 20000 + (sabotage ? 1000 : 0), clk = clocks[0];
  ok(clk && clk.stream === 0 && Math.abs(clk.offset - wantOffset) < 500, 'CLOCK for every stream carries the Pico offset plus 20 ms (delay 40 over the firmware 20)', clk ? `${((clk.offset - wantOffset) / 1000).toFixed(3)} ms from it` : 'no CLOCK');
  await page.until('__vg.st.status && __vg.st.reports.size', 3000);
  const shown = await page.eval('({ pico: document.querySelector("#pico").textContent, rep: document.querySelector("#reports").textContent, link: document.querySelector("#link").textContent })');
  ok(/I2Cok/.test(shown.pico) && /DAC writes99/.test(shown.pico), 'the Pico status is shown (I2C ok, DAC writes)', shown.pico.slice(0, 80));
  ok(/^7\b|^73/.test(shown.rep) && shown.rep.includes('1234') && shown.rep.includes('0.45'), 'the REPORT row is shown (lost 3, late 2, jitter 0.45 ms, highest 1234)', shown.rep);
  ok(/round trip, ms\d/.test(shown.link), 'the PONG round trip is shown', shown.link.match(/round trip, ms[\d.]+/)?.[0]);
  await page.eval('document.querySelector("#go").click()');
  await page.eval('document.querySelector("#connect").click()');
  await sleep(300);
  ok(await page.eval('!__vg.running && __vg.link === null'), 'Stop and Disconnect close the port');
  ok(page.exceptions().length === 0, 'no exception through connect, run and disconnect', page.exceptions());
  await page.close();

  // 4. relay mode, through web/serve.mjs's own room (no outside server): send.html sends, this page forwards to the port.
  const ws = url.replace(/^http/, 'ws').replace(/\/web\/serial\.html$/, '/ws');
  page = await c.open(`${url}?relay=${encodeURIComponent(ws)}`, FAKE);
  await page.until('window.__vg && window.__fake');
  await page.eval(PICO);
  await page.eval('document.querySelector("#connect").click()');
  await page.until('!document.querySelector("#go").disabled', 3000);
  await page.eval('document.querySelector("#go").click()');
  await page.until('__vg.st.relay && __vg.st.relay.state === "open"', 5000);
  const send = await c.open(url.replace('serial.html', 'send.html?start'));
  await send.until('window.__vg && __vg.st.state === "sending"', 5000);
  await sleep(3000);
  const sendStream = await send.eval('__vg.stream');
  const relayed = await page.eval('({ written: __fake.written, picoOffset: __fake.picoOffset })');
  const rf = [];
  streamReader({ onFrame: (u8) => rf.push(decode(u8)) }).push(Uint8Array.from(relayed.written));
  const rfs = rf.filter((f) => f.ok).map((f) => f.frame);
  const fwd = rfs.filter((f) => f.type === SAMPLES && f.stream === sendStream);
  ok(rf.every((f) => f.ok) && fwd.length > 100, "relay: send.html's SAMPLES are forwarded to the port, framed", fwd.length);
  ok(rfs.some((f) => f.type === MAP && f.stream === sendStream), "relay: and its MAP");
  const rclk = rfs.filter((f) => f.type === CLOCK);
  const two = rclk.find((f) => f.stream === sendStream);
  // Both pages share one clock here, so the sender's leg is about 0 and the CLOCK is the Pico leg plus 60 ms.
  ok(two && Math.abs(two.offset - (relayed.picoOffset + 60000)) < 3000, 'relay: CLOCK for that stream is the two legs summed, plus the delay of 80 over 20', two ? `${((two.offset - relayed.picoOffset - 60000) / 1000).toFixed(2)} ms from it` : 'none');
  ok(!rclk.some((f) => f.stream === 0), 'relay: no CLOCK for stream 0, which would mistime remote streams');
  ok(page.exceptions().length === 0 && send.exceptions().length === 0, 'relay: no exception on either page', [...page.exceptions(), ...send.exceptions()]);
  await send.close();
  await page.close();
} catch (e) {
  ok(false, 'check threw', e.message);
} finally {
  await c.close();
  cleanup();
}
console.log(`\n${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
