// The check before a publish: pack, install the tarball in an empty folder, and use it as a stranger would.
// node scripts/release-check.mjs, and npm runs it before every publish (prepublishOnly). Exits 1 on the first failure. Leaves nothing behind.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), 'vg-pack-'));
const procs = [];
const fail = (m) => { console.error(`FAIL: ${m}`); cleanup(); process.exit(1); };
const ok = (m) => console.log(`ok: ${m}`);
function cleanup() { for (const p of procs) try { p.kill(); } catch {} rmSync(dir, { recursive: true, force: true }); }
process.on('exit', cleanup);
const run = (cmd, args, cwd = dir) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

try {
  // 1. Pack, and check the file list.
  // npm 11 prints [info], npm 12 prints { <name>: info }.
  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', dir], ROOT));
  const info = Array.isArray(packed) ? packed[0] : Object.values(packed)[0];
  const files = info.files.map((f) => f.path);
  for (const want of ['src/index.mjs', 'src/midi.mjs', 'tools/cli.mjs', 'c/voltergeist.h', 'PROTOCOL.md', 'LICENSE', 'CHANGELOG.md', 'vectors/valid.json'])
    if (!files.includes(want)) fail(`${want} is not in the package`);
  for (const f of files) if (/^(test|site|site-src|plans|reviews|research|notebook|firmware|plugins|\.claude)\//.test(f) || f === 'src/wasm.mjs') fail(`${f} should not be in the package`);
  for (const s of ['use', 'implement']) if (!files.includes(`skills/voltergeist-${s}/SKILL.md`)) fail(`the ${s} skill is not in the package`);
  if (files.some((f) => f.startsWith('skills/voltergeist-develop/'))) fail('the develop skill is for the repository, not the package');
  ok(`packed ${files.length} files, ${(info.size / 1024).toFixed(0)} KB`);

  // 2. Install the tarball into an empty project.
  writeFileSync(join(dir, 'package.json'), '{"name":"vg-pack-check","private":true,"type":"module"}');
  run('npm', ['install', '--no-audit', '--no-fund', join(dir, info.filename)]);
  ok('installed from the tarball');

  // 3. The command.
  const help = run('npx', ['voltergeist', '--help']);
  for (const t of ['send', 'receive', 'measure', 'bridge', 'relay']) if (!help.includes(t)) fail(`voltergeist --help does not list ${t}`);
  ok('npx voltergeist --help lists the tools');

  // 4. send into receive for 5 s on 127.0.0.1.
  const port = String(20000 + Math.floor(Math.random() * 20000));
  const rx = spawn('npx', ['voltergeist', 'receive', '--port', port, '--seconds', '7', '--quiet', '--json', join(dir, 'rx.json')], { cwd: dir, stdio: 'ignore' });
  procs.push(rx);
  await new Promise((r) => setTimeout(r, 1500));
  const tx = spawn('npx', ['voltergeist', 'send', '--to', `127.0.0.1:${port}`, '--seconds', '5', '--quiet'], { cwd: dir, stdio: 'ignore' });
  procs.push(tx);
  await Promise.all([rx, tx].map((p) => new Promise((r) => p.on('exit', r))));
  const report = JSON.parse(readFileSync(join(dir, 'rx.json'), 'utf8'));
  const streams = Array.isArray(report) ? report : report.streams ?? Object.values(report);
  const s = streams.find((x) => (x.received ?? 0) > 0);
  if (!s) fail(`receive got nothing: ${JSON.stringify(report).slice(0, 200)}`);
  if (s.lost !== 0) fail(`receive lost ${s.lost}`);
  ok(`send into receive: ${s.received} received, 0 lost`);

  // 5. The imports in Node.
  const imp = run('node', ['--input-type=module', '-e', "const a = await import('voltergeist'); const m = await import('voltergeist/midi'); const d = await import('voltergeist/mcp4728'); console.log(Object.keys(a).length, typeof m.midiOut, typeof d.mcp4728Out)"]).trim();
  const [n, midiOut, mcp] = imp.split(' ');
  if (!(+n > 50) || midiOut !== 'function' || mcp !== 'function') fail(`imports: ${imp}`);
  ok(`import voltergeist: ${n} exports; voltergeist/midi and voltergeist/mcp4728 load`);

  // 6. The main export is browser safe: nothing it imports, however deep, is a node: module or a bare package.
  // No bundler: a native one is not allowed to run on every machine this runs on. The walk must also be able to
  // fail, so it is pointed once at voltergeist/midi, which does import node:fs.
  const pkg = join(dir, 'node_modules', 'voltergeist');
  const walk = (entry) => {
    const seen = new Set(), bad = [], todo = [entry];
    while (todo.length) {
      const f = todo.pop(); if (seen.has(f)) continue; seen.add(f);
      for (const m of readFileSync(f, 'utf8').matchAll(/^\s*(?:import|export)\b[^\n]*?from\s*['"]([^'"]+)['"]/gm)) {
        const u = m[1];
        if (u.startsWith('.')) todo.push(join(f, '..', u)); else bad.push(`${f.slice(pkg.length + 1)} imports ${u}`);
      }
    }
    return { files: seen.size, bad };
  };
  const main = walk(join(pkg, 'src', 'index.mjs'));
  if (main.bad.length) fail(`not browser safe: ${main.bad.join(', ')}`);
  if (!walk(join(pkg, 'src', 'midi.mjs')).bad.length) fail('the browser check found nothing in src/midi.mjs, so it cannot fail');
  ok(`browser safe: ${main.files} modules from src/index.mjs, no node: or package import`);
} catch (e) {
  fail(e.stderr?.toString().slice(0, 400) || e.message);
}
cleanup();
console.log('release check passed');
