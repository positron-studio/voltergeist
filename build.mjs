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

const GITHUB = 'https://github.com/positron-studio/voltergeist';

// The header: four sections and GitHub. Every page belongs to one section, which the header marks as current.
const SECTIONS = [
  { id: 'tools', nav: 'Tools', href: '/tools/' },
  { id: 'examples', nav: 'Examples', href: '/examples/' },
  { id: 'develop', nav: 'Develop', href: '/develop/' },
  { id: 'protocol', nav: 'Protocol', href: '/protocol/' },
];

// The pages made from Markdown. A page whose file is missing is left out. Every route that ever existed keeps answering.
const mdIn = (dir) => (has(dir) ? readdirSync(join(ROOT, dir)).filter((n) => n.endsWith('.md') && n !== 'README.md').sort() : []);
const DOCS = [
  { src: 'README.md', path: 'start', section: 'develop', title: 'Start' },
  { src: 'docs/develop.md', path: 'develop', section: 'develop' },
  { src: 'c/README.md', path: 'c', section: 'develop' },
  { src: 'docs/examples.md', path: 'examples', section: 'examples' },
  ...mdIn('docs/examples').map((n) => ({ src: `docs/examples/${n}`, path: `examples/${n.slice(0, -3)}`, section: 'examples' })),
  { src: 'hardware/README.md', path: 'hardware', section: 'examples' },
  { src: 'firmware/pico/README.md', path: 'pico', section: 'examples' },
  { src: 'plugins/vcv/README.md', path: 'vcv', section: 'examples' },
  { src: 'web/README.md', path: 'tools', section: 'tools' },
  { src: 'SPEC.md', path: 'spec', section: 'protocol' },
  { src: 'WHY.md', path: 'why', section: 'protocol' },
  { src: 'notebook/README.md', path: 'notebook', section: 'notebook' },
  ...mdIn('notebook').map((n) => ({ src: `notebook/${n}`, path: `notebook/${n.slice(0, -3)}`, section: 'notebook' })),
].filter((d) => has(d.src));

// Downloads, copied as they are; each one listed on its page with its size and SHA-256.
// Only once plugins/vcv/README.md exists: until then the plugin is being built and its page, which lists it, is not there.
const vcvPlugins = has('plugins/vcv/README.md') && has('plugins/vcv/dist') ? readdirSync(join(ROOT, 'plugins/vcv/dist')).filter((n) => n.endsWith('.vcvplugin')) : [];
const DOWNLOADS = [
  { from: 'c/voltergeist.h', to: 'c/voltergeist.h', page: 'c', what: 'the C core, one header' },
  { from: 'firmware/pico/build/voltergeist-rx.uf2', to: 'pico/voltergeist-rx.uf2', page: 'pico', what: 'the firmware for a Pico 2 W, to copy onto its RP2350 drive' },
  ...vcvPlugins.map((n) => ({ from: `plugins/vcv/dist/${n}`, to: `vcv/${n}`, page: 'vcv', what: 'the VCV Rack plugin' })),
  ...readdirSync(join(ROOT, 'vectors')).filter((n) => n.endsWith('.json')).sort().map((n) => ({ from: `vectors/${n}`, to: `vectors/${n}`, page: 'vectors', what: '' })),
].filter((d) => has(d.from));

const PICTURES = [...['plugins/vcv/panel.png', 'plugins/vcv/panel-tx.png'].filter(has), ...readdirSync(join(ROOT, "hardware")).filter((n) => n.endsWith('.png')).sort().map((n) => `hardware/${n}`), ...readdirSync(join(ROOT, 'hardware/ltc2668')).filter((n) => n.endsWith('.png')).sort().map((n) => `hardware/ltc2668/${n}`)];

// Build outputs and local caches: never linked to GitHub, where they do not exist.
const IGNORED = ['site/', 'firmware/pico/build', 'firmware/.cache', 'plugins/vcv/dist', 'plugins/vcv/build', 'node_modules', '.wrangler'];

