// node firmware/linux/test.mjs [path/to/vgrx] [--seconds 8]
// vgrx end to end over UDP on 127.0.0.1, its I2C writes going to a log (--i2c-dry --i2c-log) and checked:
//   stream: tools/send.mjs --gate, signals ramp,sine,square,off: 0 lost, 0 late unless the host stalled, PONGs and CLOCK seen, events fired,
//     every write a 4 channel Multi-Write, the off channel always code 0, the square only 0 or 4095 (both seen), the
//     sine spanning the range, about one write per update while the ramp moves;
//   known: a sender here holds four known values on four ranges; the last write must be multiWrite(dacCode(...));
//   loss: send.mjs --loss 5 must show up as lost > 0, so the lost count can fail.
//   gp known: three GP8413 boards hold six known values; every write must be the bytes DFRobot_GP8XXX would send.
//   gp stream: send.mjs into two GP8413 boards: 0 lost, the range set once a board, codes moving, about one write per update.
//   fb value: send.mjs stops; per channel fallbacks (a value after --stale, a value after its own 500 ms, hold, rest with
//     no rest) land at their times, and SIGTERM writes them once more. fb rest: GP8413 boards go to the map's rest after
//     --stale, SIGINT writes it once. fb hold: no fallback set, nothing written after the sender stops, status says stale.
// Exits 1 on any failed check. Runs on Linux only (a container or the Pi), never on the managed Mac.
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
  check(w.length === 1 && d.exitwrites === 0, `known: ${w.length} write for a value that never changes, ${d.exitwrites} at exit (no fallback set)`);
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

// GP8413 (DFRobot DFR1073). The bytes DFRobot_GP8XXX.cpp sends (github.com/DFRobot/DFRobot_GP8XXX at 0fcd909):
// setDACOutRange writes register 0x01 with 0x11 (10 V) or 0x00 (5 V); setDACOutVoltage clamps to 0x7FFF, shifts the
// 15 bit code left by one and sendData writes it low byte first at 0x02 (VOUT0), 0x04 (VOUT1), or 4 bytes at 0x02 (both).
const gpLog = (log) => (existsSync(log) ? readFileSync(log, 'utf8') : '').trim().split('\n').filter(Boolean).map((l) => l.split(' ').slice(1).join(' '));
const gpCode = (x, min, max) => { const t = (x - min) / (max - min); return t >= 1 ? 32767 : t > 0 ? Math.round(t * 32767) : 0; };

async function gpKnownRun() {
  port++;
  const log = join(dir, 'gp-known.log');
  // Unit V passes volts through: 0, 2.5, 5, 10 V on 0 to 10 V boards, 2.5 V on a 0 to 5 V board. Channel 5 is in mV
  // with min -5 and max 5, so its range maps onto the board's full scale.
  const chans = [0, 2.5, 5, 10].map((v, i) => ({ name: `v${i}`, unit: 'V', min: 0, max: 10 }));
  chans.push({ name: 'v4', unit: 'V', min: 0, max: 10 }, { name: 'mv', unit: 'mV', min: -5, max: 5 });
  const values = [0, 2.5, 5, 10, 2.5, 5];
  const want = [ // written out by hand from the library code above, not computed by vgrx's formula
    '@58 01 11', '@58 02 00 00 00 40',  // 0 V: code 0; 2.5 V: 8192, << 1 = 0x4000
    '@59 01 11', '@59 02 00 80 fe ff',  // 5 V: 16384, << 1 = 0x8000; 10 V: 32767, << 1 = 0xfffe
    '@5a 01 00', '@5a 02 00 80', '@5a 04 fe ff', // 0 to 5 V, write=each: 2.5 V is 16384; 5 of -5..5 is 32767
  ];
  check(gpCode(2.5, 0, 10) === 8192 && gpCode(5, 0, 10) === 16384 && gpCode(10, 0, 10) === 32767 && gpCode(2.5, 0, 5) === 16384,
    'gp known: the expected codes are 0, 8192, 16384, 32767, and 16384 for 2.5 V on 0 to 5 V');
  const map = samplesMap({ name: 'gp', rate: 1000, channels: chans });
  const rx = vgrx(log, 3, ['--gp8413', 'addr=0x58', '--gp8413', 'addr=0x59', '--gp8413', 'addr=0x5a,range=5,channels=4-5,write=each']);
  await pause(300);
  const sock = dgram.createSocket('udp4'), send = (b) => sock.send(b, port, '127.0.0.1');
  const b = sampleBatcher({ stream: 78, mapId: 1, map, k: 10, send });
  send(encode({ type: MAP, stream: 78, seq: 0, clock: nowUs(), map: 1, json: map }));
  const t0 = nowUs();
  for (let i = 0; i < 1500; i++) {
    while (nowUs() < t0 + i * 1000) await pause(1);
    b.push(values, t0 + i * 1000);
  }
  b.flush();
  sock.close();
  const r = await rx, d = done(r.out), w = gpLog(log);
  console.log(`gp known: ${r.out.trim()}`);
  check(d.lost === 0 && d.late === 0, `gp known: lost ${d.lost}, late ${d.late}`);
  check(JSON.stringify(w) === JSON.stringify(want), `gp known: writes ${w.join(' | ')}, want ${want.join(' | ')}`);
  check(d.ranges === 3 && d.writes === 3, `gp known: ${d.ranges} range writes and ${d.writes} updates for three boards holding still`);
}

