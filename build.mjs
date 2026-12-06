// The homepage: node build.mjs writes site/ (git-ignored) from the Markdown files, web/, src/, vectors/ and the
// downloads, then node site-src/check.mjs checks it. No dependencies. Deploy: see plans/plan-homepage.md.
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync, copyFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, posix } from 'node:path';
import { markdown } from './site-src/md.mjs';

const ROOT = dirname(new URL(import.meta.url).pathname);
const OUT = join(ROOT, 'site');
const SRC = join(ROOT, 'site-src');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const has = (p) => existsSync(join(ROOT, p));
const write = (p, s) => { mkdirSync(dirname(join(OUT, p)), { recursive: true }); writeFileSync(join(OUT, p), s); };
const copy = (from, to) => { mkdirSync(dirname(join(OUT, to)), { recursive: true }); copyFileSync(join(ROOT, from), join(OUT, to)); };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const kb = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`);
const sha = (p) => createHash('sha256').update(readFileSync(join(ROOT, p))).digest('hex');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// The pages made from Markdown, in the header's order. A page whose file is missing is left out.
const DOCS = [
  { src: 'README.md', path: 'start', nav: 'Start', title: 'Start' },
  { src: 'SPEC.md', path: 'spec', nav: 'Spec' },
  { src: 'WHY.md', path: 'why', nav: 'Why' },
  { src: 'hardware/README.md', path: 'hardware', nav: 'Hardware' },
  { src: 'firmware/pico/README.md', path: 'pico', nav: 'Pico' },
  { src: 'plugins/vcv/README.md', path: 'vcv', nav: 'VCV' },
  { src: 'c/README.md', path: 'c', nav: 'C' },
  { src: 'web/README.md', path: 'tools', nav: 'Tools' },
].filter((d) => has(d.src));

// Downloads, copied as they are; each one listed on its page with its size and SHA-256.
// Only once plugins/vcv/README.md exists: until then the plugin is being built and its page, which lists it, is not there.
const vcvPlugins = has('plugins/vcv/README.md') && has('plugins/vcv/dist') ? readdirSync(join(ROOT, 'plugins/vcv/dist')).filter((n) => n.endsWith('.vcvplugin')) : [];
const DOWNLOADS = [
  { from: 'c/voltergeist.h', to: 'c/voltergeist.h', page: 'c', what: 'the C99 core, one header' },
  { from: 'firmware/pico/build/voltergeist-rx.uf2', to: 'pico/voltergeist-rx.uf2', page: 'pico', what: 'the firmware for a Pico 2 W, to copy onto its RP2350 drive' },
  ...vcvPlugins.map((n) => ({ from: `plugins/vcv/dist/${n}`, to: `vcv/${n}`, page: 'vcv', what: 'the VCV Rack plugin' })),
  ...readdirSync(join(ROOT, 'vectors')).filter((n) => n.endsWith('.json')).sort().map((n) => ({ from: `vectors/${n}`, to: `vectors/${n}`, page: 'vectors', what: '' })),
].filter((d) => has(d.from));

const PICTURES = [...(has("plugins/vcv/panel.png") ? ["plugins/vcv/panel.png"] : []), ...readdirSync(join(ROOT, "hardware")).filter((n) => n.endsWith('.png')).sort().map((n) => `hardware/${n}`), ...readdirSync(join(ROOT, 'hardware/ltc2668')).filter((n) => n.endsWith('.png')).sort().map((n) => `hardware/ltc2668/${n}`)];

// Repository path to site path, for links in the Markdown and for inline code that names a file.
const TOOLS = ['serial', 'send', 'receive'];
const SITE = new Map([
  ...DOCS.map((d) => [d.src, `/${d.path}/`]),
  ...DOCS.map((d) => [dirname(d.src) === '.' ? null : `${dirname(d.src)}/`, `/${d.path}/`]).filter(([k]) => k && k !== 'web/'),
  ...TOOLS.map((t) => [`web/${t}.html`, `/tools/${t}`]),
  ['web/', '/tools/'], ['vectors/', '/vectors/'], ['LICENSE', '/licence.txt'],
  ...DOWNLOADS.map((d) => [d.from, `/${d.to}`]),
  ...PICTURES.map((p) => [p, `/${p}`]),
]);
const resolver = (src) => {
  const dir = dirname(src);
  const look = (t) => {
    const clean = t.replace(/^\.\//, '');
    for (const c of [clean, posix.normalize(posix.join(dir, clean))]) if (SITE.has(c)) return SITE.get(c);
    return null;
  };
  return {
    link: (u) => {
      if (/^([a-z]+:|#|\/)/.test(u)) return u;
      const [p, hash] = u.split('#');
      const hit = look(p);
      return hit ? hit + (hash ? `#${hash}` : '') : u;
    },
    code: (c) => (/^[\w./-]+$/.test(c) && c.includes('.') || c.endsWith('/') ? look(c) : null),
  };
};

