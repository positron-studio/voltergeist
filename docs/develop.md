# Develop

Everything here runs from a clone of the repository with Node 22 or newer. There is no npm package and no build step.
Start with the two terminal quickstart in `README.md` if you have not run it.

## The JavaScript library

`src/index.mjs` exports the part that runs in both Node and the browser. Import it by path from a clone:

```js
import { encode, decode, MAP, SAMPLES, samplesMap, sampleBatcher, createReceiver, nowUs } from './src/index.mjs';
```

What a sender uses:

| export | what |
| --- | --- |
| `samplesMap({ name, rate, format, channels })`, `eventsMap({ name, channels })` | the JSON map that says what each channel means (name, unit, `min`, `max`) |
| `encode(frame)` | a frame object to bytes. `{ type: MAP, stream, seq, clock, map, json }` sends a map |
| `sampleBatcher({ stream, mapId, map, k, redundant, send })` | `push(values, clock)` one sample at a time; a SAMPLES frame goes to `send(bytes)` every `k` samples |
| `eventSender({ stream, mapId, send })` | `send([{ clock, channel, kind, value }])` for gates (`GATE`), triggers and notes |
| `nowUs()` | the clock every frame carries, in microseconds |
| `clockEstimator()` | from PING and PONG frames, the offset between two clocks |

What a receiver uses:

| export | what |
| --- | --- |
| `decode(bytes)` | `{ ok: true, frame }` or `{ ok: false, error }` |
| `createReceiver({ delay, mode, ... })` | feeds decoded frames into per stream playout, counts loss, late and repeats. Owner settings (SPEC.md 6.1 to 6.5), defaults in brackets: `limits` (your own clamp, slew and start per channel), `closeOnLoss` (true: close open gates and notes when loss is detected), `stale` (3 s of silence: fallbacks, close, start afresh), `fallback` ('hold', 'rest' or a value) and `fallbacks` (`[{ ch, to, after }]` per channel), `forget` (60 s: drop the stream), `restartBack` (1 s), `offsetSlew` (1 ms per second, 0 at once), `offsetStep` (100 ms), `eventLate` (10 ms), `cap`, `eventCap`, `sysex` (false). Times in microseconds |
| `samplePlayout`, `eventPlayout` | the playout buffers on their own |
| `streamStats` | the counts a REPORT frame carries |
| `oscMessage`, `oscOut` | plain OSC 1.0 out |
| `encodeStream(bytes)`, `streamReader({ onFrame })` | length prefixed frames over TCP or USB serial (SPEC.md 1.1) |
| `encodeCobs(bytes)`, `cobsReader({ onFrame })`, `crc16` | COBS and CRC-16 frames for a raw UART, resynchronised at the next zero after damage (SPEC.md 1.1) |
| `parseLimits`, `channelLimit` | a receiver's own clamp, slew and start value per channel |
| `cc14`, `pitchBend`, `noteOn`, `midiParser` and the rest of `midi-encode.mjs` | MIDI bytes in and out |

Node only, not exported from `index.mjs` because a browser cannot load them: `src/mcp4728.mjs` (an MCP4728 DAC over I2C)
and `src/midi.mjs` (MIDI out to a device file or a command).

### A sender in 25 lines

`docs/minimal-send.mjs` sends one channel, `cutoff`, 0 to 5 V, at 100 samples a second to a receiver over UDP:

```sh
node tools/receive.mjs --port 9100        # terminal 1
node docs/minimal-send.mjs 127.0.0.1:9100   # terminal 2
```

The receiver prints, once a second (run on 2026-12-06):

```text
127.0.0.1:58197 stream 7 knob (samples): 165 frames, 165 received, 0 lost, 0 recovered, 0 late, 0 fired late, jitter 2.38 ms, offset 0.245 ms (transit), ok 4.995
```

`(transit)` means the receiver guessed the clock offset from the fastest frame, because this sender does not send
PING and CLOCK frames. `tools/send.mjs` does, and shows how; its streams read `(clock)` instead.

## The command line tools

