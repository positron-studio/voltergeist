# voltergeist for VCV Rack

**Status:**

- Linux: tested in containers and in VCV Rack Free 2.6.6 headless.
- macOS: run 2026-12-07 in VCV Rack Free 2.6.6 on an Apple silicon Mac (macOS 26.6), with the mac-arm64 build. It
  loaded with no errors, and `send` into RX, TX into RX and TX into `receive` all read 0 lost.
- **Windows: not yet run in Rack.** The win build is offered for download but has not been loaded.

Two VCV Rack 2 modules in one plugin, `voltergeist`:

- **voltergeist RX** receives voltergeist frames over UDP and plays them out as control voltages and gates, on the
  shared clock, inside Rack's engine. No MIDI in between: float resolution, gates on the exact sample.
- **voltergeist TX** samples control voltages and gates in Rack and sends them as voltergeist frames over UDP, to a
  voltergeist RX in another Rack, to `tools/receive.mjs` on a Raspberry Pi, or to anything else that reads the format.

| RX | TX |
| --- | --- |
| ![The voltergeist RX panel](panel.png) | ![The voltergeist TX panel](panel-tx.png) |

## voltergeist RX (10 HP)

- **Display:** the UDP port, the stream's name from its map (and "n/m" when several streams are heard), clock drift in ms
  (or "clock not set"), and lost and late counts.
- **LINK** light: green ok, yellow late, red lost in the last 2 s. **CLOCK** light: lit when the clock is set.
- **DELAY:** the playout delay, 10 to 200 ms, default 40.
- **STREAM:** steps through the samples streams heard in the last 5 s.
- **CV OUT 1 to 8**, each with an activity light.
- **POLY** carries up to 16 channels on one cable.
- **GATES** carries the events stream. A trigger is a 1 ms 10 V pulse. A gate or note on is 10 V while on.
- Port names and tooltips take the channel names from the map ("CV 1: pitch").

Right-click menu, all saved in the patch:

- **UDP port**, default 9100.
- **Volts** when a channel's unit is not V: 0 to 10, ±5 or 0 to 5 V, through the map's min and max. Unit V passes as volts.
- **Hold or interpolate** on loss.
- **Receiver limits** per channel: `lo..hi`, `lo..hi@slew` or `@slew`. They win over the sender's map (PROTOCOL.md 6.1).
  Add `=start` at the end (`@10=0`) to set the output before the first sample. The first sample then slews from it.