async function gpStreamRun() {
  port++;
  const log = join(dir, 'gp-stream.log');
  const rx = vgrx(log, SECS + 2, ['--gp8413', 'bus=1,addr=0x58,range=10,channels=0-1', '--gp8413', 'addr=0x59']);
  await pause(300);
  const tx = await run(process.execPath, [join(REPO, 'tools/send.mjs'), '--to', `127.0.0.1:${port}`, '--seconds', String(SECS),
    '--signals', 'ramp,sine,square,off', '--quiet', '--json']);
  const r = await rx, d = done(r.out), sent = JSON.parse(tx.out.trim().split('\n').pop());
  console.log(`gp stream: ${r.out.trim()}`);
  check(r.code === 0 && d.frames > 0, `gp stream: vgrx ran and took ${d.frames} frames`);
  check(d.lost === 0 && d.rejected === 0 && (d.late === 0 || (d.overruns > 0 && d.late <= sent.samples / 50)),
    `gp stream: lost ${d.lost}, rejected ${d.rejected}, late ${d.late} with ${d.overruns} tick overruns`);
  const w = gpLog(log).map((l) => l.split(' ')), at = (a) => w.filter((x) => x[0] === a);
  const ranges = w.filter((x) => x[1] === '01'), data = w.filter((x) => x[1] === '02');
  check(ranges.length === 2 && ranges.every((x) => x[2] === '11') && w.length === ranges.length + data.length && data.every((x) => x.length === 6),
    `gp stream: ${ranges.length} range writes (0x11, 10 V), ${data.length} data writes, each 0x02 and four bytes`);
  check(at('@58')[0]?.[1] === '01' && at('@59')[0]?.[1] === '01', 'gp stream: each board gets its range before its first code');
  const code = (x, k) => (parseInt(x[3 + 2 * k], 16) << 8 | parseInt(x[2 + 2 * k], 16)) >> 1;
  const a = data.filter((x) => x[0] === '@58'), b = data.filter((x) => x[0] === '@59');
  // send.mjs's channels are unit V from 0 to 1, so on a 10 V board they span codes 0 to 3277 (1 V).
  const ramp = a.map((x) => code(x, 0)), sine = a.map((x) => code(x, 1)), sq = new Set(b.map((x) => code(x, 0)));
  check(a.length > SECS * 900, `gp stream: ${(a.length / SECS).toFixed(0)} writes a second to 0x58 while the ramp moves (cap 1000)`);
  check(new Set(ramp).size > 500 && Math.max(...ramp) > 3200 && Math.max(...ramp) <= 3277 && Math.min(...sine) < 50 && Math.max(...sine) > 3200,
    `gp stream: ramp ${new Set(ramp).size} distinct codes up to ${Math.max(...ramp)}, sine ${Math.min(...sine)} to ${Math.max(...sine)} (1 V is 3277)`);
  check(sq.size === 2 && sq.has(0) && sq.has(3277) && b.every((x) => code(x, 1) === 0) && b.length < a.length / 10,
    `gp stream: 0x59 square only ${[...sq].join(' and ')}, off always 0, ${b.length} writes (only on change)`);
  check(d.writes === data.length, `gp stream: vgrx counted ${d.writes} updates, the log has ${data.length}`);
}

