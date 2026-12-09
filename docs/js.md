# JS

The library for Node 22 or newer and the browser, with no dependencies.

## Get it

In Node, from npm:

```sh
npm install voltergeist
```

```js
import { encode, decode, createReceiver } from 'voltergeist';
import { midiOut } from 'voltergeist/midi';         // Node only: MIDI out to a device file or a command
import { mcp4728Out } from 'voltergeist/mcp4728';      // Node only: an MCP4728 DAC over I2C
```

In the browser, nothing to install: jsDelivr bundles the package into one minified module (32 KB, one request).

```js
import { encode, decode, createReceiver } from 'https://cdn.jsdelivr.net/npm/voltergeist@0.1.0/+esm';
```

- `https://esm.run/voltergeist@0.1.0` is the same file under a shorter name.
- `@0.1` instead of `@0.1.0` follows fixes; the full version never changes under you.
- The bundle is made on request, so it cannot carry an `integrity` hash. For that, import the unbundled source,
  `https://cdn.jsdelivr.net/npm/voltergeist@0.1.0/src/index.mjs` (14 files).

The command line tools need no install either: `npx voltergeist <tool>` ([CLI](cli.md)).

Each example below was run with `node` in a clone's root on 2026-12-08 (macOS, Node 25.9), where `'voltergeist'`
resolves to the clone itself. The output under it is what it printed.

## Decode a frame

`encode` turns a frame object into bytes and `decode` turns bytes back into `{ ok, frame }` or `{ ok: false, error }`.

```js
import { encode, decode, SAMPLES, F32 } from 'voltergeist';

// Two samples of three channels, 1 ms apart (the rate comes from the stream's MAP).
const bytes = encode({ type: SAMPLES, stream: 7, seq: 100, clock: 1_000_000, map: 1,
  channels: 3, format: F32, values: [[0.5, -1, 0.25], [0.5, -0.5, 0.125]] });
console.log(bytes.length, 'bytes:', Buffer.from(bytes.subarray(0, 16)).toString('hex'));

const r = decode(bytes);
console.log(r.ok, r.frame);
console.log(decode(bytes.subarray(0, 20)));   // cut short: rejected, with the reason
```

```text
48 bytes: 10010700640000000000000080842e41
true {
  type: 1,
  stream: 7,
  seq: 100,
  clock: 1000000,
  channels: 3,
  format: 1,
  map: 1,
  redundant: 0,
  values: [ [ 0.5, -1, 0.25 ], [ 0.5, -0.5, 0.125 ] ]
}
{ ok: false, error: 'short' }
```

## Send samples over UDP

`docs/minimal-send.mjs`: one channel, `cutoff`, 0 to 5 V, 100 samples a second. A MAP says what the channel is,
and `sampleBatcher` stamps and packs the samples.

```js
// The smallest sender: one channel, a slow sine, 100 samples a second over UDP to tools/receive.mjs.
// node docs/minimal-send.mjs [host:port]   (default 127.0.0.1:9100)
import dgram from 'node:dgram';
import { encode, MAP, samplesMap, sampleBatcher, nowUs } from 'voltergeist';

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
```

```sh
$ npx voltergeist receive --port 39212          # terminal 1
$ node docs/minimal-send.mjs 127.0.0.1:39212    # terminal 2
```

```text
receive: udp 0.0.0.0:39212, delay 20 ms, hold
127.0.0.1:58513 stream 7 knob (samples): 82 frames, 82 received, 0 lost, 0 recovered, 0 late, 0 fired late, jitter 2.18 ms, offset 0.743 ms (transit), ok 4.282
127.0.0.1:58513 stream 7 knob (samples): 182 frames, 182 received, 0 lost, 0 recovered, 0 late, 0 fired late, jitter 1.67 ms, offset 0.743 ms (transit), ok 4.938
```

`(transit)`: this sender does not answer for its clock, so the receiver guessed the offset from the fastest frame.
`tools/send.mjs` sends PING and CLOCK, and its streams read `(clock)`.

## Receive and play

