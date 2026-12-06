# Studio setup

How voltergeist was wired up in the owner's studio: the laptop, the studio Mac (the M1, which runs Ableton Live and VCV
Rack) and positron's Raspberry Pi 4. Machine names, ports and workarounds here are specific to that studio. The generic
versions are the recipes (`docs/examples.md`).

## The browser pages between the laptop, the M1 and the Pi

From `web/README.md` as it was on 2026-12-06. Not all of these were run end to end; the parts that were are in
`notebook/measurements.md`.

Before any test:

- **Switch the IAC Driver on** on the Mac that runs Live or VCV: Audio MIDI Setup, Window, Show MIDI Studio,
  double-click IAC Driver, tick *Device is online*. Its port is `IAC Driver Bus 1`.
- **Open the pages from https or from 127.0.0.1.** Chrome gives Web MIDI only to a secure page, and asks once for
  permission. In a clone of this repository, `node web/serve.mjs` serves both pages at `http://127.0.0.1:8091/`.
- An output named Circuit is never listed, so the receive page cannot send to the Novation Circuit.
- One receive page per room. Every receive page answers the sender's clock pings, so a second one on another machine
  would mix its answers into the first one's clock.
- Watch *age p95* and *age max* on the receive page: the delay must be above them, or *late* climbs and those samples
  are not played. Raise `delay` if it does.

Below, `ROOM` is any name you choose, for example `vg-studio-7f3k`.

### a. Laptop test signal into Live on the M1, over the Cloudflare relay

1. On the laptop: `node web/serve.mjs`, then open
   `http://127.0.0.1:8091/web/send.html?relay=wss://ws.positron.studio&room=ROOM&start`.
   It sends four channels (ramp1, sine2, square3, ramp4), 1000 Hz.
2. On the M1: `node web/serve.mjs`, then open
   `http://127.0.0.1:8091/web/receive.html?relay=wss://ws.positron.studio&room=ROOM`, allow MIDI, and choose
   *IAC Driver Bus 1* as the MIDI output. The four bars move; ramp1 goes out on CC 1 and 33, sine2 on CC 2 and 34, and
   so on, MIDI channel 1.
3. In Live: Settings, Link Tempo MIDI, turn **Remote** on for the input *IAC Driver (Bus 1)*.
4. Map a knob. Press **Cmd+M**, click the device knob, press **learn** next to sine2 on the receive page (only that
   channel is sent while learn is on), press Cmd+M again, then press learn again to send every channel.
   If the knob moves in coarse steps, set that row to *CC 7-bit* on the page and map it again.

### b. Live to the world: Live's MIDI out into the send page on the M1

1. In Live, set a MIDI track's *MIDI To* to *IAC Driver (Bus 1)*. Its clip's notes, CC envelopes and pitch bend go
   to the IAC bus.
2. On the M1: open `http://127.0.0.1:8091/web/send.html?relay=wss://ws.positron.studio&room=ROOM&source=midi`,
   choose the MIDI input *IAC Driver Bus 1*, press Start. Each CC becomes a channel `cc<n>` as it is first moved
   (14-bit when Live sends the fine CC n + 32 too), pitch bend becomes `bend`, notes become events. *MIDI messages
   in* counts what arrives.
3. On the laptop: open `http://127.0.0.1:8091/web/receive.html?relay=wss://ws.positron.studio&room=ROOM`. The
   channels and the notes appear; a MIDI output there plays them on the laptop. A channel named `cc<n>` goes back
   out as CC n.
4. Or into the Pi instead of the laptop. The relay is WebSocket and `tools/receive.mjs` is UDP, so use the bridge.
   On the Pi run `node tools/receive.mjs --port 9100` and `node tools/bridge.mjs --host 0.0.0.0 --to 127.0.0.1:9100`.
   On the M1 open `http://127.0.0.1:8091/web/send.html?relay=ws://<pi address>:8090/ws&source=midi`.

### c. Into VCV Rack on the M1

