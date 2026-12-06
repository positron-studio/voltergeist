// The home page's timing model: a local simulation of jitter against playback delay. It opens no connection.
// 12 packets of 10 samples at 200 Hz (one every 50 ms), sent when full, 10 ms minimum transit plus a fixed share of the jitter.
const $ = (id) => document.getElementById(id);
const wave = $('wave'), jitter = $('jitter'), buffer = $('buffer'), svg = $('timeline'), result = $('result');
const X = (t) => 150 + t * 0.92;
const SHARE = [0.15, 0.85, 0.25, 0.95, 0.1, 0.65, 0.35, 0.8, 0.2, 0.9, 0.45, 0.05];
const ROWS = [[60, 'Source CV'], [130, 'Packets sent'], [200, 'Packets received'], [280, 'Output CV']];

function render() {
  const j = Number(jitter.value), d = Number(buffer.value);
  $('jv').textContent = `${j} ms`;
  $('bv').textContent = `${d} ms`;
  const f = (t) => { const s = Math.sin((t / 1000) * Math.PI * 4); return wave.value === 'square' ? (s >= 0 ? 1 : -1) : s; };
  let h = '';
  for (let t = 0; t <= 800; t += 100) h += `<path class="grid-line" d="M${X(t)} 24V315"/><text x="${X(t)}" y="335" text-anchor="middle" class="muted">${t} ms</text>`;
  for (const [y, label] of ROWS) h += `<path class="track" d="M150 ${y}H886"/><text x="14" y="${y + 4}">${label}</text>`;
  const packets = SHARE.map((s, i) => ({ start: i * 50, send: i * 50 + 45, arrival: i * 50 + 55 + j * s }));
  let miss = 0;
  packets.forEach((p, i) => {
    const late = p.arrival > p.start + d;
    if (late) miss++;
    for (const [t, y, cls] of [[p.send, 130, ''], [p.arrival, 200, late ? ' late' : ' ok']]) {
      h += `<rect class="pkt${cls}" x="${X(t)}" y="${y - 12}" width="25" height="24" rx="2"/><text class="pkt-n${cls}" x="${X(t) + 12.5}" y="${y + 4}">${i + 1}</text>`;
    }
  });
  let src = '', out = '', last = 0;
  for (let t = 0; t < 600; t += 5) {
    const v = f(t), p = packets[Math.floor(t / 50)];
    src += `${t ? 'L' : 'M'}${X(t)} ${60 - v * 24}`;
    h += `<circle class="dot" cx="${X(t)}" cy="${60 - v * 24}" r="1.5"/>`;
    if (p.arrival <= t + d) last = v;
    out += `${t ? 'L' : 'M'}${X(t + d)} ${280 - last * 24}`;
  }
  h += `<path class="wire src" d="${src}"/><path class="wire" d="${out}"/>`;
  h += `<path class="delay" d="M${X(0)} 310H${X(d)}"/><text class="delay-label" x="${X(d) + 5}" y="312">playback delay</text>`;
  svg.innerHTML = h;
  result.textContent = `${miss} / ${packets.length} packets miss first-sample deadline`;
  result.classList.toggle('miss', miss > 0);
}

for (const el of [wave, jitter, buffer]) el.addEventListener('input', render);
render();
