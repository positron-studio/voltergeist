// node firmware/linux/test.mjs [path/to/vgrx] [--seconds 8]
// vgrx end to end over UDP on 127.0.0.1, its I2C writes going to a log (--i2c-dry --i2c-log) and checked:
//   stream: tools/send.mjs --gate, signals ramp,sine,square,off: 0 lost, 0 late unless the host stalled, PONGs and CLOCK seen, events fired,
//     every write a 4 channel Multi-Write, the off channel always code 0, the square only 0 or 4095 (both seen), the
//     sine spanning the range, about one write per update while the ramp moves;
//   known: a sender here holds four known values on four ranges; the last write must be multiWrite(dacCode(...));
//   loss: send.mjs --loss 5 must show up as lost > 0, so the lost count can fail.
// Exits 1 on any failed check. Runs on Linux only (a container or the Pi), never on the managed Mac.
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encode, MAP, samplesMap, sampleBatcher, nowUs } from '../../src/index.mjs';
import { dacCode, multiWrite } from '../../src/mcp4728.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const BIN = resolve(argv.find((a) => !a.startsWith('--') && !/^\d+$/.test(a)) ?? join(REPO, 'firmware/linux/vgrx'));
const SECS = Number(argv[argv.indexOf('--seconds') + 1]) || 8;
const dir = mkdtempSync(join(tmpdir(), 'vgrx-test-'));
let failed = 0, port = 39000 + (process.pid % 2000);
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

function run(cmd, args) {
  return new Promise((done) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => done({ code, out }));
  });
}
const done = (out) => Object.fromEntries((/vgrx done (.*)/.exec(out)?.[1] ?? '').split(' ').map((kv) => kv.split('=')).map(([k, v]) => [k, Number(v)]));
const writes = (log) => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ').slice(1).map((h) => parseInt(h, 16)));
const codes = (w) => [0, 1, 2, 3].map((c) => ((w[3 * c + 1] & 0x0f) << 8) | w[3 * c + 2]);
const vgrx = (log, secs, extra = []) => run(BIN, ['--port', String(port), '--i2c-dry', '--i2c-log', log, '--seconds', String(secs), '--quiet', ...extra]);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function streamRun() {
  port++;
  const log = join(dir, 'stream.log');
  const rx = vgrx(log, SECS + 2);
  await pause(300);
  const tx = await run(process.execPath, [join(REPO, 'tools/send.mjs'), '--to', `127.0.0.1:${port}`, '--seconds', String(SECS),
    '--gate', '--signals', 'ramp,sine,square,off', '--quiet', '--json']);
  const r = await rx, d = done(r.out), sent = JSON.parse(tx.out.trim().split('\n').pop());
  console.log(`stream: ${r.out.trim()}`);
  console.log(`stream: send ${sent.samples} samples, report ${JSON.stringify(sent.report)}`);
  check(r.code === 0 && d.frames > 0, `stream: vgrx ran and took ${d.frames} frames`);
  // A host that stalls the process over 10 ms (a busy container VM) makes late samples, and vgrx counts that stall as a
  // tick overrun. So late must be 0 unless an overrun was seen, and then under 2 %. Lost must be 0 either way.
  check(d.lost === 0 && d.rejected === 0 && (d.late === 0 || (d.overruns > 0 && d.late <= sent.samples / 50)),
    `stream: lost ${d.lost}, rejected ${d.rejected}, late ${d.late} with ${d.overruns} tick overruns (late allowed only after an overrun)`);
  check(sent.report && sent.report.lost === 0, `stream: send saw vgrx's REPORT, lost ${sent.report?.lost}`);
  check(d.pings > 0 && d.clocks > 0 && sent.clock, `stream: ${d.pings} PINGs answered, ${d.clocks} CLOCKs, offset found`);
  check(d.events >= SECS * 2 - 2, `stream: ${d.events} gate events fired`);
  const w = writes(log), c = w.map(codes);
  check(w.length === d.writes && w.every((x) => x.length === 12 && [0, 1, 2, 3].every((k) => x[3 * k] === (0x40 | (k << 1)) && x[3 * k + 1] >> 4 === 0)),
    `stream: ${w.length} writes, each a 4 channel Multi-Write with VDD reference and UDAC 0`);
  check(w.length > SECS * 900, `stream: ${(w.length / SECS).toFixed(0)} writes a second while the ramp moves (cap 1000)`);
  check(c.every((x) => x[3] === 0), 'stream: the off channel is code 0 on every write');
  const sq = new Set(c.map((x) => x[2]));
  check(sq.size === 2 && sq.has(0) && sq.has(4095), `stream: the square is only ${[...sq].join(' and ')}`);
  const sine = c.map((x) => x[1]);
  check(Math.min(...sine) < 50 && Math.max(...sine) > 4045, `stream: the sine spans ${Math.min(...sine)} to ${Math.max(...sine)}`);
}

async function knownRun() {
  port++;
  const log = join(dir, 'known.log');
  const ranges = [[-5, 5], [0, 1], [0, 10], [-1, 1]], values = [-5, 0.5, 2.5, 1];
  const map = samplesMap({ name: 'known', rate: 1000, channels: ranges.map(([min, max], i) => ({ name: `k${i}`, min, max })) });
  const want = Array.from(multiWrite(values.map((v, i) => ({ dac: i, code: dacCode(v, ...ranges[i]) }))));
  const rx = vgrx(log, 3);
  await pause(300);
  const sock = dgram.createSocket('udp4'), send = (b) => sock.send(b, port, '127.0.0.1');
  const b = sampleBatcher({ stream: 77, mapId: 1, map, k: 10, send });
  send(encode({ type: MAP, stream: 77, seq: 0, clock: nowUs(), map: 1, json: map }));
  const t0 = nowUs();
  for (let i = 0; i < 1500; i++) {
    while (nowUs() < t0 + i * 1000) await pause(1);
    b.push(values, t0 + i * 1000);
  }
  b.flush();
  sock.close();
  const r = await rx, d = done(r.out), w = writes(log);
  console.log(`known: ${r.out.trim()}`);
  const last = w.at(-1) ?? [];
  check(d.lost === 0 && d.late === 0, `known: lost ${d.lost}, late ${d.late}`);
  check(JSON.stringify(last) === JSON.stringify(want), `known: codes ${codes(last).join(' ')}, want ${codes(want).join(' ')} (${values.join(', ')})`);
  check(w.length === 1, `known: ${w.length} write for a value that never changes`);
}

async function lossRun() {
  port++;
  const log = join(dir, 'loss.log');
  const rx = vgrx(log, 5);
  await pause(300);
  await run(process.execPath, [join(REPO, 'tools/send.mjs'), '--to', `127.0.0.1:${port}`, '--seconds', '3', '--loss', '5', '--quiet']);
  const d = done((await rx).out);
  check(d.lost > 0, `loss: send --loss 5 shows as lost ${d.lost}`);
}

try { await streamRun(); await knownRun(); await lossRun(); }
finally { rmSync(dir, { recursive: true, force: true }); }
console.log(failed ? `${failed} checks failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
