// node test/e2e/osc.mjs [--receiver oscdump|pd|all] [--seconds 6] [--sabotage address|type|range|rate|swap|gate|all]
// receive --osc into real OSC receivers, liblo's oscdump and headless Pure Data, in the vg-e2e container
// (docker build -t vg-e2e test/e2e), with send --gate as the source. Two runs per receiver: changes only (200 Hz cap)
// and --osc-steady 100. Checks addresses, type tags, value ranges, the channel mapping, the rate per address and the
// gate, from what the receiver printed. Exits 1 on any failed check. --sabotage edits a copy inside the container to
// break one thing and passes only if a check catches it (all: every kind, on oscdump).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean)
  .map((a) => { const [k, v] = a.trim().split(/\s+/); return [k, v ?? true]; }));
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SECS = Number(args.seconds ?? 6);
const KINDS = ['address', 'type', 'range', 'rate', 'swap', 'gate'];
const CHANNELS = { '/test/ramp1': (r) => r, '/test/sine2': (r) => 0.5 + 0.5 * Math.sin(2 * Math.PI * r),
  '/test/square3': (r) => ((r * 2) % 1 < 0.5 ? 1 : 0), '/test/ramp4': (r) => r };
const GATE = '/test/gate';

function run(receiver, steady, sabotage = '') {
  const name = `vg-e2e-${process.pid}-${receiver}`;
  const r = spawnSync('docker', ['run', '--rm', '--name', name, '-v', `${REPO}:/repo:ro`, 'vg-e2e',
    'sh', '/repo/test/e2e/osc-run.sh', receiver, String(SECS), String(steady), sabotage], { encoding: 'utf8', timeout: (SECS + 30) * 1000 });
  if (r.status !== 0) throw new Error(`container exited ${r.status}: ${r.stderr || r.error}`);
  const head = r.stdout.split('--- receiver output ---')[0].trim().split('\n');
  const body = r.stdout.split('--- receiver output ---')[1]?.split('--- end ---')[0] ?? '';
  return { versions: head, msgs: parse(receiver, body) };
}

// One message: { t ms, address, types (null where the receiver does not show them), args }.
function parse(receiver, text) {
  const msgs = [];
  for (const line of text.split('\n')) {
    if (receiver === 'oscdump') {
      // eec12b81.dff1f9ac /test/ramp1 f 0.000112   (the timetag is the arrival time, NTP seconds.fraction in hex)
      const m = /^([0-9a-f]{8})\.([0-9a-f]{8}) (\S+) (\S*)\s*(.*)$/.exec(line.trim());
      if (!m) continue;
      const t = (parseInt(m[1], 16) % 100000 + parseInt(m[2], 16) / 2 ** 32) * 1000;
      msgs.push({ t, address: m[3], types: m[4], args: m[5].split(/\s+/).filter(Boolean).map(Number) });
    } else {
      // osc: 1382.31 test ramp1 3.325e-05   (ms since the patch loaded, then the address parts, then the arguments)
      const m = /^osc: (\S+) (.*)$/.exec(line.trim());
      if (!m) continue;
      const parts = m[2].split(' '), firstNum = parts.findIndex((p) => p !== '' && !Number.isNaN(Number(p)));
      const path = firstNum < 0 ? parts : parts.slice(0, firstNum);
      msgs.push({ t: Number(m[1]), address: '/' + path.join('/'), types: null, args: firstNum < 0 ? [] : parts.slice(firstNum).map(Number) });
    }
  }
  return msgs;
}

