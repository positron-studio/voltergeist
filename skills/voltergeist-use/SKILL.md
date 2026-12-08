---
name: voltergeist-use
description: 'Load before connecting gear with voltergeist (laptop, Raspberry Pi, VCV Rack, a browser, a MIDI host such as Ableton Live): picking the tool or page for a job, running send, receive, measure, bridge or relay, choosing a relay room, reading the output lines, or debugging "nothing arrives".'
---

# Connecting gear with voltergeist

Node 22 or newer. Run a tool as `npx voltergeist <tool>`: it needs no install (npx fetches the npm package), and in a
project with `npm install voltergeist` it runs that version. In a clone, `node tools/cli.mjs <tool>` is the same tool.
Other paths below are in the repository, or under `node_modules/voltergeist/` where the package carries them. **`--help` on any tool is the one reference for flags and defaults**; an unknown flag prints
`unknown flag --x, ignored`. Default UDP port everywhere is **9100**. Stop every tool you start (Ctrl+C, or
`--seconds N`).

Commands below marked RUN were run on 127.0.0.1 on 2026-12-07 (macOS, Node 25.9). The rest are read from the code.

## Which tool for which job

| job | use |
| --- | --- |
| does it work on this machine at all | `npx voltergeist receive --port 9100` and `npx voltergeist send --to 127.0.0.1:9100 --gate` in two terminals (RUN) |
| loss, delay and jitter numbers, one machine | `npx voltergeist measure --seconds 20` (loopback only, RUN) |
| a test signal to another machine | `npx voltergeist send --to <host>:9100 [--rate 1000 --channels 8 --gate]` |
| one sender to several receivers on a LAN | `npx voltergeist send --to 239.255.86.71:9100`, and `npx voltergeist receive --port 9100 --group 239.255.86.71` on each (RUN in containers) |
| play frames out on a machine (Pi, laptop) | `npx voltergeist receive --port 9100 --delay 40` |
| out to OSC | `receive --osc 127.0.0.1:9000` (`/<stream>/<channel> ,f`, changes only unless `--osc-steady Hz`) |
| out to MIDI on Linux | `receive --midi /dev/snd/midiC1D0`, or `--midi-cmd "<command>"` reading MIDI on stdin (any OS) |
| out to MIDI on a Mac (Live) | `receive --midi-cmd "midisend IAC" --midi-format text` (the default `--midi-rate 100` is what Live takes), a knob mapped as Absolute (14-bit), or the browser Receive page with Web MIDI and the IAC bus (`docs/js.md`, "Out to Ableton Live over MIDI") |
| out to an MCP4728 DAC on a Pi | `receive --mcp4728 bus=1,addr=0x60,ref=vdd,channels=0-3` (never wired: experimental) |
| a browser page into one local UDP receiver, no internet | `npx voltergeist bridge --to 127.0.0.1:9100`, open `http://127.0.0.1:8090/` (RUN: answers 302 to the page) |
| UDP (VCV, send, a Pi) to or from a browser or across the internet | `npx voltergeist relay --room <room> --port 9100 [--to host:port]` (RUN against a local room server) |
| browser to browser, nothing installed | `https://voltergeist.positron.studio/try` (both halves), or `?half=send` and `?half=receive` on two devices, same `relay` and `room` |
| clamp or slew a channel before any output | `receive --limit 0:0..5@20=0,cutoff:-1..1` (`ch:lo..hi@slew=start`); software, not electrical protection |

## Recipes

**VCV Rack to a Pi.** On the Pi: `npx voltergeist receive --port 9100 --delay 40`. In Rack: add voltergeist TX,
right-click, destination `<pi address>:9100`, press ON. TX's display shows `clk ... rtt ...` and `lost 0  late 0`
once the Pi's PONGs and REPORTs come back.

**A Pi (or laptop) into VCV Rack.** In Rack: add voltergeist RX (listens on UDP 9100; right-click to change).
Elsewhere: `npx voltergeist send --to <rack machine>:9100 --gate`. Within a second RX's CLOCK lights, LINK goes green,
CV 1 to 4 move and GATES toggles every 250 ms.