`createReceiver` takes decoded frames and plays each stream out a fixed delay after its clock. An output asks it for
what is due now: `read` for a sample stream, `due` for events. `rx.setDelay(us)` moves the delay without losing the
streams (the /try page's slider). This one answers PING so the sender finds its clock, and
sends every channel as OSC to port 9000 (Pure Data, Max, TouchDesigner).

```js
import dgram from 'node:dgram';
import { decode, encode, createReceiver, oscOut, oscName, nowUs, PING, PONG } from 'voltergeist';

const rx = createReceiver({ delay: 20_000 });          // play each sample 20 ms after its clock (microseconds)
const sock = dgram.createSocket('udp4');
sock.on('message', (msg, from) => {
  const arrival = nowUs(), r = decode(new Uint8Array(msg));
  if (!r.ok) return;
  const f = r.frame;
  if (f.type === PING) {                                // answer, so the sender can find our clock
    sock.send(encode({ type: PONG, stream: f.stream, seq: f.seq, clock: nowUs(), t0: f.clock, t1: arrival }), from.port, from.address);
  } else rx.handle(f, arrival, `${from.address}:${from.port}`);
});
sock.bind(9100);

// The output: OSC to Pure Data, Max or TouchDesigner on port 9000, changed values only, at most 200 a second per address.
const osc = oscOut({ send: (bytes) => sock.send(bytes, 9000, '127.0.0.1') });

// A tick every 2 ms on fixed deadlines, so the rate does not drift. A Node timer fires up to a few ms late; read(now)
// gives the value for the moment it ran, and a missed deadline is skipped, not made up.
const PERIOD = 2000;
let next = nowUs(), ticks = 0, worst = 0, fired = 0;
(function tick() {
  const now = nowUs();
  worst = Math.max(worst, now - next);
  for (const s of rx.streams()) {
    if (!s.map) continue;
    const base = `/${oscName(s.map.name)}/`;
    if (s.map.kind === 'samples') {
      const r = rx.read(s.key, s.id, now);
      r?.values?.forEach((v, c) => osc.value(base + oscName(r.names[c]), v));
    } else {
      for (const { event: e } of rx.due(s.key, s.id, now)) { fired++; osc.event(base + oscName(e.name ?? `ch${e.channel}`), 'f', [e.value]); }
    }
  }
  osc.tick(now);
  ticks++;
  next += PERIOD;
  while (next <= now) next += PERIOD;                  // skip what was missed
  setTimeout(tick, Math.max(0, next - nowUs()) / 1000);
})();

setInterval(() => {                                     // a status line once a second, apart from the output
  console.log(`${ticks} ticks, worst ${(worst / 1000).toFixed(1)} ms late, ${fired} events`);
  ticks = 0; worst = 0; fired = 0;
}, 1000);
```

With `npx voltergeist send --to 127.0.0.1:9100 --gate` running beside it (2026-12-08, macOS, Node 25.9):

```text
500 ticks, worst 2.9 ms late, 4 events
500 ticks, worst 1.9 ms late, 4 events
500 ticks, worst 1.0 ms late, 4 events
```

A listener on port 9000 got `/test/ramp1`, `/test/sine2` and `/test/ramp4` about 166 times a second each (the cap is
200), and `/test/square3` and `/test/gate` only when they changed.

- **How precise.** A Node timer fires up to a few ms late. The fixed deadlines keep the rate from drifting, and `read(now)`
  gives the value for when the tick ran, so the error stays under one tick plus the timer's lateness and never adds up.
  Fine for control signals, OSC and MIDI.
- **For exact timing**, read inside an AudioWorklet (place an event on its sample in the block) or in C on a hardware
  timer, as `firmware/linux/vgrx` does.
- **Not faster than about 500 ticks a second in Node**: `setTimeout` waits at least 1 ms and fires late. 1 ms
  `setInterval` ran 4,340 times in 5 s here.

The options, with their defaults. Times are in microseconds, and the rules are in protocol section 6.

```js
createReceiver({ delay: 20000, mode: 'hold' /* or 'interpolate' */, eventLate: 10000, sysex: false,
  limits: [] /* [{ ch, clamp, slew, start }] */, cap: 16384, eventCap: 4096, closeOnLoss: true,
  stale: 3e6, forget: 60e6, fallback: 'hold' /* 'rest' or a value */, fallbacks: [] /* [{ ch, to, after }] */,
  restartBack: 1e6, offsetSlew: 1000, offsetStep: 1e5 })
```

## Clock sync

A sender learns the offset to the receiver's clock from PING and PONG, and tells the receiver in a CLOCK frame.
`tools/receive.mjs` answers pings, so this runs against it.

```js
import dgram from 'node:dgram';
import { encode, decode, PING, PONG, CLOCK, clockEstimator, nowUs } from 'voltergeist';

// Ask a receiver for its clock: PING out, PONG back, then tell it the offset in a CLOCK frame (PROTOCOL.md 5).
const sock = dgram.createSocket('udp4'), est = clockEstimator();
const send = (f) => sock.send(encode({ stream: 7, seq: 0, clock: nowUs(), ...f }), 9100, '127.0.0.1');
sock.on('message', (msg) => {
  const t3 = nowUs(), r = decode(new Uint8Array(msg));
  if (r.ok && r.frame.type === PONG) est.pong(r.frame, t3);
});
let n = 0;
const timer = setInterval(() => {
  if (n++ < 20) return send({ type: PING });
  clearInterval(timer);
  const best = est.best();
  console.log(`offset ${(best.offset / 1000).toFixed(3)} ms, rtt ${(best.rtt / 1000).toFixed(3)} ms, from ${best.used} of ${best.n} pongs`);
  send({ type: CLOCK, stream: 0, offset: best.offset, rtt: best.rtt });   // the receiver adds it to our clock
  setTimeout(() => sock.close(), 50);
}, 50);
```

```text
offset 0.151 ms, rtt 1.337 ms, from 7 of 20 pongs
```

`clockEstimator` keeps the last 120 pongs and takes the median offset of the fastest third (protocol section 5.3).

## MIDI frames

MIDI messages ride a stream of their own, each timed on the same clock as the CV.

```js
import { encode, decode, MIDI, CLOCK, noteOn, noteOff, pitchBend, midi14, createReceiver } from 'voltergeist';

// A note and a 14 bit pitch bend, each timed by its offset in microseconds from the frame's clock.
const bytes = encode({ type: MIDI, stream: 9, seq: 0, clock: 5_000_000, messages: [
  { offset: 0, bytes: noteOn(0, 60, 100) },
  { offset: 1_000, bytes: pitchBend(0, midi14(0.25)) },
  { offset: 250_000, bytes: noteOff(0, 60) },
] });
const { frame } = decode(bytes);
for (const m of frame.messages) console.log(frame.clock + m.offset, m.bytes.map((b) => b.toString(16).padStart(2, '0')).join(' '));

// A receiver hands each message out delay after its clock. SysEx is dropped unless createReceiver({ sysex: true }).
const rx = createReceiver({ delay: 20_000 });
rx.handle({ type: CLOCK, stream: 0, offset: 0, rtt: 0 }, 5_000_000, 'a');   // the two clocks agree, here
rx.handle(frame, 5_000_500, 'a');
for (const t of [5_019_999, 5_021_000, 5_270_000]) console.log(t, rx.due('a', 9, t).map((e) => e.event.midi));
```

```text
5000000 90 3c 64
5001000 e0 7f 4f
5250000 80 3c 00
5019999 []
5021000 [ [ 144, 60, 100 ], [ 224, 127, 79 ] ]
5270000 [ [ 128, 60, 0 ] ]
```

## A receiver from PROTOCOL.md alone

`docs/minimal-receive.mjs` is a core receiver written from `PROTOCOL.md` with no library, about 100 lines: SAMPLES and MAP
over UDP, played out a fixed delay after their clock, every other type skipped. Its `parseFrame` is checked against
every golden vector. Beside `node docs/minimal-send.mjs 127.0.0.1:39211`:

```sh
$ node docs/minimal-receive.mjs 39211
```

```text
minimal-receive: udp 39211, delay 20 ms
0.50 s  127.0.0.1:51518/7 knob  2.948
0.75 s  127.0.0.1:51518/7 knob  3.542
1.00 s  127.0.0.1:51518/7 knob  4.072
1.25 s  127.0.0.1:51518/7 knob  4.504
```

## Browser pages

On the website: https://voltergeist.positron.studio/try is a sender and a receiver in one random relay room, with a
WebSocket or WebRTC switch, a picture of what was sent and what was played, and a playout delay slider. `?half=send` or
`?half=receive` shows one of them alone, for a device of its own; the links under the panel carry the room. Its controls
are positron's kit (`site-src/kit/`), its engines [web/sender.mjs](../web/sender.mjs) and
[web/listener.mjs](../web/listener.mjs), which the two repository pages use too. Nothing to install:

- [Send](../web/send.html): a test signal (four channels at 1 kHz) or a MIDI input, into a relay room.
- [Receive](../web/receive.html): plays a room's frames out, shows each channel, and sends them to a MIDI output.

Tested 2026-12-06: `node web/check.mjs` runs both pages in headless Chrome through the public relay and checks every
frame (52 of 52).

Press **Start** on Send. The Receive page shows:

- a stream named `browser`
- four moving channels
- *received* climbing by about 1,000 a second
- *lost* at 0

Over the relay it plays each sample 80 ms after it was made. If *late* climbs, add `&delay=150` to its address.

- One Receive page per room: a second one corrupts the first one's clock.
- The relay has no authentication, so do not drive physical outputs from a public room.

| parameter | page | meaning |
| --- | --- | --- |
| `relay`, `room` | both | the relay and the room; both pages must use the same room (default `vg-default`) |
| `delay` | receive | playout delay in ms; default 20, or 80 over a relay |
| `mode` | receive | `hold` (default) or `interpolate` across a lost sample |
| `cap` | receive | MIDI values a second per channel, default 500 |
| `source=midi`, `start` | send | start with the MIDI input chosen; start sending on load |
| `carrier=webrtc` | both | after the handshake in the relay room, frames go peer to peer over a WebRTC data channel ([transports](/transports/#webrtc)) |

Keep a sending tab in front: a background tab's timers slow to about once a second. Running the pages locally:
`web/README.md`.

### Out to Ableton Live over MIDI

**Tested in Live 11 from the command line** (2026-12-07): `receive --midi-cmd "midisend IAC"` played every note, and a
knob mapped Absolute (14-bit) read all 16,384 steps ([CLI](cli.md#receive)). **This page itself has not been run into
Live yet**; `node web/check.mjs` checks the MIDI bytes it makes, with no MIDI port.

1. On the Mac with Live, switch the IAC Driver on: Audio MIDI Setup, Window, Show MIDI Studio, IAC Driver, *Device is
   online*.
2. Open [Receive](../web/receive.html) in Chrome or Edge, allow MIDI, and choose *IAC Driver Bus 1* as its output.
3. Open [Send](../web/send.html) in the same room on any machine and press **Start**.
4. In Live: Settings, Link Tempo MIDI, turn **Remote** on for *IAC Driver (Bus 1)*. Map a knob with Cmd+M while
   **learn** is on for one channel on the receive page.

Channel 1 goes out as 14 bit CC 1 and 33, channel 2 on CC 2 and 34, on MIDI channel 1. In Live's mapping list set the
mode to *Absolute (14-bit)*: with `receive --midi-cmd` that mode was measured at 16,384 steps ([CLI](cli.md#receive)).
If the knob still moves in coarse steps, set that row to *CC 7-bit*. MIDI needs a secure page (https or 127.0.0.1).

## Exports

- **Frames:** `encode`, `decode`. Types `SAMPLES`, `EVENTS`, `MAP`, `MIDI`, `HELLO`, `PING`, `PONG`, `CLOCK`,
  `REPORT`. Formats `F32`, `I16`, `I24`. Event kinds `GATE`, `TRIGGER`, `NOTE_ON`, `NOTE_OFF`.
- **Maps:** `samplesMap`, `eventsMap`, `validateMap`, `toUnit`, `fromUnit`.
- **Sending:** `sampleBatcher` (`push(values, clock)`, a frame every k samples), `eventSender`, `SIGNALS`, `prng`.
- **Test signals:** `SIGNALS` are `ramp`, `sine`, `square`, `notes`, `gate` and `off`, each 0 to 1 at a time in
  seconds. `notes` holds one pentatonic note per `STEP` (0.25 s) as a fraction of two octaves, and `gate` is high for
  the first 80 % of each step, so the pair plays a phrase that retriggers on every note. `testChannels({ signals,
  channels, ranges })` scales each into its range (`ranges` as `[[0, 2], [0, 5]]` or `'0:2,0:5'`, default 0 to 1):
  `notes` into 0 to 2 V is 1 V per octave, `gate` into 0 to 5 V is a 5 V gate. `web/sender.mjs` takes the same
  `ranges` in its `p`.
- **Clashes:** on a relay's HELLO of role 4 for one of its ids (`isClash(frame, ids)`), a sender takes a new id
  (`pickStreamId`), calls `setStream` on its batcher and sends its map again. `clashGuard` is the relay's side.
- **Relays:** `relayRoom()` says where each frame goes in a relay room: a sender's frames to the receivers, a PONG or
  REPORT back to the sender of that stream id, a later sender on an id refused with a clash HELLO. `join(key, role)` with
  role `send`, `recv` or `both`, `leave(key)`, `route(from, bytes)` returns `[{ to, bytes }]`. It opens no sockets.
- **Clock:** `nowUs`, `clockEstimator`.
- **Receiving:** `createReceiver`, `samplePlayout`, `eventPlayout`, `streamStats` (the counts a REPORT carries).
- **Limits:** `channelLimit`, `parseLimits`, `limitsFor`.
- **Byte streams:** `encodeStream`, `streamReader` (length prefixed, for TCP or USB serial). `encodeCobs`,
  `cobsReader`, `crc16` (for a UART).
- **OSC:** `oscMessage`, `oscOut`, `oscName`.
- **MIDI:** `noteOn`, `noteOff`, `cc14`, `cc7`, `pitchBend`, `nrpn`, `midi14`, the `...Unit` forms that take 0..1,
  `midiParser`, `midiSplitter`, `checkMessage`.

Node only, not in the main entry: `voltergeist/midi` (MIDI out to a device file or a command) and
`voltergeist/mcp4728` (an MCP4728 DAC over I2C).