Each tool prints its usage in the comment at the top of the file. There is no `--help` flag yet: an unknown flag is
ignored and the tool starts.

| tool | what | main flags (defaults) |
| --- | --- | --- |
| `tools/send.mjs` | UDP sender of test signals; pings the receiver for the clock and prints its REPORTs | `--to 127.0.0.1:9100 --rate 1000 --channels 4 --batch 10 --signals ramp,sine,square --gate --format f32\|i16\|i24 --redundant [r] --loss pct --stream id --seconds 0 --quiet` |
| `tools/receive.mjs` | UDP receiver: plays every stream out `--delay` ms after its clock, prints, and drives outputs | `--port 9100 --delay 20 --mode hold\|interpolate --event-late 10 --osc host:port --osc-rate 200 --osc-steady Hz --seconds 0 --json file --quiet`, and the outputs below |
| `tools/measure.mjs` | one loopback run of both, then a summary of loss, delay and jitter | `--seconds 20 --rate 1000 --channels 4 --batch 10 --redundant [r] --loss 0 --delay 20 --gate` |
| `tools/bridge.mjs` | WebSocket in, UDP out, for a browser; also serves the send page | `--port 8090 --to 127.0.0.1:9100 --host 127.0.0.1` |
| `tools/relay.mjs` | UDP and a relay room, both ways: datagrams on the port go into the room, frames from the room go to `--to` and to any recent UDP sender; the relay's echo is dropped | `--room name --port 9100 --to host:port --relay wss://ws.positron.studio` |
| `web/serve.mjs` | serves `web/` and `src/`, and relays WebSocket rooms between browsers like positron's relay | `--port 8091 --host 127.0.0.1` |

### Timing and loss

The sender picks a random stream id each run (`--stream` fixes one) and sends every event frame twice, 5 ms apart; the
receiver drops the copy. An event that reaches the receiver up to 10 ms after its play time still fires and is counted
`fired late`; later than that it is dropped and counted `late` (`--event-late` sets the threshold in ms). If `late`
climbs, raise `--delay` on the receiver; if `lost` climbs, add `--redundant` on the sender, which repeats the previous
batch in each frame for twice the bytes and one more frame period of delay. Measured runs: `notebook/measurements.md`.

### OSC out

To drive Max, Pure Data, TouchDesigner or VCV Rack (trowaSoft cvOSCcv), add `--osc 127.0.0.1:9000` to the receiver.
Every channel arrives as `/<stream name>/<channel name> ,f` when it changes, at up to 200 Hz (`--osc-rate`); a host
that wants a steady stream gets every channel every period with `--osc-steady 100` (Hz). Gates and triggers arrive as
`,f`, notes as `,if` (note, velocity). A stream sent with map id 0 (no map) arrives as
`/<stream id>/<channel index>`, integer formats scaled to -1..1. Unit tested; no run into a host is recorded.

### Out to hardware: an MCP4728 DAC, or MIDI

`receive` can drive a DAC or a MIDI port directly, beside or instead of OSC. Both follow one samples stream (the first
seen, or the one named), map each channel's value through the map's `min` and `max` (or -1..1 without them), clamp,
and write at most a set rate and only when a value changed.

