# CLI

Five tools, for Node 22 or newer. Nothing to install: `npx voltergeist <tool>` fetches the package from npm and runs
it.

- In a project with `npm install voltergeist`, the same command runs the installed version.
- In a clone, `node tools/cli.mjs <tool>` (or `node tools/<tool>.mjs`) is the same tool.
- Every tool prints its flags and defaults with `--help`, the one reference for flags.
- Every tool warns about a flag it does not know.

The output below is from runs on 127.0.0.1 on 2026-12-07 (macOS, Node 25.9), from a clone; `npx voltergeist`
0.1.0 printed the same lines on 2026-12-08. Stop any tool with Ctrl+C.

## Smoke test: one machine, two terminals

A test that the tools, the library and the clock work on your machine. Run 2026-12-08 on macOS with Node 25.9 through
`npx`: 0 lost.

```sh
$ npx voltergeist receive --port 9100              # terminal 1
$ npx voltergeist send --to 127.0.0.1:9100 --gate  # terminal 2
```

Within a second the receiver prints two lines a second, one per stream: the test signal (`samples`) and its gate
(`events`). Each ends in counts that should read `0 lost` and `0 late`, and a clock offset marked `(clock)`.

The sender prints the receiver's report back, `report lost 0`. `no report yet` on the sender means nothing comes back:
check the port. Both outputs, field by field: [receive](#receive) and [send](#send).

## voltergeist

```sh
$ npx voltergeist --help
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
$ npx voltergeist send --to 127.0.0.1:9100 --gate
```

Into `receive` on the same machine, one line a second:

```text
send: 109 frames (0 dropped by --loss), 1000 samples, clock 0.007 ms rtt 0.900, report lost 0 (0.0 % now), recovered 0, late 0, jitter 0.54 ms
send: 218 frames (0 dropped by --loss), 2000 samples, clock 0.017 ms rtt 0.900, report lost 0 (0.0 % now), recovered 0, late 0, jitter 0.46 ms
```

`clock` is the offset to the receiver's clock and `rtt` the round trip, both from its answers to the pings. The rest
is the receiver's last report. Each event frame goes twice, 5 ms apart, and the receiver drops the copy.

## receive

A UDP receiver. It plays every stream out `--delay` ms after its clock, prints a line per stream once a second, answers
the sender's pings and reports back, and can drive OSC, MIDI or a DAC.

```sh
$ npx voltergeist receive --port 9100
```

From the `send` run above:

```text
receive: udp 0.0.0.0:39301, delay 20 ms, hold
127.0.0.1:54354 stream 47465 test (samples): 166 frames, 1660 received, 0 lost, 0 recovered, 0 late, 0 fired late, jitter 0.46 ms, offset 0.007 ms (clock), ok 0.640 0.115 1.000 0.640
127.0.0.1:54354 stream 47466 test (events): 14 frames, 7 received, 0 lost, 0 recovered, 0 late, 0 fired late, jitter 3.78 ms, offset 0.007 ms (clock), kind 1 1.000
```

A line holds, in order:

- the sender's address
- the stream id (random each run) and name
- the counts
- the clock offset and how it was learned: `clock` from the sender's CLOCK frames, `transit` guessed from the fastest frame
- the playout state and each channel's current value

What the counts mean:

- `late` counts samples that arrived after their play time and were not played. Raise `--delay`.
- `lost` counts samples that never came. Add `--redundant` on the sender.
- `fired late` counts events up to 10 ms late. Such an event still fires.

**OSC:**

- `--osc 127.0.0.1:9000` sends every channel as `/<stream name>/<channel name> ,f` when it changes, at up to 200 Hz.
- `--osc-steady 100` sends every channel every period.
- Gates arrive as `,f`, notes as `,if`.

Run 2026-12-07 from `send --gate` in a Linux container, into liblo's `oscdump` 0.31 and into headless Pure Data 0.53.1
(`netreceive -u -b` into `oscparse`). `oscdump` printed:

- `/test/ramp1 f 0.000904` and `/test/gate f 1.000000`
- about 170 messages a second per changing channel with changes only
- 100.0 a second with `--osc-steady 100`
- a gate edge every 250 ms

`node test/e2e/osc.mjs` repeats it in Docker, after `docker build -t vg-e2e test/e2e`.

Run 2026-12-07 into Max 9.2.1 on macOS, with `test/e2e/osc-receive.maxpat` (`udpreceive 9000`, every message sent
back out on 9001 and read there with the same checks):

- changes only: 173 messages a second per changing channel, values within 0..1, 0 of 1,314 off the ramp
- `--osc-steady 100`: 98 a second
- a gate edge every 250 ms, at most 8.3 ms off

Run the same day into TouchDesigner 2025.33500 (Non-Commercial) on macOS: an OSC In DAT on port 9000 whose callback
sends each message on to 9001, as TouchDesigner parsed it.

- the same addresses, ranges, rates and gate edges as Max: 172.5 a second with changes only, 97.7 with
  `--osc-steady 100`, 0 values out of order
- TouchDesigner hands the messages over once a frame, in batches 16.7 ms apart at 60 fps
- `test/e2e/osc.mjs` pairs values by arrival time, so on batched arrival its mapping check fails (298 of 1,482). Paired
  by message order, 0 of 1,470 are off.

**MIDI:**

- `--midi /dev/snd/midiC1D0` writes raw MIDI to a Linux ALSA device.
- `--midi-cmd "<command>"` hands the bytes to any program that reads MIDI on stdin.
- By default channel i goes to 14 bit CC i + 1 and i + 33 on MIDI channel 1. `--midi-map 0:cc1@1,1:pb@2` chooses per channel.
- SysEx in MIDI frames is dropped unless `--midi-sysex`.

Run 2026-12-07 on a Pi 4 into a virtual ALSA port (`snd-virmidi`, `/dev/snd/midiC0D3`, read back with `aseqdump -p 19:0`),
`send --gate` for 8 s, checked by `node test/e2e/midi.mjs`:

- every CC 1 to 4 followed by its fine CC 33 to 36, on MIDI channel 1
- about 395 pairs a second per moving channel, under the 500 cap
- the square only 0 and 16383, the sine from 0 to 16383
- the gate as note 60 on and off, 2 a second
- a swapped `--midi-map` is caught

In 3 of 9 runs a ramp seemed to step back once, by 500 to 1,500 of 16,383. It was the check, not the output: at a wrap
the receiver passes through one value in between, and when that value lands under 10 % the check read the next value as
a step back. The check is fixed. Not run into a hardware device.

Run 2026-12-07 into Ableton Live 11.3 Standard on an M1 Mac, Drift on one MIDI track listening to the IAC bus:
`receive --midi-cmd "midisend IAC" --midi-format text` (positron's `rig/m1/midisend.c`), `send --gate` for 7.9 s, the
sound read through a Core Audio tap of Live with silence before as the control:

- with `--midi-rate 100`: 16 notes in, 16 played, 2 runs of 2
- with no CC stream (`--midi-stream` the gate only): 16 in, 16 played, 3 runs of 3
- with a 500 a second cap (about 350 pairs a second on each of 3 moving channels, 2,100 CC messages a second): 16 in
  each time, but a note was left sounding in 5 of 6 runs, so a note off was lost between IAC and Live. That is why
  the default is now 100
- with the track's monitoring off, 16 in and 0 played, so the sound check can fail
- with the track's Pan mapped to CC 1 as well, 16 in, 16 played, 2 runs of 2, while the CC stream moved the knob

14 bit CC into Live, the same day: Remote on for the IAC input, the track's Pan mapped to CC 1 on MIDI channel 1, read
back over AbletonOSC:

- mapping mode **Absolute (14-bit)** takes CC 1 and CC 33 as one value: 0, 1, 2, 3, 8191, 8192, 8193, 8194, 16382 and
  16383 sent one at a time read back as exactly those values, so 16,384 steps over the whole range
- a slow ramp (0 to 16,383 in 10 s) moves the knob from one end to the other, with 223 of 233 reads on the 14 bit grid
  and 11 on the 7 bit one
- mapped as plain Absolute, the same ramp moves in 7 bit steps (1/127 of the range), every read on the 7 bit grid
- mapped to CC 20, which nothing sends, the knob does not move, so the check can fail
- through `send` and `receive` (default map, `--midi-rate 100`) the knob follows the 1 Hz ramp in 14 bit values
- in the set file (`.als`) the mode is `<ControllerMapMode Value="5" />`; plain Absolute is 0
- AbletonOSC answers about 10 times a second, so the reads are 100 ms apart

So `--midi-rate` defaults to 100 pairs a second per output, which Live over IAC takes without losing notes. macOS has no MIDI device file, so on a Mac use `--midi-cmd` with
a program that writes to CoreMIDI, or the browser receive page with Web MIDI
([JS](js.md#out-to-ableton-live-over-midi)).

**Limits:** `--limit 0:0..5@20=0,cutoff:-1..1` acts on a channel, by index or name, before every output:

- it clamps it to `lo..hi`
- it slews it at most `@` units a second
- it starts it at `=`

 It replaces the sender's map limits for that channel.
A clamp in software is not an electrical protection.

**DAC:** `--mcp4728` writes a samples stream's channels to an MCP4728 DAC on a Raspberry Pi through `i2ctransfer`.
The code is unit tested; no DAC has been wired. Wiring: `hardware/README.md`.

## measure

One loopback run of `send` and `receive` on this machine, then a summary.

```sh
$ npx voltergeist measure --seconds 5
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
$ npx voltergeist bridge --to 127.0.0.1:9100
```

```text
bridge: http://127.0.0.1:39390/ (ws /ws) to udp 127.0.0.1:39301
```

## relay

A UDP port and a relay room, both ways, so a UDP tool, VCV Rack or another machine can reach a browser page or each
other across the internet. The relay never rewrites a frame. When two sources send on one stream id, the later one is
not forwarded and gets a HELLO of role 4; `send` then picks a new random id and sends its map again.

```sh
$ npx voltergeist relay --room vg-studio --port 9100
```

`send` into one relay on port 39311, through positron's relay, out of a second relay into `receive --delay 150` on
port 39313, for 6 s:

```sh
$ npx voltergeist relay --room vg-1695119143 --port 39311
$ npx voltergeist relay --room vg-1695119143 --port 39312 --to 127.0.0.1:39313
$ npx voltergeist receive --port 39313 --delay 150
$ npx voltergeist send --to 127.0.0.1:39311 --seconds 6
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
runs: 30,006 samples, **0 lost**. Late was 0.56 % at a 20 ms delay and 0.02 % at 40 ms.

```sh
$ npx voltergeist receive --port 9100 --delay 40                          # on the Pi
$ npx voltergeist send --to <pi address>:9100 --rate 1000 --channels 8   # on the laptop
```

After a second the sender's report from the Pi reads `report lost 0`. `no report yet` means nothing comes back: check
the address and that UDP 9100 is open on the Pi.

- If *late* climbs, raise `--delay`.
- If *lost* climbs, add `--redundant` on the laptop.

From the Pi on: `--osc 127.0.0.1:9000` for an OSC host, `--midi` for a MIDI device ([receive](#receive)).

## Several receivers on a LAN

One sender to a multicast group reaches every receiver that joined it, with no relay. Each receiver answers the
sender's pings and gets its own clock offset.

```sh
$ npx voltergeist receive --port 9100 --group 239.255.86.71       # on each receiver
$ npx voltergeist send --to 239.255.86.71:9100 --gate             # on the sender
```

The sender prints one line per receiver under its own:

```text
send: 435 frames (0 dropped by --loss), 4003 samples, clock 0.020 ms rtt 0.119, report lost 0 (0.0 % now), recovered 0, late 7, jitter 0.84 ms
  receiver 192.168.148.2:9100: clock 0.020 ms rtt 0.119, report lost 0 (0.0 % now), recovered 0, late 7, jitter 0.84 ms
  receiver 192.168.148.3:9100: clock -0.000 ms rtt 0.095, report lost 0 (0.0 % now), recovered 0, late 7, jitter 0.78 ms
```

Tested 2026-12-08: two receivers and a sender in three Linux containers on one Docker network, 4,002 samples each, 0
lost, 0 late, each on its own clock offset. Not yet run between physical machines.

- Any address from 239.0.0.0 to 239.255.255.255 is for local use. Every receiver joins the same one.
- `--ttl` on the sender sets how many routers the packets cross. The default, 1, keeps them on the local network.
- Wi-Fi often carries multicast slowly or not at all. Wired is safer.
- Two receivers on one machine share the port, so only one of them gets a CLOCK. The other plays on its transit
  estimate, which on one machine is within a millisecond.
