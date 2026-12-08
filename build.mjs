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

// The header: seven sections and GitHub; the name goes home. Every page belongs to one section, which the header marks as current.
const SECTIONS = [
  { id: 'vcv', nav: 'VCV', href: '/vcv/' },
  { id: 'cli', nav: 'CLI', href: '/cli/' },
  { id: 'js', nav: 'JS', href: '/js/' },
  { id: 'c', nav: 'C', href: '/c/' },
  { id: 'hardware', nav: 'Hardware', href: '/hardware/' },
  { id: 'protocol', nav: 'Protocol', href: '/protocol/' },
  { id: 'skills', nav: 'Skills', href: '/skills/' },
];

// The pages made from Markdown. A page whose file is missing is left out. The Pico firmware, the hardware notes, the
// notebook, plans/ and research/ stay in the repository and are not rendered; a link to them goes to GitHub.
const DOCS = [
  { src: 'docs/cli.md', path: 'cli', section: 'cli' },
  { src: 'docs/js.md', path: 'js', section: 'js' },
  { src: 'c/README.md', path: 'c', section: 'c' },
  { src: 'plugins/vcv/README.md', path: 'vcv', section: 'vcv' },
  { src: 'PROTOCOL.md', path: 'protocol', section: 'protocol', title: 'Protocol' },
  { src: 'WHY.md', path: 'why', section: 'protocol' },
].filter((d) => has(d.src));

// Downloads, copied as they are; each one listed on its page with its size and SHA-256.
// Only once plugins/vcv/README.md exists: until then the plugin is being built and its page, which lists it, is not there.
const vcvPlugins = has('plugins/vcv/README.md') && has('plugins/vcv/dist') ? readdirSync(join(ROOT, 'plugins/vcv/dist')).filter((n) => n.endsWith('.vcvplugin')) : [];
const DOWNLOADS = [
  { from: 'c/voltergeist.h', to: 'c/voltergeist.h', page: 'c', what: 'the C core, one header' },
  ...vcvPlugins.map((n) => ({ from: `plugins/vcv/dist/${n}`, to: `vcv/${n}`, page: 'vcv', what: 'the VCV Rack plugin' })),
  ...readdirSync(join(ROOT, 'vectors')).filter((n) => n.endsWith('.json')).sort().map((n) => ({ from: `vectors/${n}`, to: `vectors/${n}`, page: 'vectors', what: '' })),
].filter((d) => has(d.from));

const PICTURES = ['plugins/vcv/panel.png', 'plugins/vcv/panel-tx.png'].filter(has);

// Build outputs and local caches: never linked to GitHub, where they do not exist.
const IGNORED = ['site/', 'firmware/pico/build', 'firmware/.cache', 'plugins/vcv/dist', 'plugins/vcv/build', 'node_modules', '.wrangler'];

// The browser pages the site serves, at /send and /receive. web/serial.html (the Pico cable) stays in the repository.
const PAGES = ['send', 'receive'];
// Repository path to site path, for links in the Markdown and for inline code that names a file.
const SITE = new Map([
  ...DOCS.map((d) => [d.src, `/${d.path}/`]),
  ...DOCS.filter((d) => d.src.endsWith('README.md')).map((d) => [dirname(d.src) === '.' ? null : `${dirname(d.src)}/`, `/${d.path}/`]).filter(([k]) => k),
  ...PAGES.map((t) => [`web/${t}.html`, `/try?half=${t}`]),
  ['vectors/', '/protocol/#test-files'], ['LICENSE', '/licence.txt'],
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
    highlight,
  };
};