- **Fallback after silence** per channel: `hold` (the default), `rest` (the map's `rest` value) or a value in the
  channel's unit. Add `@seconds` for the wait (`0@1.5`), else 3 s. The value goes through the limits (PROTOCOL.md 6.3).
- **Close gates when state is lost**, on by default. A lost gate off or note off, or 3 s of silence, closes the open
  gates (PROTOCOL.md 6.4).
- **Which channel** goes to each of the outputs 1 to 8.

The module answers PING with PONG, so a sender sets the clock. It sends a REPORT once a second.

After 3 s of silence a stream starts afresh at its next frame, so a sender that restarts on the same id is heard. After
60 s it is forgotten, and the outputs hold where they were.

It also follows the map and clock rules of PROTOCOL.md 4.3 and 6.5. A channel whose map says `interp: "hold"` steps
instead of ramping. An older MAP is ignored. A CLOCK correction under 100 ms slews at 1 ms a second.

## voltergeist TX (10 HP)

- **Display**, three things:
  - the destination `host:port` and the stream name
  - the clock offset to the receiver and the round trip, from its PONGs (`clk +0.01 rtt 0.21ms`), or "no answer",
    "off", "host not found"
  - lost and late from the receiver's REPORT, or "no report"
- **LINK** light: green when REPORTs arrive with no new loss, yellow when something arrived late in the last 2 s, red
  when something was lost in the last 2 s or no REPORT came for 2 s. **SEND** light: lit while sending.
- **RATE:** samples a second, 250, 500, 1000, 2000 or 4000. Default 1000. **ON** starts and stops sending.
- **CV IN 1 to 8:** the channels are CV 1 up to the highest connected input. Unconnected inputs below it send 0 V.
- **POLY:** when connected it is the channel source (1 to 16 channels) and CV 1 to 8 are ignored.
- **GATES:** polyphonic. Each channel going to 1 V or above is a gate on, falling below 1 V a gate off, timed to the
  engine sample. They go out as EVENTS on a stream of their own, each frame sent twice 5 ms apart (PROTOCOL.md 4.2).

Right-click menu, all saved in the patch:

| setting | values | default |
| --- | --- | --- |
| destination `host:port` | a name is resolved on the module's network thread | `127.0.0.1:9100` |
| stream name | | `rack` |
| per channel: name, unit, `min..max` | | `cv1`, `V`, `-10..10` |
| batch | 1, 2, 5, 10 or 20 samples a frame | 10 |
| redundancy | each frame repeats the previous frame's samples, the R flag | off |
| sample format | f32, or i16 scaled by min and max | f32 |

Unit V sends volts. Any other unit maps 0..10 V onto min..max, so an RX on its default "0..10 V" setting gives back the
same volts.

## Install

1. Take the `.vcvplugin` for your machine: mac-arm64 for Apple silicon, lin-x64 or win-x64. There is no Intel Mac build.
2. Put it in Rack's user plugins folder, for example `~/Library/Application Support/Rack2/plugins-mac-arm64/` on an
   Apple silicon Mac. If it came by AirDrop or a browser: `xattr -d com.apple.quarantine <file>`.
3. Restart Rack, right-click the rack, search "voltergeist", add voltergeist RX or TX. RX reads "9100  no stream". On a
   Mac, allow Rack to accept incoming connections when asked.

If it does not load, Rack's `log.txt` (in the same Rack2 folder) says why. Both modules write their counts there when
they are removed or Rack quits ("voltergeist rx: ..." and "voltergeist tx: ...").

## Patches to try

Each needs the plugin installed (above). The terminal ones also need Node 22 and a clone of the repository.

### A terminal into RX

From the Rack machine or any other:

```sh
$ node tools/send.mjs --to <address>:9100 --gate
```

Within a second the clock lights and LINK goes green. CV 1 to 4 carry the test signal (0 to 1 V), and GATES toggles
every 250 ms.

### TX into RX in the same Rack

Add both modules and leave TX at `127.0.0.1:9100`. Patch an LFO into TX's CV 1.

Within a second TX shows `clk` and `lost 0  late 0`, and RX's LINK and CLOCK go green. RX's CV 1 follows the LFO 40 ms
later. No relay is involved.

On macOS (2026-12-07, 40 s) TX read `clk +0.01 rtt 0.08ms` and RX `clock drift -0.05ms`, both `lost 0  late 0`.

### TX into a browser

Pick a relay room name nobody else knows. Leave TX at `127.0.0.1:9100`, and on the Rack machine run:

```sh
$ node tools/relay.mjs --room <room> --port 9100
```

Then open the Receive page in the same room:
`https://voltergeist.positron.studio/try?half=receive&relay=wss://ws.positron.studio&room=<room>`.

### A browser into RX

On the Rack machine run:

```sh
$ node tools/relay.mjs --room <room> --port 9101 --to 127.0.0.1:9100
```

Then open the Send page in the same room (the same address with `/send`) and press Start. More on the pages:
[browser pages](../../docs/js.md#browser-pages).

### If nothing arrives

The relay prints its counts every 5 seconds.

- `udp in 0`: TX is not pointed at the relay's `--port`.
- RX reads `no stream`: `--to` is not RX's port.

`tools/relay.mjs` was measured 2026-12-06 between two UDP tools through the relay: 11,896 samples, 0 lost, 24 late at
120 ms, round trip 59 ms. It has not yet been run end to end with Rack.