// One template for every page.
const template = readFileSync(join(SRC, 'template.html'), 'utf8');
const nav = (here) => DOCS.map((d) => `<a href="/${d.path}/"${d.path === here ? ' aria-current="page"' : ''}>${d.nav}</a>`).join('');
function page({ path, title, description, body, here = path, file = path ? `${path}/index.html` : 'index.html' }) {
  const html = template
    .replaceAll('{{title}}', esc(title))
    .replaceAll('{{description}}', esc(description))
    .replace('{{nav}}', nav(here))
    .replace('{{body}}', body);
  write(file, html);
}

const downloadBox = (pageName) => {
  const list = DOWNLOADS.filter((d) => d.page === pageName);
  if (!list.length) return '';
  return `<aside class="downloads"><h2>Download</h2><ul>${list.map((d) => {
    const size = statSync(join(ROOT, d.from)).size;
    return `<li><a href="/${d.to}" download>${esc(d.to.split('/').pop())}</a> <span class="num">${kb(size)}</span>${d.what ? ` <span class="mute">${esc(d.what)}</span>` : ''}<br><code class="sha" title="SHA-256">sha256 ${sha(d.from)}</code></li>`;
  }).join('')}</ul></aside>`;
};

function toc(headings) {
  const h2 = headings.filter((h) => h.level === 2);
  if (h2.length < 4) return '';
  const items = [];
  for (const h of headings) {
    if (h.level === 2) items.push({ ...h, kids: [] });
    else if (h.level === 3 && items.length) items.at(-1).kids.push(h);
  }
  const li = (h) => `<li><a href="#${h.id}">${h.html}</a>${h.kids?.length ? `<ul>${h.kids.map(li).join('')}</ul>` : ''}</li>`;
  return `<nav class="toc" aria-label="Contents"><details open><summary>Contents</summary><ul>${items.map(li).join('')}</ul></details></nav>`;
}

const DESCRIPTIONS = {
  start: 'Run voltergeist on one machine, on a Raspberry Pi, and across the internet.',
  spec: 'The voltergeist wire format, draft v1.',
  why: 'Why voltergeist and not RTP, OSC or MIDI, and who did this before.',
  hardware: 'Reference hardware for turning voltergeist samples into volts and back.',
  pico: 'A Pico 2 W on a USB cable that turns voltergeist frames into four control voltages.',
  vcv: 'The voltergeist module for VCV Rack.',
  c: 'The voltergeist wire format in one C99 header.',
  tools: 'The browser pages: send, receive and the Pico cable page.',
};

// The tools index: three links that share one random relay room, made in the page so each visitor gets their own.
const toolsIntro = `<section class="tools-links"><p>The three pages run here as they are in the repository. Links below join the relay
<code>wss://ws.positron.studio</code> in room <code class="room" id="room">vg-...</code>, picked at random for you; open
send and receive with the same room.</p><ul class="cards">
<li><a class="tool" data-tool="send" href="/tools/send">Send</a> <span class="mute">a test signal or a MIDI input</span></li>
<li><a class="tool" data-tool="receive" href="/tools/receive">Receive</a> <span class="mute">play it out to a MIDI output</span></li>
<li><a class="tool" data-tool="serial" href="/tools/serial">Pico cable</a> <span class="mute">to a Pico on USB, Chrome or Edge on a desktop</span></li>
</ul>
<script type="module">
const room = 'vg-' + Math.random().toString(36).slice(2, 8);
document.getElementById('room').textContent = room;
for (const a of document.querySelectorAll('a.tool')) {
  const q = new URLSearchParams({ relay: 'wss://ws.positron.studio', room });
  if (a.dataset.tool === 'serial') a.href = '/tools/serial';
  else a.href = '/tools/' + a.dataset.tool + '?' + q;
}
</script></section>`;

for (const d of DOCS) {
  const r = resolver(d.src);
  const md = markdown(read(d.src), r);
  let extra = '';
  if (d.path === 'hardware') {
    extra = `<h2 id="pictures">Pictures</h2><div class="pictures">${PICTURES.filter((p) => p.startsWith("hardware/")).map((p) => `<figure><a href="/${p}"><img src="/${p}" alt="${esc(p.split('/').pop())}" loading="lazy"></a><figcaption><code>${esc(p)}</code></figcaption></figure>`).join('')}</div>`;
    md.headings.push({ level: 2, id: 'pictures', html: 'Pictures' });
  }
  const title = d.title ?? md.title.replace(/<[^>]+>/g, '');
  const body = `<article class="doc"><h1>${d.title ? esc(d.title) : md.title}</h1>
<p class="from">This page is <code>${esc(d.src)}</code> from the repository.</p>
${d.path === 'tools' ? toolsIntro : ''}${downloadBox(d.path)}${toc(md.headings)}
${md.html}
${extra}</article>`;
  page({ path: d.path, title, description: DESCRIPTIONS[d.path] ?? title, body });
}