// Fallbacks (PROTOCOL.md 6.3). vgrx runs until a signal here, so the exit write is seen; its log lines carry the time.
function vgrxUntil(log, extra) {
  const p = spawn(BIN, ['--port', String(port), '--i2c-dry', '--i2c-log', log, ...extra], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { out += d; });
  const closed = new Promise((ok) => p.on('close', (code) => ok({ code, out })));
  return { stop: (sig) => { p.kill(sig); return closed; } };
}
const timed = (log) => (existsSync(log) ? readFileSync(log, 'utf8') : '').trim().split('\n').filter(Boolean).map((l) => { const [t, ...h] = l.split(' '); return { t: Number(t) / 1000, h }; });
// The live writes end where the log first pauses for over 250 ms: the ramp writes about every ms while it plays.
const liveEnd = (w) => { const i = w.findIndex((x, k) => k + 1 < w.length && w[k + 1].t - x.t > 250); return i < 0 ? w.length - 1 : i; };

// MCP4728, send.mjs for 3 s: ch0 to 0.25 after --stale 1000, ch1 hold, ch2 to 0.75 after 500 ms, ch3 rest with no rest
// in send.mjs's map (so hold). Then SIGTERM: the fallback codes once more. The codes are dacCode's on 0 to 1.
async function fbValueRun() {
  port++;
  const log = join(dir, 'fb-value.log');
  const rx = vgrxUntil(log, ['--quiet', '--stale', '1000', '--fallback', 'rest', '--fallback-ch', '0=0.25', '--fallback-ch', '1=hold', '--fallback-ch', '2=0.75@500']);
  await pause(300);
  await run(process.execPath, [join(REPO, 'tools/send.mjs'), '--to', `127.0.0.1:${port}`, '--seconds', '3', '--signals', 'ramp,sine,square,off', '--quiet']);
  await pause(1600);
  const r = await rx.stop('SIGTERM'), d = done(r.out), w = timed(log).map((x) => ({ ...x, c: codes(x.h.map((h) => parseInt(h, 16))) }));
  const L = liveEnd(w), last = w[L], after = w.slice(L + 1), v25 = dacCode(0.25, 0, 1), v75 = dacCode(0.75, 0, 1);
  console.log(`fb value: ${r.out.trim()}`);
  console.log(`fb value: last live ${last?.c.join(' ')}, then ${after.map((x) => `+${(x.t - last.t).toFixed(0)} ms ${x.c.join(' ')}`).join(', ')}`);
  check(r.code === 0 && d.lost === 0 && L > 1000, `fb value: vgrx exit ${r.code}, lost ${d.lost}, ${L + 1} live writes`);
  check(after.length === 3, `fb value: ${after.length} writes after the sender stopped (want 3: ch2 at 500 ms, ch0 at 1000 ms, the exit)`);
  const [f1, f2, ex] = after;
  check(f1 && f1.t - last.t >= 400 && f1.t - last.t <= 600 && f1.c.join() === [last.c[0], last.c[1], v75, last.c[3]].join(),
    `fb value: ch2 to ${v75} (0.75) ${f1 ? (f1.t - last.t).toFixed(0) : '?'} ms after the last live write, the rest unchanged`);
  check(f2 && f2.t - last.t >= 900 && f2.t - last.t <= 1100 && f2.c.join() === [v25, last.c[1], v75, last.c[3]].join(),
    `fb value: ch0 to ${v25} (0.25) ${f2 ? (f2.t - last.t).toFixed(0) : '?'} ms after, ch1 held at ${last?.c[1]}, ch3 held (no rest)`);
  check(ex && ex.c.join() === [v25, last.c[1], v75, last.c[3]].join() && d.exitwrites === 1 && d.writes === w.length,
    `fb value: SIGTERM wrote the fallbacks once (exitwrites ${d.exitwrites}, ${ex?.c.join(' ')})`);
}

