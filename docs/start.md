# Start

The live demo at the top of https://voltergeist.positron.studio/start/ runs a sender and a receiver in one tab, through
positron's relay. The recipes below each say what has been run and what has not. The terminal ones need Node 22 or newer and a clone of the repository:
`git clone https://github.com/positron-studio/voltergeist`. Nothing to install.

## One machine, two terminals

**State:** run 2026-12-07 on macOS with Node 25.9: 0 lost, 0 late.

```sh
$ node tools/receive.mjs --port 9100              # terminal 1
$ node tools/send.mjs --to 127.0.0.1:9100 --gate  # terminal 2
```

Within a second the receiver prints a line per stream, once a second, ending in `0 lost ... 0 late`, and the sender
prints what the receiver reports back. Every line explained: [CLI](cli.md#send).

## Browser to browser

**State:** tested 2026-12-06. `node web/check.mjs` runs exactly this in headless Chrome through the public relay and
checks every frame (52 of 52).

1. Open [Receive](../web/receive.html) on one device. To use another device, copy its address: the room is in it.
2. Open [Send](../web/send.html) in the same room and press **Start**.

The receive page shows a stream named `browser`, four moving channels, *received* climbing by about 1,000 a second and
*lost* at 0. Over the relay it plays each sample 80 ms after it was made. If *late* climbs, add `&delay=150` to its
address. One receive page per room: a second one corrupts the first one's clock.

## VCV Rack

**State:** both modules tested on Linux (unit, stress, and VCV Rack Free 2.6.6 headless). Not yet run in Rack on macOS
or Windows. `tools/relay.mjs` measured 2026-12-06 between two UDP tools through the relay: 11,896 samples, 0 lost,
24 late at 120 ms, round trip 59 ms. Not yet run end to end with Rack.

First [install the plugin](../plugins/vcv/README.md#install). Then, on the Rack machine:

```sh
# A terminal into VOLTERGEIST RX (UDP 9100): CLOCK lights, LINK goes green, CV 1 to 4 move, GATES toggles.
$ node tools/send.mjs --to 127.0.0.1:9100 --gate

# VOLTERGEIST TX into a browser: leave TX at 127.0.0.1:9100, then open Receive in the same room.
$ node tools/relay.mjs --room <room> --port 9100

# A browser into VOLTERGEIST RX: open Send in the same room and press Start.
$ node tools/relay.mjs --room <room> --port 9101 --to 127.0.0.1:9100
```

The room is the one this page picked (above), or any name nobody else knows. TX into an RX in the same Rack needs no
relay: leave TX at `127.0.0.1:9100`. The relay prints its counts every 5 seconds: `udp in 0` means TX is not pointed at
its `--port`; RX reading `no stream` means `--to` is not RX's port.

## Laptop to a Raspberry Pi

**State:** measured 2026-12-06, an M2 Pro on Wi-Fi to a Raspberry Pi 4 on Ethernet, 30 s runs: 30,006 samples,
**0 lost**; late 0.56 % at a 20 ms delay and 0.02 % at 40 ms.

```sh
$ node tools/receive.mjs --port 9100 --delay 40                          # on the Pi
$ node tools/send.mjs --to <pi address>:9100 --rate 1000 --channels 8   # on the laptop
```

After a second the sender's report from the Pi reads `report lost 0`. `no report yet` means nothing comes back: check
the address and that UDP 9100 is open on the Pi. If *late* climbs, raise `--delay`; if *lost* climbs, add
`--redundant` on the laptop. From the Pi on: `--osc 127.0.0.1:9000` for an OSC host ([CLI](cli.md#receive)).

## Out to Ableton Live over MIDI

**State:** built, **not yet tested in Live.** `node web/check.mjs` checks the MIDI bytes the receive page makes for a
known stream, with no MIDI port and no Live.

1. On the Mac with Live, switch the IAC Driver on: Audio MIDI Setup, Window, Show MIDI Studio, IAC Driver, *Device is
   online*.
2. Open [Receive](../web/receive.html) in Chrome or Edge, allow MIDI, and choose *IAC Driver Bus 1* as its output.
3. Open [Send](../web/send.html) in the same room on any machine and press **Start**.
4. In Live: Settings, Link Tempo MIDI, turn **Remote** on for *IAC Driver (Bus 1)*. Map a knob with Cmd+M while
   **learn** is on for one channel on the receive page.

Channel 1 goes out as 14 bit CC 1 and 33, channel 2 on CC 2 and 34, MIDI channel 1. If the knob moves in coarse steps,
set that row to *CC 7-bit*. MIDI needs a secure page (https or 127.0.0.1).

## Browser pages

- [Send](../web/send.html): a test signal (four channels at 1 kHz) or a MIDI input, into a relay room.
- [Receive](../web/receive.html): plays a room's frames out, shows each channel, and sends them to a MIDI output.

| parameter | page | meaning |
| --- | --- | --- |
| `relay`, `room` | both | the relay and the room; both pages must use the same room |
| `delay` | receive | playout delay in ms; default 20, or 80 over a relay |
| `mode` | receive | `hold` (default) or `interpolate` across a lost sample |
| `cap` | receive | MIDI values a second per channel, default 500 |
| `source=midi`, `start` | send | start with the MIDI input chosen; start sending on load |

Keep a sending tab in front: a background tab's timers slow to about once a second. Running the pages locally:
`web/README.md`.

## Command line tools

- [send](cli.md#send): test signals over UDP, with the receiver's reports.
- [receive](cli.md#receive): plays streams out, and drives OSC, MIDI or a DAC.
- [measure](cli.md#measure): one loopback run, then loss, delay and jitter.
- [bridge](cli.md#bridge): one browser page to one UDP port.
- [relay](cli.md#relay): a UDP port and a relay room, both ways.

Not offered yet, because nothing has been run: a phone as the sender, one source feeding several receivers, and OSC into
Max, Pure Data or TouchDesigner (unit tested only).
