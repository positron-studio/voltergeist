// node test/e2e/midi.mjs [--dev /dev/snd/midiC0D3] [--seconds 8] [--sabotage]
// receive --midi into a VIRTUAL ALSA port (snd-virmidi) and aseqdump on the same port's sequencer client, with
// send --gate as the source. Linux only, alsa-utils needed; refuses any device whose card is not VirMIDI, so it never
// writes to an instrument. Checks from what aseqdump printed: every coarse CC n (1 to 4) followed by its fine CC n + 32
// on MIDI channel 1, the 14 bit values (square only 0 and 16383, sine spanning the range, the two ramps rising and
// equal), at most --midi-rate pairs a second per output (default 100), and the gate as note 60 on and off at 2 Hz.
// --sabotage swaps channels 2 and 3 with --midi-map, and passes only if a check catches it. Exits 1 on a failure.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2), arg = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const DEV = arg('--dev', '/dev/snd/midiC0D3'), SECS = Number(arg('--seconds', 8)), SABOTAGE = argv.includes('--sabotage');

const m = /^\/dev\/snd\/midiC(\d+)D(\d+)$/.exec(DEV);
if (!m) throw new Error(`--dev is /dev/snd/midiC<card>D<device>, not ${DEV}`);
const card = readFileSync(`/proc/asound/card${m[1]}/id`, 'utf8').trim();
if (card !== 'VirMIDI') throw new Error(`refusing ${DEV}: card ${m[1]} is ${card}, not VirMIDI (load snd-virmidi; never a real device)`);
const clients = readFileSync('/proc/asound/seq/clients', 'utf8');
const cm = new RegExp(`Client\\s+(\\d+) : "Virtual Raw MIDI ${m[1]}-${m[2]}"`).exec(clients);
if (!cm) throw new Error(`no sequencer client "Virtual Raw MIDI ${m[1]}-${m[2]}" in /proc/asound/seq/clients`);
const PORT = `${cm[1]}:0`;

const procs = [];
const start = (cmd, args) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  procs.push(p);
  return { p, get out() { return out; }, done: new Promise((r) => p.on('close', (code) => r(code))) };
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
process.on('exit', () => procs.forEach((p) => p.exitCode === null && p.kill()));

console.log(`midi: ${DEV} (card ${m[1]} ${card}), sequencer port ${PORT}${SABOTAGE ? ', sabotage: channels 2 and 3 swapped' : ''}`);
const dump = start('aseqdump', ['-p', PORT]);
await pause(300);
const port = 39500 + (process.pid % 400);
const rx = start(process.execPath, [join(REPO, 'tools/receive.mjs'), '--port', String(port), '--midi', DEV, '--seconds', String(SECS + 2), '--quiet',
  ...(SABOTAGE ? ['--midi-map', '0:cc1@1,1:cc2@1,2:cc4@1,3:cc3@1'] : [])]);
await pause(300);
const tx = start(process.execPath, [join(REPO, 'tools/send.mjs'), '--to', `127.0.0.1:${port}`, '--seconds', String(SECS), '--gate', '--quiet']);
await tx.done; await rx.done; await pause(300);
dump.p.kill(); await dump.done;

// " 19:0   Control change          0, controller 1, value 64" and "Note on   0, note 60, velocity 127"
const msgs = [];
for (const line of dump.out.split('\n')) {
  let x;
  if ((x = /Control change\s+(\d+), controller (\d+), value (\d+)/.exec(line))) msgs.push({ k: 'cc', ch: +x[1], n: +x[2], v: +x[3] });
  else if ((x = /Note (on|off)\s+(\d+), note (\d+)(?:, velocity (\d+))?/.exec(line))) msgs.push({ k: x[1], ch: +x[2], n: +x[3], v: +(x[4] ?? 0) });
  else if (/^\s*\d+:\d+\s+\S/.test(line)) msgs.push({ k: 'other', line: line.trim() });
}
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };
const ccs = msgs.filter((x) => x.k === 'cc'), notes = msgs.filter((x) => x.k === 'on' || x.k === 'off');
check(msgs.length > 0, `aseqdump saw ${msgs.length} messages: ${ccs.length} CC, ${notes.length} notes, ${msgs.filter((x) => x.k === 'other').length} other`);
check(msgs.every((x) => x.k !== 'other'), `only CC and note messages${msgs.find((x) => x.k === 'other') ? `, first other: ${msgs.find((x) => x.k === 'other').line}` : ''}`);
check(ccs.every((x) => x.ch === 0), 'every CC on MIDI channel 1 (aseqdump shows 0)');

