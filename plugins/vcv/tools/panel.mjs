// node tools/panel.mjs <inter-600.woff> <inter-700.woff> <rack res dir>
// Writes res/VoltergeistRX.svg, res/VoltergeistTX.svg and their -dark twins (text as paths, as Fundamental's panels), and
// build/preview-rx-{light,dark}.svg and build/preview-tx-{light,dark}.svg with Rack's own component SVGs placed where
// the widgets put them. Positions are in mm and must match src/VoltergeistRX.cpp and src/VoltergeistTX.cpp.
import fs from 'node:fs';
import path from 'node:path';
import opentype from 'opentype.js';

const [semi, bold, rackRes] = process.argv.slice(2);
const here = path.dirname(new URL(import.meta.url).pathname);
const root = process.env.VGR_ROOT || path.join(here, '..');
const load = (f) => { const b = fs.readFileSync(f); return opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const fSemi = load(semi), fBold = load(bold), fMono = load(path.join(rackRes, "fonts/ShareTechMono-Regular.ttf"));

const W = 150, H = 380, MM = 75 / 25.4;
const mm = (v) => +(v * MM).toFixed(3);

// Text centred on x (mm), baseline y (mm), size in px.
const text = (font, s, x, y, size, fill, anchor = 'middle') => {
  const w = font.getAdvanceWidth(s, size);
  const x0 = anchor === 'middle' ? mm(x) - w / 2 : mm(x);
  return `<path d="${font.getPath(s, x0, mm(y), size).toPathData(3)}" fill="${fill}"/>`;
};

const ROWS = [59, 70, 81, 92];
const COLS = [13.0, 36.3];

const colours = (dark) => ({
  bgA: dark ? '#2a2a2b' : '#ebebeb', bgB: dark ? '#171717' : '#e1e1e1',
  ink: dark ? '#ebebeb' : '#1f1f1f', plate: dark ? '#ededed' : '#1f1f1f', plateInk: dark ? '#1f1f1f' : '#ebebeb',
});
const open = (k) => [
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
  `<defs><linearGradient id="bg" x1="75" x2="75" y1="0" y2="${H}" gradientUnits="userSpaceOnUse">`
    + `<stop offset="0" stop-color="${k.bgA}"/><stop offset="1" stop-color="${k.bgB}"/></linearGradient></defs>`,
  `<rect width="${W}" height="${H}" fill="url(#bg)"/>`,
];

// The receiver: outputs on a dark plate, as Fundamental marks outputs.
function panel(dark) {
  const k = colours(dark), out = open(k);
  out.push(text(fBold, 'VOLTERGEIST RX', 25.4, 7.4, 9.5, k.ink));
  for (const [s, x] of [['LINK', 8.5], ['CLOCK', 19.0], ['DELAY', 31.5], ['STREAM', 43.5]]) out.push(text(fSemi, s, x, 33.6, 6.6, k.ink));
  out.push(`<rect x="${mm(2.5)}" y="${mm(48)}" width="${mm(45.8)}" height="${mm(69)}" rx="2.83465" fill="${k.plate}"/>`);
  out.push(text(fSemi, 'CV OUT', 25.4, 52.9, 6.6, k.plateInk));
  for (let i = 0; i < 8; i++) {
    const x = COLS[i < 4 ? 0 : 1] - 7.4, y = ROWS[i % 4];
    out.push(text(fSemi, String(i + 1), x, y + 1.15, 7.2, k.plateInk));
  }
  out.push(text(fSemi, 'POLY', COLS[0], 102.4, 6.6, k.plateInk));
  out.push(text(fSemi, 'GATES', COLS[1], 102.4, 6.6, k.plateInk));
  out.push(text(fSemi, 'UDP RECEIVER', 25.4, 125.9, 5.2, k.ink));
  out.push('</svg>');
  return out.join('\n');
}

// The sender: inputs on the bare panel, as Fundamental marks inputs; a thin outline groups them.
function panelTx(dark) {
  const k = colours(dark), out = open(k);
  out.push(text(fBold, 'VOLTERGEIST TX', 25.4, 7.4, 9.5, k.ink));
  for (const [s, x] of [['LINK', 8.5], ['SEND', 19.0], ['RATE', 31.5], ['ON', 43.5]]) out.push(text(fSemi, s, x, 33.6, 6.6, k.ink));
  out.push(text(fSemi, '250', 26.6, 46.9, 4.6, k.ink));
  out.push(text(fSemi, '4k', 36.6, 46.9, 4.6, k.ink));
  out.push(`<rect x="${mm(2.5)}" y="${mm(48)}" width="${mm(45.8)}" height="${mm(69)}" rx="2.83465" fill="none" stroke="${k.ink}" stroke-width="0.8"/>`);
  out.push(text(fSemi, 'CV IN', 25.4, 52.9, 6.6, k.ink));
  for (let i = 0; i < 8; i++) {
    const x = COLS[i < 4 ? 0 : 1] - 7.4, y = ROWS[i % 4];
    out.push(text(fSemi, String(i + 1), x, y + 1.15, 7.2, k.ink));
  }
  out.push(text(fSemi, 'POLY', COLS[0], 102.4, 6.6, k.ink));
  out.push(text(fSemi, 'GATES', COLS[1], 102.4, 6.6, k.ink));
  out.push(text(fSemi, 'UDP SENDER', 25.4, 125.9, 5.2, k.ink));
  out.push('</svg>');
  return out.join('\n');
}

// ---- preview: the panel plus Rack's component SVGs, as the widget places them

let uid = 0;
const svgSize = (src) => {
  const num = (a) => {
    const m = src.match(new RegExp(`<svg[^>]*\\s${a}="([0-9.]+)(mm|px)?"`));
    return m ? (m[2] === 'mm' ? +m[1] * MM : +m[1]) : null;
  };
  return { w: num('width'), h: num('height') };
};
// Inline a component SVG with its top left at (x, y) px, ids made unique.
const place = (file, x, y, extra = '') => {
  let src = fs.readFileSync(path.join(rackRes, 'ComponentLibrary', file), 'utf8').replace(/<\?xml[^>]*>/, '').replace(/<!DOCTYPE[^>]*>/, '');
  const { w, h } = svgSize(src);
  const p = `u${uid++}_`;
  src = src.replace(/id="([^"]+)"/g, `id="${p}$1"`).replace(/url\(#([^)]+)\)/g, `url(#${p}$1)`).replace(/xlink:href="#([^"]+)"/g, `xlink:href="#${p}$1"`);
  for (const a of ["width", "height", "x", "y"]) src = src.replace(new RegExp(`<svg([^>]*?)\\s${a}="[^"]*"`), "<svg$1");
  src = src.replace(/<svg/, `<svg x="${x}" y="${y}" width="${w}" height="${h}"`);
  return { svg: extra ? `<g ${extra}>${src}</g>` : src, w, h };
};
const centred = (file, cx, cy, extra) => {
  const { w, h } = place(file, 0, 0);
  uid--;
  return place(file, mm(cx) - w / 2, mm(cy) - h / 2, extra).svg;
};
const lit = (file, cx, cy, color) => {
  const { w } = place(file, 0, 0);
  uid--;
  return centred(file, cx, cy) + `<circle cx="${mm(cx)}" cy="${mm(cy)}" r="${(w / 2) * 0.75}" fill="${color}"/>`;
};
const frame = (body, dark, lines) => {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`, body];
  const screw = dark ? 'ScrewBlack.svg' : 'ScrewSilver.svg';
  for (const [x, y] of [[15, 0], [W - 30, 0], [15, H - 15], [W - 30, H - 15]]) out.push(place(screw, x, y).svg);
  out.push(`<rect x="${mm(3)}" y="${mm(11.5)}" width="${mm(44.8)}" height="${mm(17)}" rx="5" fill="#000"/>`);
  lines.forEach((s, i) => {
    out.push(`<path d="${fMono.getPath(s, mm(3) + 6, mm(11.5) + 16 + 15 * i, 11).toPathData(3)}" fill="#ffd714"/>`);
  });
  return out;
};
const strip = (svg) => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');

function preview(dark) {
  const out = frame(strip(panel(dark)), dark, ['9100  test 1/2', 'clock drift +0.03ms', 'lost 0  late 2']);
  const port = dark ? 'PJ301M-dark.svg' : 'PJ301M.svg';
  out.push(lit('MediumLight.svg', 8.5, 40, '#00e000'));
  out.push(lit('MediumLight.svg', 19.0, 40, '#00e000'));
  out.push(centred('RoundBlackKnob_bg.svg', 31.5, 40));
  const ang = -150 + ((40 - 10) / 190) * 300;  // the default 40 ms
  out.push(centred('RoundBlackKnob.svg', 31.5, 40, `transform="rotate(${ang} ${mm(31.5)} ${mm(40)})"`));
  out.push(centred('VCVButton_0.svg', 43.5, 40));
  for (let i = 0; i < 8; i++) {
    const x = COLS[i < 4 ? 0 : 1], y = ROWS[i % 4];
    out.push(centred(port, x, y));
    out.push(lit('SmallLight.svg', x + 6.5, y, i < 3 ? `rgba(0,224,0,${0.9 - i * 0.3})` : 'rgba(0,0,0,0)'));
  }
  out.push(centred(port, COLS[0], 109));
  out.push(centred(port, COLS[1], 109));
  out.push('</svg>');
  return out.join('\n');
}

function previewTx(dark) {
  const out = frame(strip(panelTx(dark)), dark, ['127.0.0.1:9100 rack', 'clk +0.01 rtt 0.21ms', 'lost 0  late 0']);
  const port = dark ? 'PJ301M-dark.svg' : 'PJ301M.svg';
  out.push(lit('MediumLight.svg', 8.5, 40, '#00e000'));
  out.push(lit('MediumLight.svg', 19.0, 40, '#00e000'));
  out.push(centred('RoundBlackKnob_bg.svg', 31.5, 40));
  out.push(centred('RoundBlackKnob.svg', 31.5, 40));  // 1000, the middle of five steps
  out.push(centred('VCVButton_1.svg', 43.5, 40));
  out.push(`<circle cx="${mm(43.5)}" cy="${mm(40)}" r="4.5" fill="#ffffff" opacity="0.9"/>`);
  for (let i = 0; i < 8; i++) out.push(centred(port, COLS[i < 4 ? 0 : 1], ROWS[i % 4]));
  out.push(centred(port, COLS[0], 109));
  out.push(centred(port, COLS[1], 109));
  out.push('</svg>');
  return out.join('\n');
}

fs.mkdirSync(path.join(root, 'res'), { recursive: true });
fs.mkdirSync(path.join(root, 'build'), { recursive: true });
fs.writeFileSync(path.join(root, 'res/VoltergeistRX.svg'), panel(false));
fs.writeFileSync(path.join(root, 'res/VoltergeistRX-dark.svg'), panel(true));
fs.writeFileSync(path.join(root, 'res/VoltergeistTX.svg'), panelTx(false));
fs.writeFileSync(path.join(root, 'res/VoltergeistTX-dark.svg'), panelTx(true));
fs.writeFileSync(path.join(root, 'build/preview-rx-light.svg'), preview(false));
fs.writeFileSync(path.join(root, 'build/preview-rx-dark.svg'), preview(true));
fs.writeFileSync(path.join(root, 'build/preview-tx-light.svg'), previewTx(false));
fs.writeFileSync(path.join(root, 'build/preview-tx-dark.svg'), previewTx(true));
console.log('panel: res/Voltergeist{RX,TX}{,-dark}.svg, build/preview-{rx,tx}-*.svg');