function check(msgs, steady, receiver) {
  const fails = [], notes = [];
  const fail = (s) => fails.push(s);
  const by = new Map();
  for (const m of msgs) (by.get(m.address) ?? by.set(m.address, []).get(m.address)).push(m);
  // Addresses: exactly the four channels and the gate.
  const want = [...Object.keys(CHANNELS), GATE];
  for (const a of by.keys()) if (!want.includes(a)) fail(`address ${a} is not one of ${want.join(' ')}`);
  for (const a of want) if (!by.has(a)) fail(`no message to ${a}`);
  // Types: one float32 argument everywhere (Pd's oscparse shows no tags, so there it is one number).
  for (const m of msgs) {
    if (m.types !== null && m.types !== 'f') { fail(`type tag ${m.types} on ${m.address}, want f`); break; }
    if (m.args.length !== 1 || !Number.isFinite(m.args[0])) { fail(`${m.address} carries ${m.args.length} arguments, want one number`); break; }
  }
  // Ranges: the test signals are 0..1, the gate 0 or 1.
  for (const [a, list] of by) {
    if (!(a in CHANNELS)) continue;
    const v = list.map((m) => m.args[0]), lo = Math.min(...v), hi = Math.max(...v);
    notes.push(`${a} ${list.length} msgs, ${lo.toFixed(3)}..${hi.toFixed(3)}`);
    if (lo < 0 || hi > 1) fail(`${a} range ${lo}..${hi}, want within 0..1`);
    if (a !== '/test/square3' && hi - lo < 0.9) fail(`${a} spans only ${lo}..${hi} in ${SECS} s`);
  }
  // square3 is 0 or 1. Its channel is linear (no "hold" in the MAP), so playout may land one value between at an edge.
  const sq = (by.get('/test/square3') ?? []).map((m) => m.args[0]), between = sq.filter((x) => x !== 0 && x !== 1).length;
  const edges = sq.filter((x) => x === 0 || x === 1).filter((x, i, a) => i && x !== a[i - 1]).length;
  notes.push(`/test/square3 ${edges} edges, ${between} values between 0 and 1`);
  if (between > edges + 1) fail(`/test/square3 has ${between} values between 0 and 1 over ${edges} edges`);
  // Mapping: each sine2 and square3 value matches the ramp1 value sent in the same tick.
  // Paired by message order, not arrival time: a receiver that hands messages over once a frame (TouchDesigner, 60 fps)
  // stamps a whole batch with one time, and pairing by time would pick a later tick's ramp1 inside the batch.
  let mapped = 0, mismatched = 0, last = null;
  for (const m of msgs) {
    if (m.address === '/test/ramp1') { last = m; continue; }
    const a = m.address;
    if (a !== '/test/sine2' && a !== '/test/square3') continue;
    {
      const r = last && m.t - last.t < 25 ? last : null;
      if (!r) continue;
      const want = CHANNELS[a](r.args[0]);
      // square3 only at its edges is ambiguous within a tick; skip values right at a quarter of the ramp.
      if (a === '/test/square3' && Math.abs(((r.args[0] * 4) % 1) - 0.5) > 0.45) continue;
      mapped++;
      if (Math.abs(m.args[0] - want) > 0.02) mismatched++;
    }
  }
  notes.push(`mapping: ${mapped} values checked against ramp1, ${mismatched} off`);
  if (mapped < 20) fail(`mapping: only ${mapped} values could be paired with ramp1`);
  else if (mismatched > mapped * 0.02) fail(`mapping: ${mismatched} of ${mapped} values do not follow ramp1`);
  // Rate per address over the middle of the run.
  const t0 = Math.min(...msgs.map((m) => m.t)), from = t0 + 1000, to = t0 + (SECS - 0.5) * 1000;
  for (const a of Object.keys(CHANNELS)) {
    const n = (by.get(a) ?? []).filter((m) => m.t >= from && m.t < to).length, hz = n / ((to - from) / 1000);
    notes.push(`${a} ${hz.toFixed(1)} Hz`);
    if (steady) { if (Math.abs(hz - steady) > steady * 0.1) fail(`${a} at ${hz.toFixed(1)} Hz, want ${steady} (steady)`); }
    else if (a === '/test/square3') { if (hz < 3 || hz > 8.5) fail(`${a} at ${hz.toFixed(1)} Hz, want 4 to 8 (changes only: 4 edges a second, each with at most one value between)`); }
    else if (hz > 205 || hz < 120) fail(`${a} at ${hz.toFixed(1)} Hz, want at most 200 and at least 120 (changes only)`);
  }
  // Gate: starts at 1, alternates 1 0 1 0, an edge every 250 ms.
  const g = by.get(GATE) ?? [];
  const gv = g.map((m) => m.args[0]);
  if (gv[0] !== 1) fail(`first gate value ${gv[0]}, want 1`);
  if (gv.some((x, i) => x !== (i % 2 ? 0 : 1))) fail(`gate values ${gv.slice(0, 8).join(' ')}, want 1 0 1 0`);
  const gaps = g.slice(1).map((m, i) => m.t - g[i].t);
  const worst = Math.max(0, ...gaps.map((d) => Math.abs(d - 250)));
  notes.push(`gate ${g.length} msgs, ${gv.slice(0, 6).join(' ')}, edge spacing off 250 ms by at most ${worst.toFixed(1)} ms`);
  if (g.length < SECS * 4 - 2) fail(`gate: ${g.length} messages in ${SECS} s, want about ${SECS * 4}`);
  // Pd stamps a message when its scheduler gets to it (no audio, so it sleeps between polls): a wider margin there.
  const margin = receiver === 'pd' ? 40 : 20;
  if (worst > margin) fail(`gate edges up to ${worst.toFixed(1)} ms off the 250 ms period (margin ${margin})`);
  return { fails, notes };
}

const receivers = args.receiver === 'all' || !args.receiver ? ['oscdump', 'pd'] : [args.receiver];
let bad = 0;
if (args.sabotage) {
  const kinds = args.sabotage === 'all' ? KINDS : [args.sabotage];
  for (const receiver of args.receiver ? receivers : ['oscdump']) for (const kind of kinds) {
    const { msgs } = run(receiver, 0, kind), { fails } = check(msgs, 0, receiver);
    console.log(`sabotage ${kind} on ${receiver}: ${fails.length ? `CAUGHT (${fails[0]}${fails.length > 1 ? `, +${fails.length - 1} more` : ''})` : 'MISSED'}`);
    if (!fails.length) bad++;
  }
} else {
  for (const receiver of receivers) for (const steady of [0, 100]) {
    const { versions, msgs } = run(receiver, steady), { fails, notes } = check(msgs, steady, receiver);
    console.log(`${receiver}, ${steady ? `--osc-steady ${steady}` : 'changes only'}: ${msgs.length} messages, ${fails.length ? 'FAIL' : 'ok'}`);
    console.log(`  ${versions.join('\n  ')}`);
    for (const n of notes) console.log(`  ${n}`);
    for (const s of msgs.filter((m, i, a) => a.findIndex((x) => x.address === m.address) === i)) console.log(`  first ${s.address} ${s.types ?? '(no tags)'} ${s.args.join(' ')}`);
    for (const f of fails) console.log(`  FAIL ${f}`);
    bad += fails.length;
  }
}
process.exit(bad ? 1 : 0);
