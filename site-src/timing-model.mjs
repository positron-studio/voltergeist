// The home page's timing model: a local simulation of jitter against playback delay. It opens no connection.
// 12 packets of 10 samples at 200 Hz (one every 50 ms), sent when full, 10 ms minimum transit plus a fixed share of the
// jitter, so the same slider values always draw the same picture. build.mjs draws the default picture into the page,
// which is what a visitor without JavaScript sees; mount() redraws it and may run twice without doubling anything.
const X = (t) => 96 + t * 1.02;
// One packet holds SAMPLES samples at RATE Hz, so it is PERIOD ms of signal, sent when its last sample is made (STEP ms
// before the next packet starts) and TRANSIT ms on the wire: its first sample is LATENCY ms old on arrival.
export const SAMPLES = 10, RATE = 200, TRANSIT = 10;
const STEP = 1000 / RATE, PERIOD = SAMPLES * STEP, LATENCY = PERIOD - STEP + TRANSIT;
const SHARE = [0.15, 0.85, 0.25, 0.95, 0.1, 0.65, 0.35, 0.8, 0.2, 0.9, 0.45, 0.05];
const ROWS = [[34, 'source'], [86, 'sent'], [146, 'received'], [214, 'output']];
export const HEIGHT = 270;
export const DEFAULTS = { wave: 'sine', jitter: 100, delay: 120 };

// A sample due at t plays at t + delay if its packet has arrived by then; otherwise the output holds the last value.
export function draw({ wave, jitter: j, delay: d }) {
  const f = (t) => { const s = Math.sin((t / 1000) * Math.PI * 4); return wave === 'square' ? (s >= 0 ? 1 : -1) : s; };
  let h = '';
  for (let t = 0; t <= 800; t += 100) h += `<path class="grid-line" d="M${X(t)} 8V234"/><text x="${X(t)}" y="262" text-anchor="${t ? (t === 800 ? 'end' : 'middle') : 'start'}" class="muted">${t} ms</text>`;
  for (const [y, label] of ROWS) h += `<text class="lane" x="10" y="${y + 4}">${label}</text>`;
  const packets = SHARE.map((s, i) => ({ start: i * PERIOD, send: i * PERIOD + PERIOD - STEP, arrival: i * PERIOD + LATENCY + j * s }));
  // Received blocks that would overlap stack into up to three lanes, so every packet number stays readable.
  const laneEnd = [-Infinity, -Infinity, -Infinity], laneY = [126, 146, 166], lane = [];
  for (const k of packets.map((p, i) => i).sort((a, b) => packets[a].arrival - packets[b].arrival)) {
    const x = X(packets[k].arrival), free = laneEnd.findIndex((e) => e + 2 <= x);
    lane[k] = free >= 0 ? free : laneEnd.indexOf(Math.min(...laneEnd));
    laneEnd[lane[k]] = x + 25;
  }
  let late = 0, top = '';
  packets.forEach((p, i) => {
    const deadline = p.start + d, isLate = p.arrival > deadline, ry = laneY[lane[i]];
    if (isLate) {
      late++;
      top += `<path class="lateness" d="M${X(deadline)} ${ry}H${X(p.arrival)}"/><path class="deadline" d="M${X(deadline)} ${ry - 11}V${ry + 11}"/>`;
    }
    for (const [t, y, cls, hh] of [[p.send, 86, '', 20], [p.arrival, ry, isLate ? ' late' : ' ok', 18]]) {
      const b = `<rect class="pkt${cls}" x="${X(t)}" y="${y - hh / 2}" width="25" height="${hh}" rx="2"/><text class="pkt-n${cls}" x="${X(t) + 12.5}" y="${y + 4}">${i + 1}</text>`;
      if (isLate && y === ry) top += b; else h += b;
    }
  });
  h += top; // late packets and their deadlines on top of the ones that arrived in time
  let src = '', ok = '', held = '', last = 0, heldMs = 0, prevY = null;
  for (let t = 0; t < SHARE.length * PERIOD; t += STEP) {
    const v = f(t), p = packets[Math.floor(t / PERIOD)];
    src += `${t ? 'L' : 'M'}${X(t)} ${34 - v * 18}`;
    h += `<circle class="dot" cx="${X(t)}" cy="${34 - v * 18}" r="1.5"/>`;
    const on = p.arrival <= t + d;
    if (on) last = v; else heldMs += STEP;
    const y = 214 - last * 18;
    const seg = (prevY !== null && prevY !== y ? `M${X(t + d)} ${prevY}V${y}` : '') + `M${X(t + d)} ${y}H${X(t + d + STEP)}`;
    if (on) ok += seg; else held += seg;
    prevY = y;
  }
  h += `<path class="wire src" d="${src}"/><path class="wire" d="${ok}"/>${held ? `<path class="wire held" d="${held}"/>` : ''}`;
  h += `<path class="delay" d="M${X(0)} 238H${X(d)}"/><text class="delay-label" x="${X(d) + 5}" y="241">playback delay</text>`;
  const result = late ? `${late} of ${packets.length} packets late, output held for ${heldMs} ms` : `0 of ${packets.length} packets late`;
  return { svg: h, late, heldMs, result };
}

