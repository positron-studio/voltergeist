// A small Markdown converter for what this repository's files use: headings with ids, paragraphs, lists (nested),
// tables, fenced code, inline code, links, bare URLs, emphasis and images. Not CommonMark; written for these files.

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const slug = (s) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, '').replace(/[`*_"'()[\],.:;!?/\\]/g, '')
  .trim().replace(/\s+/g, '-').replace(/[^a-z0-9À-ɏ-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'section';

// opts.link(href) maps a link or image target to the site's path; opts.code(text) may return a href for an inline code span;
// opts.highlight(lang, text) returns a fenced block's HTML.
export function inline(src, opts = {}) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  let s = src.replace(/`([^`]+)`/g, (_, c) => {
    const href = opts.code?.(c);
    return hold(href ? `<a href="${esc(href)}"><code>${esc(c)}</code></a>` : `<code>${esc(c)}</code>`);
  });
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, u) => hold(`<img src="${esc(opts.link?.(u) ?? u)}" alt="${esc(alt)}" loading="lazy">`));
  // A label's code spans are already held in this call's keep, so resolve them here (unlinked: no anchor in an anchor).
  const label = (t) => esc(t).replace(/\*\*(?=\S)([^]*?\S)\*\*/g, '<strong>$1</strong>').replace(/\u0000(\d+)\u0000/g, (_, i) => keep[i].replace(/^<a [^>]*>([^]*)<\/a>$/, '$1'));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => hold(`<a href="${esc(opts.link?.(u) ?? u)}">${label(t)}</a>`));
  s = s.replace(/https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"*]/g, (u) => hold(`<a href="${esc(u)}">${esc(u)}</a>`));
  s = esc(s);
  s = s.replace(/\*\*(?=\S)([^]*?\S)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[i]);
}

const MARK = /^( *)([-*+]|\d+[.)]) +(.*)$/;
const indentOf = (l) => l.match(/^ */)[0].length;
const isTable = (l) => /^\s*\|.*\|\s*$/.test(l);
const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

function blocks(lines, opts, out) {
  let i = 0;
  const html = [];
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = /^(\s*)(```|~~~)(\S*)/.exec(l))) {
      const fence = m[2], body = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence); i++) body.push(lines[i].slice(Math.min(m[1].length, indentOf(lines[i]))));
      i++;
      const code = body.join('\n');
      html.push(`<pre${m[3] ? ` data-lang="${esc(m[3])}"` : ''}><code>${opts.highlight ? opts.highlight(m[3], code) : esc(code)}</code></pre>`);
      continue;
    }
    if ((m = /^(#{1,6}) +(.*?)#*\s*$/.exec(l))) {
      const level = m[1].length, text = m[2];
      let id = slug(text), n = 2;
      while (out.ids.has(id)) id = `${slug(text)}-${n++}`;
      out.ids.add(id);
      out.headings.push({ level, id, html: inline(text, { ...opts, code: null }) });
      html.push(`<h${level} id="${id}">${inline(text, { ...opts, code: null })}</h${level}>`);
      i++;
      continue;
    }
    if (/^ *(-{3,}|\*{3,}) *$/.test(l)) { html.push('<hr>'); i++; continue; }
    if (isTable(l) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const head = cells(l), align = cells(lines[i + 1]).map((c) => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : ''));
      const td = (tag, c, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(c, opts)}</${tag}>`;
      const rows = [];
      for (i += 2; i < lines.length && isTable(lines[i]); i++) rows.push(`<tr>${cells(lines[i]).map((c, k) => td('td', c, k)).join('')}</tr>`);
      html.push(`<div class="table"><table><thead><tr>${head.map((c, k) => td('th', c, k)).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
      continue;
    }
    if (/^ *> ?/.test(l)) {
      const body = [];
      for (; i < lines.length && /^ *> ?/.test(lines[i]); i++) body.push(lines[i].replace(/^ *> ?/, ''));
      html.push(`<blockquote>${blocks(body, opts, out)}</blockquote>`);
      continue;
    }
    if ((m = MARK.exec(l))) {
      const base = m[1].length, ordered = /\d/.test(m[2]), items = [];
      let loose = false;
      while (i < lines.length) {
        const im = MARK.exec(lines[i]);
        if (!im || im[1].length !== base || /\d/.test(im[2]) !== ordered) break;
        const content = im[1].length + im[2].length + 1, body = [im[3]];
        for (i++; i < lines.length; i++) {
          const n = lines[i];
          if (!n.trim()) {
            const next = lines.slice(i + 1).find((x) => x.trim());
            if (next !== undefined && indentOf(next) > base) { body.push(''); loose = true; continue; }
            break;
          }
          const nm = MARK.exec(n);
          if (nm && nm[1].length <= base) break;
          if (!nm && indentOf(n) <= base && lines[i - 1].trim() === '') break;
          if (!nm && indentOf(n) <= base && (isTable(n) || /^#|^```/.test(n))) break;
          body.push(indentOf(n) >= content ? n.slice(content) : n.trimStart());
        }
        items.push(body);
        if (i < lines.length && !lines[i].trim()) {
          const next = lines.slice(i).find((x) => x.trim());
          const nm = next && MARK.exec(next);
          if (nm && nm[1].length === base) { loose = true; while (!lines[i].trim()) i++; }
        }
      }
      const tag = ordered ? 'ol' : 'ul', start = ordered && parseInt(m[2], 10) !== 1 ? ` start="${parseInt(m[2], 10)}"` : '';
      html.push(`<${tag}${start}>${items.map((b) => {
        let h = blocks(b, opts, out);
        if (!loose) h = h.replace(/^<p>([^]*?)<\/p>/, '$1');
        return `<li>${h}</li>`;
      }).join('')}</${tag}>`);
      continue;
    }
    const para = [];
    for (; i < lines.length; i++) {
      const n = lines[i];
      if (!n.trim() || /^(#{1,6} |```|~~~| *> ?)/.test(n) || MARK.test(n) || (isTable(n) && para.length === 0)) break;
      if (isTable(n) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) break;
      para.push(n.trim());
    }
    if (!para.length) { para.push(lines[i].trim()); i++; }
    html.push(`<p>${inline(para.join('\n'), opts)}</p>`);
  }
  return html.join('\n');
}

// Returns { html, headings, title }: the first h1 is taken out as the title.
export function markdown(src, opts = {}) {
  const out = { ids: new Set(), headings: [] };
  const lines = src.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  let html = blocks(lines, opts, out);
  const h1 = out.headings.find((h) => h.level === 1);
  if (h1) html = html.replace(new RegExp(`<h1 id="${h1.id}">[^]*?</h1>\\n?`), '');
  return { html, headings: out.headings.filter((h) => h.level > 1), title: h1?.html ?? '' };
}