// /vectors/: the golden vectors as files.
{
  const files = DOWNLOADS.filter((d) => d.page === 'vectors');
  const counts = files.map((d) => { try { const j = JSON.parse(read(d.from)); return Array.isArray(j) ? j.length : (j.vectors?.length ?? null); } catch { return null; } });
  const body = `<article class="doc"><h1>Vectors</h1>
<p>The golden vectors any implementation checks itself against, as JSON. <code>valid.json</code> holds frames that decode to
exactly the frame given, <code>skip.json</code> frames of an unknown type that a reader skips, <code>reject.json</code>
frames a reader must reject. The rules for using them are in <a href="/spec/#8-conformance">the spec, section 8</a>.</p>
<div class="table"><table><thead><tr><th>file</th><th style="text-align:right">entries</th><th style="text-align:right">size</th></tr></thead><tbody>
${files.map((d, k) => `<tr><td><a href="/${d.to}" download>${esc(d.to.split('/').pop())}</a></td><td class="num" style="text-align:right">${counts[k] ?? '-'}</td><td class="num" style="text-align:right">${kb(statSync(join(ROOT, d.from)).size)}</td></tr>`).join('')}
</tbody></table></div>
${downloadBox('vectors').replace('<h2>Download</h2>', '<h2>SHA-256</h2>')}</article>`;
  page({ path: 'vectors', title: 'Vectors', description: 'The voltergeist golden vectors as JSON files.', body, here: 'vectors' });
}

// The home page.
{
  const uf2 = DOWNLOADS.find((d) => d.to.endsWith('.uf2'));
  const vcv = DOWNLOADS.find((d) => d.page === 'vcv');
  let body = readFileSync(join(SRC, 'home.html'), 'utf8')
    .replace('{{uf2}}', uf2 ? `<a href="/${uf2.to}" download>Download the firmware</a> (${kb(statSync(join(ROOT, uf2.from)).size)})` : 'The firmware is built in a container from <code>firmware/pico/</code>')
    .replace('{{vcv}}', DOCS.some((d) => d.path === 'vcv') ? `<li><a href="/vcv/">VCV Rack</a>: the module${vcv ? ', with the plugin to download' : ''}.</li>` : '');
  page({ path: '', title: 'voltergeist', description: 'Control voltage and events between machines, over a network or a USB cable, with a clock on every sample.', body, here: '' });
}

// 404.
page({ path: '', file: '404.html', title: 'Not found', description: 'Not found.', here: '', body: '<article class="doc"><h1>Not found</h1><p>Nothing lives at this address. The pages are listed at the top, and the home page is <a href="/">here</a>.</p></article>' });

// Static files: the stylesheet, the icon, the demo, the browser pages and the library they import.
for (const f of ['style.css', 'icon.svg', 'favicon.ico', 'demo.mjs']) copy(`site-src/${f}`, f);
copy('LICENSE', 'licence.txt');
for (const d of DOWNLOADS) copy(d.from, d.to);
for (const p of PICTURES) copy(p, p);

// web/ goes to /tools/, so the pages' '../src/...' imports land on /src/. One line of common.mjs changes at copy time: with
// no ?relay a page on this static site has no /ws of its own, so it joins positron's relay in a random room (never the
// shared default room, where a stray receive page would answer somebody else's clock pings).
for (const t of TOOLS) copy(`web/${t}.html`, `tools/${t}.html`);
copy('web/serial.mjs', 'tools/serial.mjs');
{
  const from = "if (!relay) return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;";
  const to = "if (!relay) return `wss://ws.positron.studio/room/vg-${Math.random().toString(36).slice(2, 8)}/ws`;";
  const src = read('web/common.mjs');
  if (!src.includes(from)) throw new Error(`web/common.mjs no longer has the line ${from}: update the copy-time patch in build.mjs`);
  write('tools/common.mjs', src.replace(from, to));
}

// The library: every src/ module the pages and the demo import, followed through their own imports. None may import node:.
{
  const seen = new Set(), queue = [];
  const scan = (file, text) => {
    for (const m of text.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)) {
      const spec = m[1];
      if (spec.startsWith('node:')) throw new Error(`${file} imports ${spec}: not browser safe`);
      const target = posix.normalize(posix.join(posix.dirname(file), spec));
      if (target.startsWith('src/') && !seen.has(target)) { seen.add(target); queue.push(target); }
    }
  };
  for (const t of TOOLS) scan(`tools/${t}.html`, read(`web/${t}.html`));
  scan('tools/serial.mjs', read('web/serial.mjs'));
  scan('tools/common.mjs', read('web/common.mjs'));
  scan('demo.mjs', readFileSync(join(SRC, 'demo.mjs'), 'utf8'));
  while (queue.length) { const f = queue.shift(); scan(f, read(f)); copy(f, f); }
  console.log(`src modules copied: ${[...seen].sort().join(' ')}`);
}

const list = (dir, base = '') => readdirSync(join(OUT, dir)).flatMap((n) => statSync(join(OUT, dir, n)).isDirectory() ? list(join(dir, n), `${base}${n}/`) : [`${base}${n}`]);
const files = list('');
console.log(`site/: ${files.length} files, ${kb(files.reduce((a, f) => a + statSync(join(OUT, f)).size, 0))}`);