// The controls are positron's kit (/kit/, as on /try), imported here and not at the top, so build.mjs can import draw()
// in Node. The page holds the picture and the result line, which is what a visitor without JavaScript sees.
export async function mount(doc = document) {
  const panel = doc.getElementById('timing-panel'), svg = doc.getElementById('timeline');
  if (!panel || !svg || panel.dataset.mounted) return;
  panel.dataset.mounted = '1';
  const [{ el, createReport }, { createGlue }, { createIconChoice }, { createSlider, createSliderGroup }] = await Promise.all(
    ['shell', 'glue', 'choice', 'slider'].map((m) => import(`/kit/${m}.mjs`)));
  const wave = createIconChoice({ label: 'wave', value: DEFAULTS.wave, onChange: () => render(),
    options: [{ id: 'sine', icon: 'wave-sine', label: 'Sine' }, { id: 'square', icon: 'wave-square', label: 'Square' }] });
  const slide = (label, max, value) => createSlider({ label, min: 0, max, step: 5, value, unit: 'ms', onInput: () => render() });
  const jitter = slide('Jitter', 160, DEFAULTS.jitter), delay = slide('Playback delay', 240, DEFAULTS.delay);
  const left = el('div', 'vg-col');
  left.append(el('h3', 'vg-h', 'Simulation'), wave.el, createSliderGroup([jitter, delay]).el);
  // The key is the heading's, as on /try: source and output in /try's sent and played colours, and the two marks for lateness.
  const key = el('span', 'vg-key');
  key.append(el('span', 'sent', 'source'), el('span', 'played', 'output'), el('span', 'held', 'held'), el('span', 'missed', 'missed deadline'));
  const h = el('h3', 'vg-h', 'Timeline');
  h.append(key);
  const right = el('div', 'vg-col');
  right.append(h, svg.closest('.scroll'));
  const cols = el('div', 'vg-cols vg-timing');
  cols.append(left, right);
  // One readout row: what this setting costs, coloured as the picture marks it, then the simulation's fixed numbers.
  const report = createReport({ readout: { 'packets late': `of ${SHARE.length}`, 'output held': 'ms', 'per packet': 'samples', rate: 'Hz', 'min transit': 'ms', 'baseline latency': 'ms' }, showLog: false, joined: false });
  report.set('per packet', SAMPLES); report.set('rate', RATE); report.set('min transit', TRANSIT); report.set('baseline latency', LATENCY);
  panel.replaceChildren(createGlue(cols, report.top));
  function render() {
    const r = draw({ wave: wave.value(), jitter: jitter.get(), delay: delay.get() });
    svg.innerHTML = r.svg;
    report.set('packets late', r.late, r.late ? 'bad' : 'ok');
    report.set('output held', r.heldMs, r.heldMs ? 'bad' : 'ok');
  }
  render();
}

if (typeof document !== 'undefined') mount();