**TX into RX in one Rack.** TX at its default `127.0.0.1:9100`, LFO into TX CV 1; RX's CV 1 follows 40 ms later.

**Rack and a browser through a relay** (on the Rack machine, pick a room nobody else knows):

```sh
npx voltergeist relay --room <room> --port 9100                       # TX (at 127.0.0.1:9100) into the room
npx voltergeist relay --room <room> --port 9101 --to 127.0.0.1:9100   # the room into RX on 9100
```

Pages for that room: `https://voltergeist.positron.studio/try?half=receive&relay=wss://ws.positron.studio&room=<room>` and the
same with `half=send`. Two relays in one room, one per direction, is what was run (RUN, local room server: 6,003 samples,
0 lost, 0 late at `--delay 60`).

**Offline relay.** `node web/serve.mjs --port 8091` is a room server on this machine (`/room/<room>/ws`); point the
tools at it with `--relay ws://127.0.0.1:8091` and the pages with `?relay=ws://127.0.0.1:8091&room=<room>`.

## Relay rooms

- Public relay: `wss://ws.positron.studio`, URL `<relay>/room/<room>/ws`. No authentication: anyone who knows the room
  name joins it. **Never drive physical outputs from a public room.** Use a random name (`vg-` plus random letters).
- The website's `/send` and `/receive` links put each visitor in a random room; copy the full address to another device
  to join the same room.
- **One receiver per room.** A second Receive page (or a second relay with `--to` a receiver) answers the same PINGs and
  corrupts the sender's clock. Several receivers on one stream is not supported.
- Round trip through the public relay is about 60 ms (measured 2026-12-06), so the receiver needs a delay well over
  the 20 ms default: the Receive page defaults to 80 ms when `relay` is set; use `--delay 150` with `receive`.

## Page URL parameters (read from `web/*.html`, `web/common.mjs`)

| parameter | page | meaning |
| --- | --- | --- |
| `relay`, `room` | both | relay base URL and room; a `relay` ending in `/ws` is used as given |
| `delay` | receive | playout delay in ms; default 20, or 80 when `relay` is set |
| `mode` | receive | `hold` (default) or `interpolate` |
| `cap` | receive | MIDI values a second per channel, default 500 |
| `source=midi` | send | start with the MIDI input selected |
| `start` | send | start sending on load |

A sending tab must stay in front: background tab timers slow to about once a second and every frame arrives late.

## Reading the output

`receive`, one line per stream per second (RUN):

```text
127.0.0.1:56388 stream 16096 test (samples): 199 frames, 1990 received, 0 lost, 0 recovered, 0 late, 0 fired late, jitter 0.90 ms, offset 0.054 ms (clock), ok 0.970 0.405 0.000 0.970
```

Sender address, stream id (random each run) and name, `(samples)` or `(events)`, counts, clock offset and its source,
playout state (`ok`, `hold`, `gap`, `empty`) and each channel's current value.

- `late` climbing: samples arrived after their play time and were dropped. Raise `--delay` (or `&delay=` on the page).
- `lost` climbing: samples never came. Add `--redundant` on the sender.
- `fired late`: an event up to `--event-late` (10 ms) past its time still fired.
- `(clock)`: the sender set the offset with PING, PONG and CLOCK. `(transit)`: no CLOCK came (a sender that does not
  ping, such as `docs/minimal-send.mjs`), so the offset is guessed from the fastest frame. Fine on a LAN, worse across
  the internet.

`send`, one line a second (RUN):

```text
send: 217 frames (0 dropped by --loss), 2000 samples, clock 0.043 ms rtt 0.884, report lost 0 (0.0 % now), recovered 0, late 0, jitter 0.90 ms
send: 201 frames (0 dropped by --loss), 2003 samples, clock -, no report yet
```

The second line is what a sender prints when nothing answers (RUN against a closed port).