// Two GP8413 boards, a sender with rest in its map, --fallback rest --stale 600, then SIGINT. VOUT1 of 0x59 has no
// rest and holds. Channel 3 moves in the last 100 ms, so the last live write marks when the sender stopped.
async function fbRestRun() {
  port++;
  const log = join(dir, 'fb-rest.log');
  const chans = [{ name: 'a', unit: 'V', min: 0, max: 10, rest: 1.5 }, { name: 'b', unit: 'V', min: 0, max: 10, rest: 0 },
    { name: 'c', unit: 'mV', min: -5, max: 5, rest: 2.5 }, { name: 'd', unit: 'V', min: 0, max: 10 }];
  const map = samplesMap({ name: 'rest', rate: 1000, channels: chans });
  const rx = vgrxUntil(log, ['--quiet', '--stale', '600', '--fallback', 'rest', '--gp8413', 'addr=0x58', '--gp8413', 'addr=0x59']);
  await pause(300);
  const sock = dgram.createSocket('udp4'), send = (b) => sock.send(b, port, '127.0.0.1');
  const b = sampleBatcher({ stream: 79, mapId: 1, map, k: 10, send });
  send(encode({ type: MAP, stream: 79, seq: 0, clock: nowUs(), map: 1, json: map }));
  const t0 = nowUs();
  for (let i = 0; i < 1000; i++) {
    while (nowUs() < t0 + i * 1000) await pause(1);
    b.push([5, 7, -2.5, i < 900 ? 3 : 4], t0 + i * 1000);
  }
  b.flush();
  sock.close();
  await pause(1200);
  const r = await rx.stop('SIGINT'), d = done(r.out), w = timed(log), lines = w.map((x) => x.h.join(' '));
  // The data bytes: a 15 bit code shifted left one, low byte first (DFRobot_GP8XXX, see the gp runs above).
  const le = (...cs) => cs.map((c) => { const v = c << 1; return `${(v & 0xff).toString(16).padStart(2, '0')} ${(v >> 8).toString(16).padStart(2, '0')}`; }).join(' ');
  const fb58 = `@58 02 ${le(gpCode(1.5, 0, 10), 0)}`, fb59 = `@59 02 ${le(gpCode(2.5, -5, 5), gpCode(4, 0, 10))}`;
  // The step from 3 to 4 V may pass through one interpolated code, so the live part is checked at its start and end.
  const start = ['@58 01 11', `@58 02 ${le(gpCode(5, 0, 10), gpCode(7, 0, 10))}`, '@59 01 11', `@59 02 ${le(gpCode(-2.5, -5, 5), gpCode(3, 0, 10))}`];
  const live = `@59 02 ${le(gpCode(-2.5, -5, 5), gpCode(4, 0, 10))}`, k = lines.indexOf(fb58), tail = [fb58, fb59, fb58, fb59];
  console.log(`fb rest: ${r.out.trim()}`);
  check(r.code === 0 && d.lost === 0, `fb rest: vgrx exit ${r.code}, lost ${d.lost}`);
  check(JSON.stringify(lines.slice(0, 4)) === JSON.stringify(start) && k > 4 && lines[k - 1] === live && JSON.stringify(lines.slice(k)) === JSON.stringify(tail),
    `fb rest: writes ${lines.join(' | ')}; want ${start.join(' | ')} ... ${live} | ${tail.join(' | ')}`);
  const gap = k > 0 ? w[k].t - w[k - 1].t : NaN;
  check(gap >= 450 && gap <= 700, `fb rest: the rest values ${gap.toFixed(0)} ms after the last live write (--stale 600, less the 20 ms delay)`);
  check(d.exitwrites === 2, `fb rest: SIGINT wrote each board's fallback once (exitwrites ${d.exitwrites})`);
}

// No fallback flags: hold. send.mjs for 2 s, --stale 300 --forget 2000, past both, then SIGTERM. Nothing is written after
// the sender stops, not at exit either, and the status line says the stream is stale and held.
async function fbHoldRun() {
  port++;
  const log = join(dir, 'fb-hold.log');
  const rx = vgrxUntil(log, ['--stale', '300', '--forget', '2000']);
  await pause(300);
  await run(process.execPath, [join(REPO, 'tools/send.mjs'), '--to', `127.0.0.1:${port}`, '--seconds', '2', '--signals', 'ramp', '--quiet']);
  await pause(2600);
  const r = await rx.stop('SIGTERM'), d = done(r.out), w = timed(log), L = liveEnd(w);
  const stale = r.out.split('\n').find((l) => / stale [\d.]+ s: ch0 hold/.test(l));
  console.log(`fb hold: ${stale ?? '(no stale status line)'}`);
  check(r.code === 0 && L === w.length - 1 && w.length > 1000 && d.exitwrites === 0,
    `fb hold: ${w.length} writes, ${w.length - 1 - L} after the sender stopped, exitwrites ${d.exitwrites}`);
  check(!!stale, 'fb hold: the status line says the stream is stale and ch0 holds');
}

try { await streamRun(); await knownRun(); await lossRun(); await gpKnownRun(); await gpStreamRun(); await fbValueRun(); await fbRestRun(); await fbHoldRun(); }
finally { rmSync(dir, { recursive: true, force: true }); }
console.log(failed ? `${failed} checks failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
