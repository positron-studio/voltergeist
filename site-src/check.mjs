// After node build.mjs: every internal link, asset and import in site/ resolves (with the deploy's auto-trailing-slash
// rules), every anchor exists, every HTML page balances its tags, no page or script is over 100 KB, the downloads exist,
// and the text written for the site has no em dash or middot. Exits 1 on any failure.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, posix } from 'node:path';

const ROOT = join(dirname(new URL(import.meta.url).pathname), '..');
const OUT = process.argv[2] ? join(process.cwd(), process.argv[2]) : join(ROOT, 'site');
const fails = [];
const fail = (m) => fails.push(m);
const list = (dir) => readdirSync(join(OUT, dir)).flatMap((n) => {
  const p = dir ? `${dir}/${n}` : n;
  return statSync(join(OUT, p)).isDirectory() ? list(p) : [p];
});
const files = list('');
const fileSet = new Set(files);

// The URL a file answers at, and the file a URL path lands on (Cloudflare assets, html_handling auto-trailing-slash).
const urlOf = (f) => '/' + (f === 'index.html' ? '' : f.endsWith('/index.html') ? f.slice(0, -10) : f.endsWith('.html') ? f.slice(0, -5) : f);
function fileFor(path) {
  const p = decodeURIComponent(path).replace(/^\//, '');
  if (p === '' || p.endsWith('/')) return fileSet.has(`${p}index.html`) ? `${p}index.html` : null;
  if (fileSet.has(p) && !p.endsWith('.html')) return p;
  if (fileSet.has(`${p}.html`)) return `${p}.html`;
  if (fileSet.has(`${p}/index.html`)) return `${p}/index.html`; // answered with a redirect to the slash
  if (fileSet.has(p)) return p; // a .html asked for by name redirects to its clean URL
  return null;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const OPTIONAL_END = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'thead', 'tbody', 'option']);
const idsOf = new Map();
const refs = []; // { from, url, what }

function balance(f, html) {
  const body = html.replace(/<!--[^]*?-->/g, '').replace(/<(script|style)\b[^>]*>[^]*?<\/\1>/gi, '<$1></$1>');
  const stack = [];
  for (const m of body.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*?(\/?)>/g)) {
    const [, close, raw, self] = m, tag = raw.toLowerCase();
    if (VOID.has(tag) || self) continue;
    if (!close) { stack.push(tag); continue; }
    while (stack.length && stack.at(-1) !== tag && OPTIONAL_END.has(stack.at(-1))) stack.pop();
    if (stack.at(-1) !== tag) { fail(`${f}: </${tag}> closes <${stack.at(-1) ?? 'nothing'}> (offset ${m.index})`); return; }
    stack.pop();
  }
  const left = stack.filter((t) => !OPTIONAL_END.has(t));
  if (left.length) fail(`${f}: unclosed ${left.map((t) => `<${t}>`).join(' ')}`);
  if (!/^<!doctype html>/i.test(html.trimStart())) fail(`${f}: no doctype`);
}

const importsOf = (text) => [...text.matchAll(/^\s*(?:import|export)\s[^'"]*?\sfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? m[2]);

for (const f of files) {
  const size = statSync(join(OUT, f)).size;
  // kit/ is positron's kit copied as it is: shell.css is 223 KB, 52 KB as brotli on the wire.
  if (/\.(html|css|mjs|js)$/.test(f) && size > 100 * 1024 && !f.startsWith('kit/')) fail(`${f}: ${size} bytes, over 100 KB`);
  if (f.endsWith('.html')) {
    const html = readFileSync(join(OUT, f), 'utf8');
    balance(f, html);
    idsOf.set(f, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
    for (const m of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) refs.push({ from: f, url: m[1].replace(/&amp;/g, '&') });
    for (const s of html.matchAll(/<script\b[^>]*type="module"[^>]*>([^]*?)<\/script>/g)) for (const u of importsOf(s[1])) refs.push({ from: f, url: u, what: 'import' });
    if (!/<title>[^<]+<\/title>/.test(html)) fail(`${f}: no title`);
  } else if (f.endsWith('.mjs')) {
    for (const u of importsOf(readFileSync(join(OUT, f), 'utf8'))) {
      if (u.startsWith('node:')) fail(`${f}: imports ${u}, not browser safe`);
      else refs.push({ from: f, url: u, what: 'import' });
    }
  }
}

let checked = 0;
for (const r of refs) {
  if (/^(https?:|mailto:|data:|wss?:)/.test(r.url)) continue;
  checked++;
  const base = r.from.endsWith('.html') ? urlOf(r.from) : '/' + r.from;
  const u = new URL(r.url, `https://site.invalid${base}`);
  const target = fileFor(u.pathname);
  if (!target) { fail(`${r.from}: ${r.what ?? 'link'} ${r.url} resolves to ${u.pathname}, which is not in the site`); continue; }
  if (u.hash && target.endsWith('.html')) {
    const id = decodeURIComponent(u.hash.slice(1));
    if (!idsOf.get(target)?.has(id)) fail(`${r.from}: ${r.url} names #${id}, which ${target} does not have`);
  }
}

// The downloads: each file the repository has must be in the site.
const want = [['c/voltergeist.h', 'c/voltergeist.h'],
  ...readdirSync(join(ROOT, 'vectors')).filter((n) => n.endsWith('.json')).map((n) => [`vectors/${n}`, `vectors/${n}`]),
  ...(existsSync(join(ROOT, 'plugins/vcv/README.md')) && existsSync(join(ROOT, 'plugins/vcv/dist')) ? readdirSync(join(ROOT, 'plugins/vcv/dist')).filter((n) => n.endsWith('.vcvplugin')).map((n) => [`plugins/vcv/dist/${n}`, `vcv/${n}`]) : [])];
for (const [from, to] of want) {
  if (!existsSync(join(ROOT, from))) continue;
  if (!fileSet.has(to)) fail(`download ${to} (from ${from}) is missing`);
  else if (statSync(join(ROOT, from)).size !== statSync(join(OUT, to)).size) fail(`download ${to} differs in size from ${from}`);
}
for (const f of ['index.html', '404.html', 'style.css']) if (!fileSet.has(f)) fail(`${f} is missing`);

// The words written for the site, not the repository's own Markdown.
for (const n of [...readdirSync(join(ROOT, 'site-src')).filter((n) => /\.(html|mjs|css)$/.test(n)), '../build.mjs']) {
  const text = readFileSync(join(ROOT, 'site-src', n), 'utf8');
  if (/[\u2014\u00b7]/.test(text)) fail(`site-src/${n} has an em dash or a middot`);
}

const pages = files.filter((f) => f.endsWith('.html'));
console.log(`${pages.length} pages, ${files.length} files, ${checked} internal references checked`);
for (const f of pages) console.log(`  ${urlOf(f).padEnd(18)} ${(statSync(join(OUT, f)).size / 1024).toFixed(1).padStart(6)} KB`);
if (fails.length) { console.log(`FAIL, ${fails.length}:`); for (const m of fails) console.log(`  ${m}`); process.exit(1); }
console.log('ok');