`relay`, every 5 s: `udp in 431, to room 431, from room 460, echo dropped 430, udp out 30, peers 1` (RUN). `udp in 0`
means nothing is sending to its `--port`. `udp out 0` with `from room` climbing means no UDP peer: give `--to`.

## When nothing arrives

| symptom | cause and fix |
| --- | --- |
| `no report yet` on `send` | nothing comes back: wrong address or port, receiver not running, or a firewall on UDP 9100 |
| VCV RX `no stream` | nothing reaches its port; with a relay, `--to` is not RX's port |
| VCV RX `clock not set`, TX `no answer` | no PONG came back; check the return path (NAT, firewall, relay `--to`) |
| `(transit)` instead of `(clock)` | the sender does not ping, or its PINGs do not reach the receiver |
| works on 127.0.0.1, not between machines | a VPN or firewall dropping UDP. Check the route (`route -n get <host>`); a corporate VPN can pass TCP and drop UDP. The relay (WebSocket over TCP) gets round it |
| macOS Rack hears nothing | Rack asks to accept incoming connections the first time RX opens its port: allow it. Not seen on the test Mac, whose firewall is off |
| plugin does not load in Rack | Rack's `log.txt` in the Rack2 folder says why; on a Mac remove quarantine: `xattr -d com.apple.quarantine <file>` |
| Receive page: no MIDI outputs | Web MIDI needs Chrome or Edge, a secure page (https or 127.0.0.1) and the permission allowed; the page shows `this browser has no Web MIDI`, `no answer to the MIDI permission` or `MIDI refused` |
| everything `late` on a page | the tab is in the background, or the delay is below the relay round trip |
| clock jumps or values stutter on the page | a second receiver in the same room |

## Not tested: say so when you rely on it

- **Ableton Live**: `receive --midi-cmd` into Live 11 over IAC was run on 2026-12-07 (see below). The browser Receive
  page's Web MIDI bytes are checked by `node web/check.mjs` with no MIDI port and were not run into Live.
- **VCV Rack on Windows**: the plugin builds for it and has never been loaded in Rack there. Linux and macOS were run
  (macOS: Rack Free 2.6.6, Apple silicon, 2026-12-07).
- **Rack through a relay end to end**: the relay was measured between UDP tools, not with Rack.
- **OSC on macOS in Pd**: not run. Pure Data 0.53.1 and liblo `oscdump` 0.31 were run on Linux in a container
  (`node test/e2e/osc.mjs`), and Max 9.2.1 (`test/e2e/osc-receive.maxpat`) and TouchDesigner 2025.33500 on macOS,
  all on 2026-12-07. TouchDesigner delivers OSC once a frame (60 fps), so values arrive in batches 16.7 ms apart.
- **MIDI out into a hardware device**: never run. `receive --midi` into a virtual ALSA port on the Pi 4
  (`snd-virmidi`, read back with `aseqdump`) was run with `node test/e2e/midi.mjs` on 2026-12-07. CC pairs, rates and
  the gate notes were right. The ramp step back seen in 3 of 9 runs was the check misreading a wrap, fixed.
- **MIDI out into Ableton Live** (Live 11.3, M1, IAC, 2026-12-07): the gate notes play, 16 of 16, with
  `--midi-rate 100` or with no CC stream. At 500 a second (the old default), a note off was lost and a note stuck in 5 of 6
  runs. 14 bit CC into a Live knob works with Remote on for the IAC input and the mapping mode Absolute (14-bit)
  (`ControllerMapMode` 5 in a `.als`): 16,384 steps read back. Plain Absolute gives 128 steps.
- **MCP4728 DAC, Pico firmware**: experimental; no DAC has been wired, no voltage measured.
- A phone as the sender: not tried.

Measured runs to quote: Pi 4 on Ethernet from an M2 Pro on Wi-Fi, 30 s, 30,006 samples, 0 lost, late 0.56 % at 20 ms
and 0.02 % at 40 ms (2026-12-06, `docs/cli.md`).

More: `docs/cli.md` (each tool with one run), `docs/js.md` (library, pages, Live), `plugins/vcv/README.md` (modules,
install, patches).
