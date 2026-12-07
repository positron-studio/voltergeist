# CLI

Five tools in `tools/`, run from a clone with Node 22 or newer; nothing to install. `node tools/cli.mjs <tool>` runs
any of them, and `package.json` names that command `voltergeist`, so a package installed from the clone answers to
`voltergeist <tool>`. Every tool prints its flags and defaults with `--help` and warns about a flag it does not know.
The output below is from runs on 127.0.0.1 on 2026-12-07 (macOS, Node 25.9); stop any tool with Ctrl+C.

## Smoke test: one machine, two terminals

A developer test that the tools, the library and the clock work on your machine. Run 2026-12-07 on macOS with Node 25.9:
0 lost, 0 late.

```sh
$ git clone https://github.com/positron-studio/voltergeist && cd voltergeist
$ node tools/receive.mjs --port 9100              # terminal 1
$ node tools/send.mjs --to 127.0.0.1:9100 --gate  # terminal 2
```

Within a second the receiver prints two lines a second, one per stream: the test signal (`samples`) and its gate
(`events`), each ending in counts that should read `0 lost` and `0 late` and a clock offset marked `(clock)`.
The sender prints the receiver's report back, `report lost 0`. Both outputs, field by field: [receive](#receive)
and [send](#send). `no report yet` on the sender means nothing comes back: check the port.

## voltergeist

```sh
$ node tools/cli.mjs --help
```

```text
usage: voltergeist <tool> [flags]    (voltergeist <tool> --help for its flags)

  send     UDP sender of test signals; pings the receiver for the clock and prints its REPORTs
  receive  UDP receiver: plays every stream out a fixed delay after its clock, prints, drives OSC, MIDI or a DAC
  measure  one loopback run of send and receive, then loss, delay and jitter
  bridge   WebSocket in, UDP out, for a browser page; also serves the pages
  relay    a UDP port and a relay room, both ways
```

## send

A UDP sender of test signals. It pings the receiver for the clock and prints the receiver's reports.

```sh
$ node tools/cli.mjs send --to 127.0.0.1:9100 --gate
```

```text
node tools/send.mjs [--to 127.0.0.1:9100] [--rate 1000] [--channels 4] [--batch 10] [--redundant [r]] [--loss pct]
  [--signals ramp,sine,square] [--gate] [--format f32|i16|i24] [--irregular] [--name test] [--stream id]
  [--seconds 0] [--seed 1] [--quiet] [--json]
A UDP sender of test signals. Pings the receiver for the clock, sends CLOCK, prints the receiver's REPORTs.
--loss drops that per cent of data frames before they leave (for testing); --gate adds an events stream (stream + 1).
--redundant without a number repeats a whole batch. Without --stream the id is random (PROTOCOL.md 2); events go twice.

defaults: --to 127.0.0.1:9100 --rate 1000 --channels 4 --batch 10 --redundant 0 --loss 0 --signals ramp,sine,square --format f32 --name test --stream 0 --seconds 0 --seed 1 --map-every 1 --ping-every 250
```

Into `receive` on the same machine, one line a second:

```text
send: 109 frames (0 dropped by --loss), 1000 samples, clock 0.007 ms rtt 0.900, report lost 0 (0.0 % now), recovered 0, late 0, jitter 0.54 ms
send: 218 frames (0 dropped by --loss), 2000 samples, clock 0.017 ms rtt 0.900, report lost 0 (0.0 % now), recovered 0, late 0, jitter 0.46 ms
```

`clock` is the offset to the receiver's clock and `rtt` the round trip, both from its answers to the pings; the rest
is the receiver's last report. Each event frame goes twice, 5 ms apart, and the receiver drops the copy.

## receive

A UDP receiver. It plays every stream out `--delay` ms after its clock, prints a line per stream once a second, answers
the sender's pings and reports back, and can drive OSC, MIDI or a DAC.

```sh
$ node tools/cli.mjs receive --port 9100
```

```text
node tools/receive.mjs [--port 9100] [--delay 20] [--mode hold|interpolate] [--event-late 10] [--osc host:port]
  [--osc-rate 200] [--osc-steady Hz] [--seconds 0] [--json file] [--quiet]
  [--mcp4728 [bus=1,addr=0x60,ref=vdd|2.048|4.096,channels=0-3,rate=200,min=,max=,stream=]] [--mcp4728-cmd path]
  [--midi /dev/snd/midiC1D0] [--midi-cmd "<command>"] [--midi-format raw|text] [--midi-map 0:cc1@1,1:pb@2,2:nrpn300@1]
  [--midi-rate 500] [--midi-note 60] [--midi-channel 1] [--midi-stream name|id] [--midi-sysex]
  [--limit ch:lo..hi[@slew],...]
A UDP receiver: answers PING (so no server is needed), plays every stream out --delay ms after its clock, prints, and
with --osc sends plain OSC 1.0 to /<stream name>/<channel name>, changes only unless --osc-steady sends every period.
An event up to --event-late ms past its play time still fires; later ones are dropped. A REPORT goes back twice a second.
--mcp4728 writes a samples stream's channels to an MCP4728 DAC through i2ctransfer; --midi or --midi-cmd sends 14 bit
MIDI (src/mcp4728.mjs, src/midi.mjs; README.md has the wiring and the flags). MIDI frames pass through to the MIDI sink
at their playout time, SysEx only with --midi-sysex. --limit clamps and slews channels before every output, and replaces
the sender's map limits for those channels.

defaults: --port 9100 --host 0.0.0.0 --delay 20 --mode hold --event-late 10 --osc-rate 200 --osc-steady 0 --seconds 0 --midi-format raw --midi-rate 500 --midi-note 60 --midi-channel 1
```

From the `send` run above:

```text
receive: udp 0.0.0.0:39301, delay 20 ms, hold
127.0.0.1:54354 stream 47465 test (samples): 166 frames, 1660 received, 0 lost, 0 recovered, 0 late, 0 fired late, jitter 0.46 ms, offset 0.007 ms (clock), ok 0.640 0.115 1.000 0.640
127.0.0.1:54354 stream 47466 test (events): 14 frames, 7 received, 0 lost, 0 recovered, 0 late, 0 fired late, jitter 3.78 ms, offset 0.007 ms (clock), kind 1 1.000
```

A line is the sender's address, the stream id (random each run) and name, the counts, the clock offset and how it was
learned (`clock` from the sender's CLOCK frames, `transit` guessed from the fastest frame), then the playout state
and each channel's current value. `late` counts samples that arrived after their play time and were not played: raise
`--delay`. `lost` counts samples that never came: add `--redundant` on the sender. An event up to 10 ms late still
fires and counts as `fired late`.

**OSC:** `--osc 127.0.0.1:9000` sends every channel as `/<stream name>/<channel name> ,f` when it changes, at up to
200 Hz; `--osc-steady 100` sends every channel every period. Gates arrive as `,f`, notes as `,if`. Unit tested; no run
into Max, Pure Data or TouchDesigner is recorded.

**MIDI:** `--midi /dev/snd/midiC1D0` writes raw MIDI to a Linux ALSA device; `--midi-cmd "<command>"` hands the bytes
to any program that reads MIDI on stdin. By default channel i goes to 14 bit CC i + 1 and i + 33 on MIDI channel 1;
`--midi-map 0:cc1@1,1:pb@2` chooses per channel. SysEx in MIDI frames is dropped unless `--midi-sysex`. macOS has no
MIDI device file, so on a Mac the browser receive page with Web MIDI is the simpler path ([JS](js.md#out-to-ableton-live-over-midi)).

**Limits:** `--limit 0:0..5@20=0,cutoff:-1..1` clamps a channel, by index or name, to `lo..hi`, slews it at most
`@` units a second and starts it at `=`, before every output. It replaces the sender's map limits for that channel.
A clamp in software is not an electrical protection.

**DAC:** `--mcp4728` writes a samples stream's channels to an MCP4728 DAC on a Raspberry Pi through `i2ctransfer`.
The code is unit tested; no DAC has been wired. Wiring: `hardware/README.md`.

## measure

One loopback run of `send` and `receive` on this machine, then a summary.

```sh
$ node tools/cli.mjs measure --seconds 5
```

```text
node tools/measure.mjs [--seconds 20] [--rate 1000] [--channels 4] [--batch 10] [--redundant [r]] [--loss 0]
  [--delay 20] [--format f32] [--gate]
One loopback run: starts receive.mjs and send.mjs as child processes on this machine, then prints loss, delay p50 and
p99, jitter and what redundancy recovered. Both children are stopped on every way out.

defaults: --seconds 20 --rate 1000 --channels 4 --batch 10 --redundant 0 --loss 0 --delay 20 --format f32 --port 0 --seed 1
```

```text
setup                                       1000 Hz, 4 ch f32, batch 10, redundant 0, loss 0 %, delay 20 ms, 5 s
frames sent / dropped by --loss             501 / 0
samples sent / received                     5003 / 5003
samples lost                                0 (0.000 %)
recovered by redundancy                     0
late at 20 ms                               4 (0.080 % of received)
delay per sample, clock to arrival, ms      p50 6.718  p95 11.357  p99 13.175  max 21.424
wire per frame, last sample to arrival, ms  p50 2.101  p99 6.686  max 12.424
jitter (RFC 3550), ms                       0.772
clock offset estimate, ms                   0.096 (clock), rtt 0.920
bytes per second on the wire (payload)      18965
```

## bridge

WebSocket in, UDP out: one browser page into one UDP receiver, with no relay. It also serves the pages.

```sh
$ node tools/cli.mjs bridge --to 127.0.0.1:9100
```

```text
node tools/bridge.mjs [--port 8090] [--to 127.0.0.1:9100] [--host 127.0.0.1]
WebSocket in, UDP out: every binary message from a browser goes to the receiver as one datagram, from a UDP socket of
that browser's own, and what the receiver answers (PONG, REPORT) goes back down the same WebSocket. Also serves
web/ and src/ over HTTP, so http://127.0.0.1:8090/ opens the browser sender with no build step.

defaults: --port 8090 --host 127.0.0.1 --to 127.0.0.1:9100
```

```text
bridge: http://127.0.0.1:39390/ (ws /ws) to udp 127.0.0.1:39301
```

## relay

A UDP port and a relay room, both ways, so a UDP tool, VCV Rack or another machine can reach a browser page or each
other across the internet. The relay never rewrites a frame.

```sh
$ node tools/cli.mjs relay --room vg-studio --port 9100
```

```text
UDP and a relay room, both ways. Datagrams arriving on the UDP port go into the room as binary messages, and binary
messages from the room go out as datagrams to every UDP peer: the --to address and any address that sent to us in
the last 30 s. So VCV TX, tools/send.mjs or a Pico can reach a browser page in the room, and its PONG and REPORT
come back. The relay echoes a sender's own frames in ordinary rooms; those are recognised and not sent back out.

node tools/relay.mjs --room vg-studio [--port 9100] [--to 192.168.1.241:9100] [--relay wss://ws.positron.studio]

defaults: --port 9100 --relay wss://ws.positron.studio
```

`send` into one relay on port 39311, through positron's relay, out of a second relay into `receive --delay 150` on
port 39313, for 6 s:

```sh
$ node tools/cli.mjs relay --room vg-1695119143 --port 39311
$ node tools/cli.mjs relay --room vg-1695119143 --port 39312 --to 127.0.0.1:39313
$ node tools/cli.mjs receive --port 39313 --delay 150
$ node tools/cli.mjs send --to 127.0.0.1:39311 --seconds 6
```

```text
relay: udp :39311
relay: joined wss://ws.positron.studio/room/vg-1695119143/ws
relay: udp in 377, to room 377, from room 401, echo dropped 374, udp out 27, peers 1
send: 400 frames (0 dropped by --loss), 4000 samples, clock -0.510 ms rtt 58.886, report lost 0 (0.0 % now), recovered 0, late 3, jitter 2.97 ms
127.0.0.1:39312 stream 14170 test (samples): 440 frames, 4400 received, 0 lost, 0 recovered, 9 late, 0 fired late, jitter 2.96 ms, offset 0.628 ms (clock), ok 0.281 0.990 0.000 0.281
```

The round trip through the relay is about 60 ms, so the receiver needs a delay well above the 20 ms default. There is
no authentication: anybody who knows a room's name can join it.

## A Raspberry Pi as the receiver

`receive` on a Pi, `send` on a laptop. Measured 2026-12-06, an M2 Pro on Wi-Fi to a Raspberry Pi 4 on Ethernet, 30 s
runs: 30,006 samples, **0 lost**; late 0.56 % at a 20 ms delay and 0.02 % at 40 ms.

```sh
$ node tools/receive.mjs --port 9100 --delay 40                          # on the Pi
$ node tools/send.mjs --to <pi address>:9100 --rate 1000 --channels 8   # on the laptop
```

After a second the sender's report from the Pi reads `report lost 0`. `no report yet` means nothing comes back: check
the address and that UDP 9100 is open on the Pi. If *late* climbs, raise `--delay`; if *lost* climbs, add
`--redundant` on the laptop. From the Pi on: `--osc 127.0.0.1:9000` for an OSC host, `--midi` for a MIDI device
([receive](#receive)).
