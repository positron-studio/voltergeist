// The home page's timing model: a local simulation of jitter against playback delay. It opens no connection.
// 12 packets of 10 samples at 200 Hz (one every 50 ms), sent when full, 10 ms minimum transit plus a fixed share of the
// jitter, so the same slider values always draw the same picture. build.mjs draws the default picture into the page,
// which is what a visitor without JavaScript sees; mount() redraws it and may run twice without doubling anything.
const X = (t) => 150 + t * 0.92;
const SHARE = [0.15, 0.85, 0.25, 0.95, 0.1, 0.65, 0.35, 0.8, 0.2, 0.9, 0.45, 0.05];
const ROWS = [[60, 'Source CV'], [130, 'Packets sent'], [200, 'Packets received'], [280, 'Output CV']];
export const DEFAULTS = { wave: 'sine', jitter: 100, delay: 120 };

// A sample due at t plays at t + delay if its packet has arrived by then; otherwise the output holds the last value.
export function draw({ wave, jitter: j, delay: d }) {
  const f = (t) => { const s = Math.sin((t / 1000) * Math.PI * 4); return wave === 'square' ? (s >= 0 ? 1 : -1) : s; };
  let h = '';
  for (let t = 0; t <= 800; t += 100) h += `<path class="grid-line" d="M${X(t)} 24V315"/><text x="${X(t)}" y="335" text-anchor="middle" class="muted">${t} ms</text>`;
  for (const [y, label] of ROWS) h += `<text x="14" y="${y + 4}">${label}</text>`;
  const packets = SHARE.map((s, i) => ({ start: i * 50, send: i * 50 + 45, arrival: i * 50 + 55 + j * s }));
  // Received blocks that would overlap stack into up to three lanes, so every packet number stays readable.
  const laneEnd = [-Infinity, -Infinity, -Infinity], laneY = [196, 218, 240], lane = [];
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
    for (const [t, y, cls, hh] of [[p.send, 130, '', 24], [p.arrival, ry, isLate ? ' late' : ' ok', 20]]) {
      const b = `<rect class="pkt${cls}" x="${X(t)}" y="${y - hh / 2}" width="25" height="${hh}" rx="2"/><text class="pkt-n${cls}" x="${X(t) + 12.5}" y="${y + 4}">${i + 1}</text>`;
      if (isLate && y === ry) top += b; else h += b;
    }
  });
  h += top; // late packets and their deadlines on top of the ones that arrived in time
  let src = '', ok = '', held = '', last = 0, heldMs = 0, prevY = null;
  for (let t = 0; t < 600; t += 5) {
    const v = f(t), p = packets[Math.floor(t / 50)];
    src += `${t ? 'L' : 'M'}${X(t)} ${60 - v * 24}`;
    h += `<circle class="dot" cx="${X(t)}" cy="${60 - v * 24}" r="1.5"/>`;
    const on = p.arrival <= t + d;
    if (on) last = v; else heldMs += 5;
    const y = 280 - last * 24;
    const seg = (prevY !== null && prevY !== y ? `M${X(t + d)} ${prevY}V${y}` : '') + `M${X(t + d)} ${y}H${X(t + d + 5)}`;
    if (on) ok += seg; else held += seg;
    prevY = y;
  }
  h += `<path class="wire src" d="${src}"/><path class="wire" d="${ok}"/>${held ? `<path class="wire held" d="${held}"/>` : ''}`;
  h += `<path class="delay" d="M${X(0)} 310H${X(d)}"/><text class="delay-label" x="${X(d) + 5}" y="313">playback delay</text>`;
  h += `<path class="deadline" d="M150 352V366"/><text class="legend" x="158" y="363">deadline a late packet missed</text>`;
  h += `<path class="wire held" d="M440 359H468"/><text class="legend" x="476" y="363">output holds the last value</text>`;
  const result = late ? `${late} of ${packets.length} packets late, output held for ${heldMs} ms` : `0 of ${packets.length} packets late`;
  return { svg: h, late, heldMs, result };
}

export function mount(doc = document) {
  const $ = (id) => doc.getElementById(id);
  const wave = $('wave'), jitter = $('jitter'), buffer = $('buffer'), svg = $('timeline'), out = $('result'), reset = $('reset');
  if (!svg || !wave || !jitter || !buffer || !out) return;
  // A second run (the script injected again) takes over from the first: the old listeners go with the old controller.
  globalThis.__vgTiming?.abort();
  const ac = new AbortController();
  globalThis.__vgTiming = ac;
  const render = () => {
    const j = Number(jitter.value), d = Number(buffer.value);
    $('jv').textContent = `${j} ms`;
    $('bv').textContent = `${d} ms`;
    const r = draw({ wave: wave.value, jitter: j, delay: d });
    svg.innerHTML = r.svg;
    out.textContent = r.result;
    out.classList.toggle('miss', r.late > 0);
  };
  for (const el of [wave, jitter, buffer]) { el.disabled = false; el.addEventListener('input', render, { signal: ac.signal }); }
  // Reset: back to the defaults the page was built with. Nothing animates, so there is no motion to reduce.
  if (reset) {
    reset.disabled = false;
    reset.addEventListener('click', () => {
      wave.value = DEFAULTS.wave; jitter.value = String(DEFAULTS.jitter); buffer.value = String(DEFAULTS.delay);
      render();
    }, { signal: ac.signal });
  }
  render();
}

if (typeof document !== 'undefined') mount();