// Repository path to site path, for links in the Markdown and for inline code that names a file.
const TOOLS = ['serial', 'send', 'receive'];
const SITE = new Map([
  ...DOCS.map((d) => [d.src, `/${d.path}/`]),
  ...DOCS.filter((d) => d.src.endsWith('README.md')).map((d) => [dirname(d.src) === '.' ? null : `${dirname(d.src)}/`, `/${d.path}/`]).filter(([k]) => k && k !== 'web/'),
  ['docs/examples/', '/examples/'], ['docs/', '/develop/'],
  ...TOOLS.map((t) => [`web/${t}.html`, `/tools/${t}`]),
  ['web/', '/tools/'], ['vectors/', '/vectors/'], ['LICENSE', '/licence.txt'],
  ...DOWNLOADS.map((d) => [d.from, `/${d.to}`]),
  ...PICTURES.map((p) => [p, `/${p}`]),
]);
const resolver = (src) => {
  const dir = dirname(src);
  // A repository file with no page of its own links to its source on GitHub.
  const look = (t) => {
    const clean = t.replace(/^\.\//, '');
    const tries = [clean, posix.normalize(posix.join(dir, clean))];
    for (const c of tries) if (SITE.has(c)) return SITE.get(c);
    for (const c of tries) if (!c.startsWith('..') && has(c) && !IGNORED.some((p) => c.startsWith(p))) return `${GITHUB}/${statSync(join(ROOT, c)).isDirectory() ? 'tree' : 'blob'}/main/${c.replace(/\/$/, '')}`;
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
const nav = (here) => SECTIONS.map((s) => `<a href="${s.href}"${s.id === here ? ' aria-current="page"' : ''}>${s.nav}</a>`).join('') + `<a class="ext" href="${GITHUB}">GitHub</a>`;
function page({ path, title, description, body, here = path, file = path ? `${path}/index.html` : 'index.html' }) {
  const html = template
    .replaceAll('{{title}}', esc(title === 'voltergeist' ? 'voltergeist: control voltage over the network' : `${title}, voltergeist`))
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
  if (h2.length < 2 || headings.filter((h) => h.level <= 3).length < 4) return '';
  const items = [];
  for (const h of headings) {
    if (h.level === 2) items.push({ ...h, kids: [] });
    else if (h.level === 3 && items.length) items.at(-1).kids.push(h);
  }
  const li = (h) => `<li><a href="#${h.id}">${h.html}</a>${h.kids?.length ? `<ul>${h.kids.map(li).join('')}</ul>` : ''}</li>`;
  return `<nav class="toc" aria-label="Contents"><details open><summary>Contents</summary><ul>${items.map(li).join('')}</ul></details></nav>`;
}
// The headings of a page written as HTML, for its contents list.
const headingsOf = (html) => [...html.matchAll(/<h([23]) id="([^"]+)">([^]*?)<\/h\1>/g)].map((m) => ({ level: Number(m[1]), id: m[2], html: m[3] }));
// A page with a contents list gets it as a sidebar beside the article (a block above it on a narrow screen).
const withToc = (article, contents) => (contents
  ? `<div class="with-toc"><aside class="side">${contents}</aside>${article}</div><script type="module" src="/toc.mjs"></script>`
  : article);

const DESCRIPTIONS = {
  start: 'Run a voltergeist sender and receiver in two terminals, and what is tested.',
  develop: 'The voltergeist JavaScript library, the command line tools and their flags, and the tests.',
  examples: 'Recipes for voltergeist that have been run, and what each one has not been tested on.',
  'examples/relay': 'A test signal from one browser to another through positron\'s relay.',
  'examples/pi': 'A laptop sending 8 channels at 1 kHz to a Raspberry Pi over UDP.',
  'examples/pico': 'Chrome driving a Pico 2 W over a USB cable.',
  'examples/vcv': 'A voltergeist stream as CV and gates in VCV Rack.',
  'examples/vcv-browser': 'VCV Rack and a browser page through a relay room, both ways, with tools/relay.mjs.',
  'examples/live': 'A voltergeist stream as 14 bit MIDI into Ableton Live through Web MIDI. Not yet tested in Live.',
  spec: 'The voltergeist wire format, draft v1.',
  why: 'Why voltergeist and not RTP, OSC or MIDI, in one table.',
  hardware: 'What turns voltergeist samples into voltages, and what has been built.',
  pico: 'The Pico 2 W cable receiver firmware: build, tests, flashing and wiring.',
  vcv: 'The voltergeist module for VCV Rack.',
  c: 'The voltergeist wire format in one C header.',
  tools: 'Browser pages that send, receive and drive a Pico, with nothing to install.',
  notebook: 'Measurements, studio notes and hardware research behind voltergeist.',
};

// The tools index: three links that share one random relay room, made in the page so each visitor gets their own.
const toolsIntro = `<section class="tools-links" aria-labelledby="open-h"><h2 id="open-h">Open the pages</h2>
<p>Networked, not simulated: Send and Receive below join positron's relay <code>wss://ws.positron.studio</code> in the room
<code class="room" id="room">vg-...</code>, picked at random for you. Open Receive on one device and Send on another (copy the
address: the room is in it), or both in two windows.</p><ul class="tool-list">
<li><a class="tool" data-tool="send" href="/tools/send">Send</a> <span class="mute">a test signal or a MIDI input</span></li>
<li><a class="tool" data-tool="receive" href="/tools/receive">Receive</a> <span class="mute">see it play out, and send it to a MIDI output</span></li>
<li><a class="tool" data-tool="serial" href="/tools/serial">Pico cable</a> <span class="mute">to a Pico 2 W on USB; Chrome or Edge on a desktop</span></li>
</ul>
<script type="module">
const room = 'vg-' + Math.random().toString(36).slice(2, 8);
document.getElementById('room').textContent = room;
for (const a of document.querySelectorAll('a.tool')) {
  const q = new URLSearchParams({ relay: 'wss://ws.positron.studio', room });
  if (a.dataset.tool !== 'serial') a.href = '/tools/' + a.dataset.tool + '?' + q;
}
</script></section>
${readFileSync(join(SRC, 'live.html'), 'utf8')}`;

for (const d of DOCS) {
  const r = resolver(d.src);
  const md = markdown(read(d.src), r);
  let extra = '';
  if (d.path === 'notebook/hardware-research') {
    extra = `<h2 id="pictures">Pictures</h2><div class="pictures">${PICTURES.filter((p) => p.startsWith("hardware/")).map((p) => `<figure><a href="/${p}"><img src="/${p}" alt="${esc(p.split('/').pop())}" loading="lazy"></a><figcaption><code>${esc(p)}</code></figcaption></figure>`).join('')}</div>`;
    md.headings.push({ level: 2, id: 'pictures', html: 'Pictures' });
  }
  const title = d.title ?? md.title.replace(/<[^>]+>/g, '');
  const article = `<article class="doc"><h1>${d.title ? esc(d.title) : md.title}</h1>
${d.section === 'notebook' && d.path !== 'notebook' ? '<p class="crumb"><a href="/notebook/">Engineering notebook</a></p>' : ''}${d.path.startsWith('examples/') ? '<p class="crumb"><a href="/examples/">Examples</a></p>' : ''}<p class="from">Source: <a href="${GITHUB}/blob/main/${esc(d.src)}"><code>${esc(d.src)}</code></a> in the repository.</p>
${d.path === 'tools' ? toolsIntro : ''}${downloadBox(d.path)}
${md.html}
${extra}</article>`;
  const heads = d.path === 'tools' ? [{ level: 2, id: 'open-h', html: 'Open the pages' }, { level: 2, id: 'live', html: 'A live connection' }, ...md.headings] : md.headings;
  const body = withToc(article, toc(heads));
  page({ path: d.path, title, description: DESCRIPTIONS[d.path] ?? title, body, here: d.section });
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
  page({ path: 'vectors', title: 'Vectors', description: 'The voltergeist golden vectors as JSON files.', body, here: 'protocol' });
}

// The home page and the protocol page, written as HTML in site-src/ with the diagrams put in at build time.
const dl = (d, label) => (d ? `<a href="/${d.to}" download>${label}</a> (${kb(statSync(join(ROOT, d.from)).size)})` : '');
{
  const uf2 = DOWNLOADS.find((d) => d.to.endsWith('.uf2'));
  const header = DOWNLOADS.find((d) => d.to === 'c/voltergeist.h');
  const vcv = DOWNLOADS.filter((d) => d.page === 'vcv');
  // The timing model's default picture, drawn here so the page shows it with JavaScript off.
  const { draw, DEFAULTS } = await import('./site-src/timing-model.mjs');
  const timing = draw(DEFAULTS);
  const home = readFileSync(join(SRC, 'home.html'), 'utf8').replace('{{timing-svg}}', timing.svg).replace('{{timing-result}}', timing.result).replace('{{timing-miss}}', timing.late ? ' miss' : '');
  page({ path: '', title: 'voltergeist', description: 'An open protocol for control voltages and timed events over USB, serial or a network.', body: home, here: '' });
  const status = readFileSync(join(SRC, 'status.html'), 'utf8')
    .replace('{{uf2}}', uf2 ? dl(uf2, 'firmware') : 'built in a container')
    .replace('{{header}}', header ? dl(header, 'voltergeist.h') : '')
    .replace('{{vcv}}', vcv.length ? `, ${vcv.length} builds to download` : '');
  page({ path: 'status', title: 'Status', description: 'What exists in voltergeist, what backs it, and how to get it.', body: withToc(status, toc(headingsOf(status))), here: '' });
  const proto = readFileSync(join(SRC, 'protocol.html'), 'utf8').replace('{{timing}}', readFileSync(join(SRC, 'timing.html'), 'utf8'));
  page({ path: 'protocol', title: 'Protocol', description: 'The voltergeist protocol in brief: streams, a map, a clock, one frame, timing and transports.', body: withToc(proto, toc(headingsOf(proto))), here: 'protocol' });
}

// 404.
page({ path: '', file: '404.html', title: 'Not found', description: 'Not found.', here: '', body: '<article class="doc"><h1>Not found</h1><p>Nothing lives at this address. The pages are listed at the top, and the home page is <a href="/">here</a>.</p></article>' });

// Static files: the stylesheet, the icon, the demo, the browser pages and the library they import.
for (const f of ['style.css', 'icon.svg', 'favicon.ico', 'demo.mjs', 'timing-model.mjs', 'toc.mjs', 'fonts/jetbrains-mono-latin-400-normal.woff2', 'fonts/jetbrains-mono-latin-600-normal.woff2']) copy(`site-src/${f}`, f);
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