| flag | what |
| --- | --- |
| `--mcp4728 [bus=1,addr=0x60,ref=vdd,channels=0-3,rate=200]` | the stream's channels 0 to 3 to DAC A to D. `ref` is `vdd`, `2.048` or `4.096` (gain 2, needs 5 V); `channels=2,3` routes channel 2 to A and 3 to B; `min=`, `max=` override the map; `stream=` names the stream. Wiring: `hardware/README.md` |
| `--mcp4728-cmd path` | the i2ctransfer to run (default: on PATH, else `/usr/sbin/i2ctransfer`) |
| `--midi /dev/snd/midiC1D0` | Linux: write raw MIDI to an ALSA rawmidi device, no dependency (`ls /dev/snd/midi*`, `cat /proc/asound/cards`). A device named Circuit is refused |
| `--midi-cmd "<command>"` | any OS: a command that reads MIDI on stdin, held open for the run |
| `--midi-format raw\|text` | raw bytes (default), or `text`: `on`, `off`, `cc` lines (no pitch bend) |
| `--midi-map 0:cc1@1,1:pb@2,2:nrpn300@1` | per channel: a 14 bit CC pair (CC n and n + 32, n 0 to 31), pitch bend (all 14 bits in one message, a MIDI channel of its own) or NRPN n; `@` the MIDI channel 1 to 16; `[0..10]` its own range. Default: channel i to CC i + 1 and i + 33 on MIDI channel 1 |
| `--midi-rate 500` | per output, messages a second at most (Hz) |
| `--midi-note 60`, `--midi-channel 1` | gates and triggers of an events stream play this note (plus the event's channel) on this MIDI channel; note events keep their note |
| `--midi-sysex` | let SysEx in MIDI frames through. Off by default: SysEx can overwrite an instrument's memory, so without this flag it is dropped and counted. Other MIDI frame messages always pass through at their playout time (SPEC.md 4.4) |
| `--limit 0:0..5@20=0,cutoff:-1..1` | your own limits per channel, by index or name: clamp to `lo..hi`, `@` the most change per second, in the channel's unit, and `=` the start value the first output slews from. They replace the sender's map `clamp` and `slew` for those channels, and apply before every output, OSC too (SPEC.md 6.1). A clamp in software is not an electrical protection |

macOS has no device file for MIDI, so Node cannot reach CoreMIDI without a native module: `--midi-cmd` hands the bytes to
a program that can, and none ships with macOS. For MIDI on a Mac, the browser receive page with Web MIDI is the
simpler path (`docs/examples/live.md`).

### Across the internet

Two machines behind home routers cannot reach each other directly; a relay with a public address forwards frames
unchanged. The browser pages use positron's relay, a WebSocket room on Cloudflare (`wss://ws.positron.studio/room/<room>/ws`):
every binary message goes to every socket in the room. The UDP tools do not speak WebSocket; `tools/relay.mjs` joins a UDP port to a relay room both ways (measured
2026-12-06: `send.mjs` into one relay tool, through the room, out of a second into `receive.mjs`: 11,896 samples, 0 lost,
24 late at 120 ms, round trip 59 ms), and `tools/bridge.mjs` joins one browser to one UDP port without a relay. An adapter for any other transport is a few lines: send `encode(frame)` bytes, hand received bytes to `decode`, and
over a byte stream wrap them with `encodeStream` and `streamReader`. The relay never rewrites a frame, so the receiver's
clock offset needs both legs (sender to relay, relay to receiver; SPEC.md 5.4). There is no authentication (extension
type 1 is reserved for it): anybody who knows a room's name can join it.

## Tests

```sh
npm test                          # the JS library and the tools (node --test "test/*.test.mjs")
node web/check.mjs                # the browser pages in headless Chrome: locally, through the bridge, through the relay
node firmware/pico/check-page.mjs # the Pico cable page in headless Chrome with a fake serial port
```

`npm test` runs in about 12 s with no network. `web/check.mjs` needs Chrome (set `CHROME` if it is not in
`/Applications`) and, for `--only relay`, the internet; it mutes Chrome and deletes its temporary profile. The C core,
the VCV module and the Pico firmware are built and tested in containers: `c/README.md`, `plugins/vcv/README.md`,
`firmware/pico/README.md`. The C core also builds as WebAssembly, which `test/wasm.test.mjs` runs once built
(`c/README.md`).

## Other implementations

- **C99:** `c/voltergeist.h`, one header, no allocation, for plugins and microcontrollers (`c/README.md`).
- **Your own:** the wire format is `SPEC.md`; `vectors/` holds the frames every implementation must decode, skip or
  reject. Passing them all is the conformance test (SPEC.md section 8).

## This website

`node build.mjs` writes `site/` from the Markdown files, `site-src/` and `web/`; `node site-src/check.mjs` checks every
link, anchor and download. Deployed as static files on Cloudflare (`wrangler.jsonc`).
