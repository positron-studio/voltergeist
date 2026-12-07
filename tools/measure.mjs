// node tools/measure.mjs [--seconds 20] [--rate 1000] [--channels 4] [--batch 10] [--redundant [r]] [--loss 0]
//   [--delay 20] [--format f32] [--gate]
// One loopback run: starts receive.mjs and send.mjs as child processes on this machine, then prints loss, delay p50 and
// p99, jitter and what redundancy recovered. Both children are stopped on every way out.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from './args.mjs';

const o = parseArgs(process.argv.slice(2), { seconds: 20, rate: 1000, channels: 4, batch: 10, redundant: 0, loss: 0, delay: 20,
  format: 'f32', gate: false, port: 0, seed: 1 }, import.meta.url);
const port = o.port || 20000 + Math.floor(Math.random() * 20000);
const dir = mkdtempSync(join(tmpdir(), 'measure-')), file = join(dir, 'rx.json');
const here = new URL('.', import.meta.url).pathname;
const kids = [];
const run = (script, args) => {
  const p = spawn(process.execPath, [join(here, script), ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  kids.push(p);
  return new Promise((resolve) => p.on('exit', (code) => resolve({ code, out })));
};
const cleanup = () => { for (const k of kids) if (k.exitCode === null) k.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); };
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));

const rxDone = run('receive.mjs', ['--port', port, '--delay', o.delay, '--json', file, '--quiet'].map(String));
await new Promise((r) => setTimeout(r, 300));
const sendArgs = ['--to', `127.0.0.1:${port}`, '--rate', o.rate, '--channels', o.channels, '--batch', o.batch, '--loss', o.loss,
  '--format', o.format, '--seconds', o.seconds, '--seed', o.seed, '--quiet', '--json'].map(String);
if (o.redundant) sendArgs.push('--redundant', String(o.redundant === true ? o.batch : o.redundant));
if (o.gate) sendArgs.push('--gate');
const tx = await run('send.mjs', sendArgs);
kids.find((k) => k.spawnargs.some((a) => a.endsWith('receive.mjs')))?.kill('SIGTERM');
await rxDone;

const sent = JSON.parse(tx.out.trim().split('\n').at(-1));
const rx = JSON.parse(readFileSync(file, 'utf8'));
const s = rx.streams.find((x) => x.kind === 'samples') ?? {};
const f = (x, d = 2) => (x === undefined || x === null ? '-' : Number(x).toFixed(d));
const rows = [
  ['setup', `${o.rate} Hz, ${o.channels} ch ${o.format}, batch ${o.batch}, redundant ${sent.redundant}, loss ${o.loss} %, delay ${o.delay} ms, ${o.seconds} s`],
  ['frames sent / dropped by --loss', `${sent.frames} / ${sent.dropped}`],
  ['samples sent / received', `${sent.samples} / ${s.received}`],
  ['samples lost', `${s.lost} (${f((100 * s.lost) / Math.max(1, s.expected), 3)} %)`],
  ['recovered by redundancy', `${s.recovered}`],
  [`late at ${o.delay} ms`, `${s.late} (${f((100 * s.late) / Math.max(1, s.received), 3)} % of received)`],
  ['delay per sample, clock to arrival, ms', s.delayMs ? `p50 ${f(s.delayMs.p50, 3)}  p95 ${f(s.delayMs.p95, 3)}  p99 ${f(s.delayMs.p99, 3)}  max ${f(s.delayMs.max, 3)}` : '-'],
  ['wire per frame, last sample to arrival, ms', s.wireMs ? `p50 ${f(s.wireMs.p50, 3)}  p99 ${f(s.wireMs.p99, 3)}  max ${f(s.wireMs.max, 3)}` : '-'],
  ['jitter (RFC 3550), ms', f(s.jitterMs, 3)],
  ['clock offset estimate, ms', s.offset ? `${f(s.offset.value / 1000, 3)} (${s.offset.how}), rtt ${f(sent.clock?.rtt / 1000, 3)}` : '-'],
  ['bytes per second on the wire (payload)', f(sent.bytes / o.seconds, 0)],
];
if (o.gate) { const g = rx.streams.find((x) => x.kind === 'events'); rows.push(['gate events received / lost / fired', `${g?.received} / ${g?.lost} / ${rx.eventsFired}`]); }
if (Object.keys(rx.rejected).length) rows.push(['rejected frames', JSON.stringify(rx.rejected)]);
const w = Math.max(...rows.map((r) => r[0].length));
for (const [k, v] of rows) console.log(`${k.padEnd(w)}  ${v}`);