// Syntax colours for fenced js, c and sh blocks, at build time: comments, strings, numbers, keywords, and in sh the
// $ prompt. One regular expression per language; whatever it does not match is plain text.
const KW = {
  js: 'const|let|var|function|return|if|else|for|of|in|while|import|from|export|new|await|async|true|false|null|undefined|typeof|break|continue|throw|try|catch',
  c: 'int|unsigned|char|float|double|void|const|static|struct|return|if|else|for|while|break|continue|sizeof|size_t|uint8_t|uint16_t|uint32_t|int32_t|NULL',
};
const LEX = {
  js: new RegExp(String.raw`(\/\/[^\n]*|\/\*[^]*?\*\/)|('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\x60(?:\\.|[^\x60\\])*\x60)|\b(0x[\da-f]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\b|\b(${KW.js})\b`, 'gi'),
  c: new RegExp(String.raw`(\/\/[^\n]*|\/\*[^]*?\*\/|^\s*#[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\b(0x[\da-f]+|\d+(?:\.\d+)?f?)\b|\b(${KW.c})\b`, 'gim'),
  sh: /((?:^|(?<=\s))#[^\n]*)|('[^'\n]*'|"(?:\\.|[^"\\\n])*")|(^\$ )/gm,
};
LEX.mjs = LEX.js;
function highlight(lang, code) {
  const re = LEX[lang];
  if (!re) return esc(code);
  const cls = lang === 'sh' ? ['c', 's', 'p'] : ['c', 's', 'n', 'k'];
  let out = '', at = 0;
  for (const m of code.matchAll(re)) {
    const k = m.slice(1).findIndex((g) => g !== undefined);
    if (k < 0 || !m[0]) continue;
    out += esc(code.slice(at, m.index)) + `<span class="${cls[k]}">${esc(m[0])}</span>`;
    at = m.index + m[0].length;
  }
  return out + esc(code.slice(at));
}

// One template for every page.
const template = readFileSync(join(SRC, 'template.html'), 'utf8');
const nav = (here) => SECTIONS.map((s) => `<a href="${s.href}"${s.id === here ? ' aria-current="page"' : ''}>${s.nav}</a>`).join('') + `<a class="ext" href="${GITHUB}">GitHub</a>`;
function page({ path, title, description, body, here = path, file = path ? `${path}/index.html` : 'index.html', url }) {
  const html = template
    .replaceAll('{{title}}', esc(title === 'voltergeist' ? 'voltergeist: control voltage over the network' : `${title}, voltergeist`))
    .replaceAll('{{description}}', esc(description))
    .replaceAll('{{url}}', url ?? (file === '404.html' ? '/' : path ? `/${path}/` : '/'))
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
  cli: 'The voltergeist command line tools: a smoke test, send, receive, measure, bridge and relay, and a Raspberry Pi as the receiver.',
  js: 'The voltergeist JavaScript library by task, with examples that were run, and the browser send and receive pages.',
  protocol: 'The voltergeist protocol, draft v1: frames, maps, clocks and playout.',
  why: 'Why voltergeist and not MIDI, OSC, RTP or CV as audio: one comparison table, then each standard in turn.',
  vcv: 'The voltergeist RX and TX modules for VCV Rack: install, patches to try, and how they were tested.',
  c: 'The voltergeist protocol in one C header.',
};

// Every link to /send or /receive on the home page and on /js/ gets one random relay room, made in the page so each
// visitor gets their own, and both links land in the same room. The room's name is shown where the page has #room.
const roomScript = `<script type="module">
const room = 'vg-' + Math.random().toString(36).slice(2, 8);
for (const el of document.querySelectorAll('.room-name')) el.textContent = room;
for (const a of document.querySelectorAll('a[href="/send"], a[href="/receive"]')) {
  a.href = a.getAttribute('href') + '?' + new URLSearchParams({ relay: 'wss://ws.positron.studio', room });
}
</script>`;
// /protocol/: a short orientation above PROTOCOL.md.
const protocolIntro = readFileSync(join(SRC, 'protocol.html'), 'utf8');

for (const d of DOCS) {
  const r = resolver(d.src);
  // The C page shows c/example.c as it is in the repository, so the page cannot drift from the file.
  const src = d.path === 'c' ? read(d.src).replace('<!-- example.c -->', '```c\n' + read('c/example.c').replace(/^\/\*[^]*?\*\/\n/, '').trimEnd() + '\n```') : read(d.src);
  const md = markdown(src, r);
  let extra = '';
  if (d.path === 'js') {
    extra = readFileSync(join(SRC, 'live.html'), 'utf8');
    md.headings.push({ level: 2, id: 'live', html: 'Live loopback test' });
  }
  if (d.path === 'protocol') {
    const what = { 'valid.json': 'frames that must decode to exactly the frame given', 'skip.json': 'frames of an unknown type that a reader skips', 'reject.json': 'frames a reader must refuse', 'traces.json': 'frame sequences and the output a receiver must produce' };
    const rows = DOWNLOADS.filter((v) => v.page === 'vectors').map((v) => { const n = v.to.split('/').pop(); let c = null; try { const j = JSON.parse(read(v.from)); c = Array.isArray(j) ? j.length : (j.vectors?.length ?? j.traces?.length ?? null); } catch {} return `<tr><td><a href="/${v.to}" download>${esc(n)}</a></td><td>${esc(what[n] ?? '')}</td><td class="num" style="text-align:right">${c ?? '-'}</td><td class="num" style="text-align:right">${kb(statSync(join(ROOT, v.from)).size)}</td></tr>`; }).join('');
    extra = `<h2 id="test-files">Test files</h2>
<p>Writing your own sender or receiver? These files hold example frames and the right answer for each. Run your code over them; when every answer matches, it reads the protocol the way the JS and C libraries do. Section 8 above has the rules.</p>
<div class="table"><table><thead><tr><th>file</th><th>what it holds</th><th style="text-align:right">entries</th><th style="text-align:right">size</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    md.headings.push({ level: 2, id: 'test-files', html: 'Test files' });
  }
  const title = d.title ?? md.title.replace(/<[^>]+>/g, '');
  const intro = d.path === 'protocol' ? protocolIntro : '';
  const article = `<article class="doc"><h1>${d.title ? esc(d.title) : md.title}</h1>
<p class="from">Source: <a href="${GITHUB}/blob/main/${esc(d.src)}"><code>${esc(d.src)}</code></a> in the repository.</p>
${intro}${downloadBox(d.path)}
${md.html}
${extra}</article>${d.path === 'js' ? roomScript : ''}`;
  const heads = intro ? [...headingsOf(intro), ...md.headings] : md.headings;
  const body = withToc(article, toc(heads));
  page({ path: d.path, title, description: DESCRIPTIONS[d.path] ?? title, body, here: d.section });
}

// The home page, the hardware, transports and skills pages, written as HTML in site-src/ with the timing model drawn in at build time.
{
  const { draw, DEFAULTS } = await import('./site-src/timing-model.mjs');
  const timing = draw(DEFAULTS);
  const home = readFileSync(join(SRC, 'home.html'), 'utf8')
    .replace('{{room-script}}', roomScript).replace('{{timing-svg}}', timing.svg).replace('{{timing-result}}', timing.result).replace('{{timing-miss}}', timing.late ? ' miss' : '');
  page({ path: '', title: 'voltergeist', description: 'An open protocol for control voltages and timed events over UDP, WebSocket or USB serial.', body: home, here: '' });
  page({ path: 'hardware', title: 'Hardware', description: 'Hardware receivers for voltergeist: a Raspberry Pi or a Pico with a DAC, and other paths. Experimental.', body: readFileSync(join(SRC, 'hardware.html'), 'utf8'), here: 'hardware' });
  page({ path: 'transports', title: 'Transports', description: 'What voltergeist frames travel on: UDP, WebSocket, USB serial, and TCP and raw UART as defined.', body: readFileSync(join(SRC, 'transports.html'), 'utf8'), here: 'protocol' });
  page({ path: 'try', title: 'Try it', description: 'A sender and a receiver side by side in one relay room, over WebSocket or WebRTC.', body: readFileSync(join(SRC, 'try.html'), 'utf8'), here: '' });
  page({ path: 'skills', title: 'Skills', description: 'Skills and prompts for coding agents working with voltergeist.', body: readFileSync(join(SRC, 'skills.html'), 'utf8'), here: 'skills' });
}

// 404.
page({ path: '', file: '404.html', title: 'Not found', description: 'Not found.', here: '', body: '<article class="doc"><h1>Not found</h1><p>Nothing lives at this address. The pages are listed at the top, and the home page is <a href="/">here</a>.</p></article>' });

// Static files: the stylesheet, the icon, the demo, the browser pages and the library they import.
for (const f of ['style.css', 'favicon.ico', 'apple-touch-icon.png', 'og.png', 'demo.mjs', 'timing-model.mjs', 'toc.mjs', 'copy.mjs', 'fonts/jetbrains-mono-latin-400-normal.woff2', 'fonts/jetbrains-mono-latin-600-normal.woff2']) copy(`site-src/${f}`, f);
copy('LICENSE', 'licence.txt');
for (const d of DOWNLOADS) copy(d.from, d.to);
for (const p of PICTURES) copy(p, p);

// web/send.html and web/receive.html go to /send and /receive, so their '../src/...' imports land on /src/. One line of
// common.mjs changes at copy time: with no ?relay a page on this static site has no /ws of its own, so it joins positron's
// relay in a random room (never the shared default room, where a stray receive page would answer somebody else's clock pings).
// The pages keep their own look in the repository (web/serve.mjs, tools/bridge.mjs serve them as they are). On the site
// their content and scripts go into the template, and of their own styles only the layout stays: colours and type are
// the site's (the --mute and --bar tokens become --dim and --accent; style.css has .testpage's controls).
const OWN_LOOK = /^\s*(:root|@media \(prefers-color-scheme|body |main |h1 |h2 \{|p \{|input, select, button|button \{|:focus-visible|pre \{)/;
const TEST_PAGES = { send: ['Send', 'Send a test signal or a MIDI input into a relay room.'], receive: ['Receive', 'Play a relay room\'s frames out, with every channel shown and sent to a MIDI output.'] };
for (const t of PAGES) {
  const src = read(`web/${t}.html`);
  const style = src.match(/<style>([\s\S]*?)<\/style>/)[1].split('\n').filter((l) => l.trim() && !OWN_LOOK.test(l))
    .join('\n').replaceAll('var(--mute)', 'var(--dim)').replaceAll('var(--bar)', 'var(--accent)');
  const main = src.match(/<main>([\s\S]*?)<\/main>/)[1], scripts = src.slice(src.indexOf('</main>') + 7, src.indexOf('</body>'));
  page({ path: t, file: `half-${t}.html`, url: `/try?half=${t}`, here: '', title: TEST_PAGES[t][0], description: TEST_PAGES[t][1],
    body: `<script>if (new URLSearchParams(location.search).has('embed')) document.documentElement.classList.add('embed');</script>\n<style>${style}\n</style>\n<article class="doc testpage">${main}</article>\n${scripts}` });
  // /send and /receive were pages of their own until 2026-12-08: they forward to /try's half, keeping every parameter.
  const to = `/try?half=${t}`;
  write(`${t}.html`, `<!doctype html><meta charset="utf-8"><title>voltergeist</title><meta name="robots" content="noindex"><link rel="canonical" href="${to}">
<meta http-equiv="refresh" content="0; url=${to}"><script>location.replace('${to}' + (location.search ? '&' + location.search.slice(1) : '') + location.hash);</script>
<p><a href="${to}">voltergeist: Try it</a></p>\n`);
}
{
  const from = "if (!relay) return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;";
  const to = "if (!relay) return `wss://ws.positron.studio/room/vg-${Math.random().toString(36).slice(2, 8)}/ws`;";
  const src = read('web/common.mjs');
  if (!src.includes(from)) throw new Error(`web/common.mjs no longer has the line ${from}: update the copy-time patch in build.mjs`);
  write('common.mjs', src.replace(from, to));
}
copy('web/rtc.mjs', 'rtc.mjs');

// The library: every src/ module the pages and the demo import, followed through their own imports. None may import node:.
// A path is resolved as a URL would be: '../src/x' from a page at the root lands on /src/x.
{
  const seen = new Set(), queue = [];
  const scan = (file, text) => {
    for (const m of text.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)) {
      const spec = m[1];
      if (spec.startsWith('node:')) throw new Error(`${file} imports ${spec}: not browser safe`);
      const target = posix.normalize(posix.join(posix.dirname(file), spec)).replace(/^(\.\.\/)+/, '');
      if (target.startsWith('src/') && !seen.has(target)) { seen.add(target); queue.push(target); }
    }
  };
  for (const t of PAGES) scan(`${t}.html`, read(`web/${t}.html`));
  scan('common.mjs', read('web/common.mjs'));
  scan('rtc.mjs', read('web/rtc.mjs'));
  scan('demo.mjs', readFileSync(join(SRC, 'demo.mjs'), 'utf8'));
  while (queue.length) { const f = queue.shift(); scan(f, read(f)); copy(f, f); }
  console.log(`src modules copied: ${[...seen].sort().join(' ')}`);
}

const list = (dir, base = '') => readdirSync(join(OUT, dir)).flatMap((n) => statSync(join(OUT, dir, n)).isDirectory() ? list(join(dir, n), `${base}${n}/`) : [`${base}${n}`]);
const files = list('');
console.log(`site/: ${files.length} files, ${kb(files.reduce((a, f) => a + statSync(join(OUT, f)).size, 0))}`);