// Pairs: coarse n in 1..4, then fine n + 32 right after it.
const pairs = { 1: [], 2: [], 3: [], 4: [] };
let broken = 0;
for (let i = 0; i < ccs.length; i++) {
  const a = ccs[i], b = ccs[i + 1];
  if (a.n >= 1 && a.n <= 4 && b && b.n === a.n + 32) { pairs[a.n].push((a.v << 7) | b.v); i++; } else broken++;
}
check(broken === 0, `every coarse CC 1 to 4 followed by its fine CC 33 to 36 (${broken} out of pair)`);
const span = (a) => (a.length ? [Math.min(...a), Math.max(...a)] : [NaN, NaN]);
// A ramp wraps from near the top to near 0. The receiver interpolates between consecutive samples (PROTOCOL.md 6; only
// interp "hold" channels step), so a wrap may pass through one value in between. That value can itself land under 10 %
// (16340, 802, 49), and the drop after it is still the wrap. Any other step down is a fault.
function steps(a) {
  const top = 16383 * 0.9, bottom = 16383 * 0.1, backs = [];
  let wraps = 0;
  for (let i = 1; i < a.length; i++) {
    if (a[i] >= a[i - 1]) continue;
    if (a[i - 1] > top && (a[i] < bottom || a[i + 1] < bottom)) { wraps++; if (a[i + 1] < a[i]) i++; }
    else backs.push(a[i - 1] - a[i]);
  }
  return { wraps, backs };
}
const rises = (a) => steps(a).wraps, backs = (a) => steps(a).backs;
const sq = new Set(pairs[3]);
check(sq.size === 2 && sq.has(0) && sq.has(16383), `CC 3/35 (square3) only ${[...sq].slice(0, 6).join(', ')}${sq.size > 6 ? ', ...' : ''}`);
const [slo, shi] = span(pairs[2]);
check(slo < 200 && shi > 16183, `CC 2/34 (sine2) spans ${slo} to ${shi}`);
check(pairs[1].length > 0 && rises(pairs[1]) <= SECS + 1 && !backs(pairs[1]).length, `CC 1/33 (ramp1) rises, ${rises(pairs[1])} wraps in ${SECS} s, steps back ${JSON.stringify(backs(pairs[1]).slice(0, 8))}`);
check(rises(pairs[4]) <= SECS + 1 && !backs(pairs[4]).length && JSON.stringify(span(pairs[4])) === JSON.stringify(span(pairs[1])), `CC 4/36 (ramp4) rises like ramp1, ${rises(pairs[4])} wraps, span ${span(pairs[4]).join(' to ')}`);
for (const n of [1, 2, 4]) {
  const rate = pairs[n].length / SECS;
  check(rate > 100 && rate <= 510, `CC ${n} at ${rate.toFixed(0)} pairs a second (cap 500)`);
}
const on = notes.filter((x) => x.k === 'on'), off = notes.filter((x) => x.k === 'off');
check(notes.every((x) => x.n === 60 && x.ch === 0) && notes.every((x, i) => x.k === (i % 2 ? 'off' : 'on')),
  `gate as note 60 on and off in turn on MIDI channel 1 (${on.length} on, ${off.length} off)`);
check(Math.abs(on.length - SECS * 2) <= 2 && Math.abs(off.length - SECS * 2) <= 2, `gate at 2 Hz: ${on.length} on, ${off.length} off in ${SECS} s`);

if (SABOTAGE) { console.log(failed ? `sabotage CAUGHT by ${failed} checks` : 'sabotage NOT caught'); process.exit(failed ? 0 : 1); }
console.log(failed ? `${failed} checks failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
