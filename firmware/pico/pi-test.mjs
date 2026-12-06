// From a Linux host (the Pi): drive the Pico over /dev/ttyACM0 for 15 s with the test signal, ping it, set the clock offset, print its replies. Run from the repository root: node firmware/pico/pi-test.mjs
import { openSync, writeSync, createReadStream, closeSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { testSource, pingFrame, clockFrame, parseStatus, decode, PONG, REPORT, HELLO } from '../../web/serial.mjs';
import { streamReader } from '../../src/stream.mjs';
const DEV = '/dev/ttyACM0', now = () => (performance.timeOrigin + performance.now()) * 1000;
execSync(`stty -F ${DEV} raw -echo 115200`);
const fd = openSync(DEV, 'r+');
const out = (b) => { try { writeSync(fd, b); } catch (e) { console.log('write failed', e.message); } };
let pongs = [], reports = 0, status = null, lastReport = null, frames = 0;
const reader = streamReader({ onError: (e) => console.log('read error', e), onFrame: (bytes) => {
  const d = decode(bytes); frames++; const f = d && d.frame;
  if (!f) return;
  if (f.type === PONG) { const t3 = now(); pongs.push({ rtt: (t3 - f.t0) - (f.clock - f.t1), offset: ((f.t1 - f.t0) + (f.clock - t3)) / 2 }); }
  if (f.type === REPORT) { reports++; if (f.stream === 7000) lastReport = f; }
  if (f.type === HELLO) status = parseStatus(f.name);
} });
const rs = createReadStream(null, { fd, autoClose: false });
rs.on('data', (c) => reader.feed ? reader.feed(c) : reader.push(c));
const src = testSource({ stream: 7000, rate: 1000, k: 10, send: (b) => out(b) });
src.maps(now());
let pseq = 0, cseq = 0;
const pinger = setInterval(() => {
  out(pingFrame(pseq++, now()));
  if (pongs.length >= 3) {
    const fast = pongs.slice().sort((a, b) => a.rtt - b.rtt)[0];
    out(clockFrame(cseq++, now(), fast.offset + 20000, fast.rtt));
  }
}, 500);
const mapper = setInterval(() => src.maps(now()), 1000);
const pump = setInterval(() => src.until(now()), 5);
setTimeout(() => {
  clearInterval(pinger); clearInterval(mapper); clearInterval(pump);
  const r = pongs.map((p) => p.rtt / 1000).sort((a, b) => a - b);
  console.log('frames back', frames, 'pongs', pongs.length, 'rtt ms min/median', r[0]?.toFixed(2), r[Math.floor(r.length / 2)]?.toFixed(2));
  console.log('samples sent', src.samples, 'reports', reports);
  console.log('last report', JSON.stringify(lastReport && { stream: lastReport.stream, lost: lastReport.lost, highest: lastReport.highest, jitter: lastReport.jitter, late: lastReport.late }));
  console.log('status', JSON.stringify(status));
  rs.destroy(); closeSync(fd); process.exit(0);
}, 15000);
