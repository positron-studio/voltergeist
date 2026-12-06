// The smallest sender: one channel, a slow sine, 100 samples a second over UDP to tools/receive.mjs.
// node docs/minimal-send.mjs [host:port]   (default 127.0.0.1:9100)
import dgram from 'node:dgram';
import { encode, MAP, samplesMap, sampleBatcher, nowUs } from '../src/index.mjs';

const [host, port] = (process.argv[2] ?? '127.0.0.1:9100').split(':');
const sock = dgram.createSocket('udp4');
const send = (bytes) => sock.send(bytes, Number(port), host);

// What the channel means, sent once a second so a receiver that starts later still learns it.
const stream = 7, mapId = 1;
const map = samplesMap({ name: 'knob', rate: 100, channels: [{ name: 'cutoff', unit: 'V', min: 0, max: 5 }] });
const sendMap = () => send(encode({ type: MAP, stream, seq: batcher.nextSeq, clock: nowUs(), map: mapId, json: map }));

// k is samples per frame: 1 sends each sample at once, a larger k saves bytes and adds (k - 1) periods of delay.
const batcher = sampleBatcher({ stream, mapId, map, k: 1, send });
sendMap();
setInterval(sendMap, 1000);

// Each sample is stamped with the time it stands for: t0 plus i periods of 10 ms.
const t0 = nowUs();
let i = 0;
setInterval(() => {
  for (; t0 + i * 10000 <= nowUs(); i++) batcher.push([2.5 + 2.5 * Math.sin(i / 100)], t0 + i * 10000);
}, 5);