1. Run the receive page on the M1 as in a, step 2, with *IAC Driver Bus 1* as the output (the sender can be the
   laptop's test signal, or Live as in b).
2. In VCV Rack, add the Core module **MIDI-CC to CV**: driver *Core MIDI*, device *IAC Driver Bus 1*. Click a slot,
   then press **learn** next to a channel on the receive page; the slot takes that CC. Each output is 0 to 10 V. If the
   module's right-click menu offers 14-bit CC, switch it on for the fine steps.
3. Add **MIDI to CV** on the same device for notes (V/OCT, GATE, VEL) and pitch bend (PW).

### d. Local only, one machine

1. `node web/serve.mjs`, then open `http://127.0.0.1:8091/web/send.html?start` and
   `http://127.0.0.1:8091/web/receive.html`. With no `relay` both pages meet in the room *local* at `/ws`.
2. Or the UDP path: `node tools/receive.mjs` and `node tools/bridge.mjs`, then open `http://127.0.0.1:8090/`. The
   bridge carries one browser to one UDP receiver, so `receive.html` opened from the bridge receives nothing.

## MIDI out of `tools/receive.mjs` on macOS

From the README as it was ("Out to hardware").

**MIDI to VCV Rack on macOS.** VCV's MIDI-CC > CV module reads 14 bit CC pairs when its 14 bit option is on, from the
IAC Driver bus (Audio MIDI Setup, IAC Driver, Device is online). macOS has no device file for MIDI, so Node cannot reach
CoreMIDI without a native module: `--midi-cmd` hands the bytes to a program that can. positron's `rig/m1/midisend`
reads text lines: `--midi-cmd "./midisend 'IAC Driver Bus 1'" --midi-format text` with CC or NRPN outputs (it has no
pitch bend line). A tool that reads raw MIDI on stdin takes `--midi-format raw`; none ships with macOS.

## MCP4728 on the Pi

From the README as it was ("Out to hardware"). The board was ordered on 2026-12-06 and has not been wired yet.

**MCP4728 on a Pi.** Wire the board (Electrokit EKM016, Adafruit 4470, or an MCP4728 board with an op-amp stage) to the Pi's header: pin 1
3V3 to VCC, pin 3 SDA to SDA, pin 5 SCL to SCL, pin 6 GND to GND. LDAC may stay unconnected: the writes below do not
need it (`mcp4728Out` takes an `ldac` pulse function for UDAC 1, with no GPIO backend in the kit yet). At 3V3 the
reference is `vdd` (0 to 3.3 V) or `2.048`; `4.096` needs the board on 5 V, and a board on 5 V whose I2C pull-ups go to its
supply (usual on Qwiic boards, not checked on this one) puts 5 V on the Pi's SDA and SCL, which they do not tolerate. Enable I2C (`sudo raspi-config`, Interface Options, I2C), install `i2c-tools`, check the chip answers with
`/usr/sbin/i2cdetect -y 1` (a `60` in the grid), then:

```sh
node tools/receive.mjs --port 9100 --delay 20 --mcp4728 bus=1,addr=0x60,ref=vdd,channels=0-3
```

## Relays

From the README as it was (Stage 3).

A sender and a receiver behind two home routers cannot reach each other directly; a relay with a public address
forwards frames between them unchanged. Neither relay below is required, and the frame does not know which one it
rides. They are adapters:

- **positron's Cloudflare relay** (a WebSocket room on a Durable Object, the edge nearest each end). Frames ride as
  binary WebSocket messages, one frame per message; MAP rides the same socket. Browser friendly, TCP only, so a lost
  packet delays everything behind it.
- **v2in's UDP relay** (one Node process on a server that takes UDP; each datagram carries the relay's own 8 byte key
  in front). The transport the measurements favour on a lossy line. Today it parses v2in's older frame (it reads the
  clock for its stale check and counts samples for its rate limit), so it needs this head before it can carry these
  frames.

## Building the Pico firmware on this Mac

From `firmware/pico/README.md` ("Build"): the toolchain runs in a throwaway `alpine` container on a 6 GB RAM disk through
`chroot`, so it never touches a disk. Two reasons: this Mac kills binaries compiled on it, and on 2026-12-06 the OrbStack
VM had 148 MB free and the Mac 2 GB, too little for a Debian image with the toolchain installed. On the studio Mac,
the Mac's endpoint security software had to let Chrome open the Pico's serial port (`2e8a:9`) before `web/serial.html` could reach it.
