// node decode-frames.mjs <frames.bin> <pongs.json>: every frame the sender tests produced must decode with the JS
// library, and the JS clockEstimator over the same PONGs must give the offset and rtt the sender showed.
import fs from 'node:fs';
import { decode, streamReader, clockEstimator, SAMPLES, EVENTS, MAP, PING, CLOCK } from '../../../src/index.mjs';

const [bin, pongs] = process.argv.slice(2);
const counts = {}, bad = {};
let frames = 0, values = 0, failures = 0;
const fail = (m) => { failures++; console.log(`FAIL ${m}`); };
const rd = streamReader({
  onFrame(b) {
    frames++;
    const r = decode(b);
    if (!r.ok) { bad[r.error] = (bad[r.error] ?? 0) + 1; return; }
    const f = r.frame;
    counts[f.type] = (counts[f.type] ?? 0) + 1;
    if (f.type === SAMPLES) for (const row of f.values) values += row.length;
    if (f.type === MAP && f.json.name === 'a"b\\c' && f.json.channels[0].name !== 'tab\there') fail('escaped channel name');
  },
  onError: (e) => fail(`stream ${e}`),
});
rd.push(new Uint8Array(fs.readFileSync(bin)));
if (Object.keys(bad).length) fail(`rejected by JS: ${JSON.stringify(bad)}`);
for (const t of [SAMPLES, EVENTS, MAP, PING, CLOCK]) if (!counts[t]) fail(`no frame of type ${t}`);
const p = JSON.parse(fs.readFileSync(pongs, 'utf8')), est = clockEstimator();
let best = null;
for (const [t0, t1, t2, t3] of p.pongs) best = est.pong({ t0, t1, clock: t2 }, t3);
if (!best || best.offset !== p.offset || best.rtt !== p.rtt) fail(`clock: JS ${best?.offset} / ${best?.rtt}, C ${p.offset} / ${p.rtt}`);
console.log(`js decode: ${frames} frames, ${JSON.stringify(counts)} by type, ${values} sample values; ` +
  `clockEstimator over ${p.pongs.length} pongs: offset ${best?.offset.toFixed(3)} us rtt ${best?.rtt.toFixed(3)} us (C: ${p.offset.toFixed(3)} / ${p.rtt.toFixed(3)}); ${failures} failures`);
process.exit(failures ? 1 : 0);
