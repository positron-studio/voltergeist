# VOLTERGEIST for VCV Rack

**Status:** tested on Linux (unit, stress, and VCV Rack Free 2.6.6 headless, [below](#tested-in-containers)). **Not
yet run in Rack on macOS or Windows**: the mac and win builds are offered for download but have not been loaded in Rack.

Two VCV Rack 2 modules in one plugin, `voltergeist`:

- **VOLTERGEIST RX** receives voltergeist frames over UDP and plays them out as control voltages and gates, on the
  shared clock, inside Rack's engine. No MIDI in between: float resolution, gates on the exact sample.
- **VOLTERGEIST TX** samples control voltages and gates in Rack and sends them as voltergeist frames over UDP, to a
  VOLTERGEIST RX in another Rack, to `tools/receive.mjs` on a Raspberry Pi, or to anything else that reads the format.

| RX | TX |
| --- | --- |
| ![The VOLTERGEIST RX panel](panel.png) | ![The VOLTERGEIST TX panel](panel-tx.png) |

## VOLTERGEIST RX (10 HP)

- **Display:** the UDP port, the stream's name from its map (and "n/m" when several streams are heard); clock drift in ms
  (or "clock not set"); lost and late counts.
- **LINK** light: green ok, yellow late, red lost in the last 2 s. **CLOCK** light: lit when the clock is set.
- **DELAY:** the playout delay, 10 to 200 ms, default 40.
- **STREAM:** steps through the samples streams heard in the last 5 s.
- **CV OUT 1 to 8**, each with an activity light; **POLY** carries up to 16 channels on one cable; **GATES** carries the
  events stream (a trigger is a 1 ms 10 V pulse, a gate or note on is 10 V while on).
- Port names and tooltips take the channel names from the map ("CV 1: pitch").

Right-click menu: UDP port (default 9100), volts when a channel's unit is not V (0 to 10, ±5 or 0 to 5 V, through the map's
min and max; unit V passes as volts), hold or interpolate on loss, receiver limits per channel (`lo..hi`, `lo..hi@slew`,
`@slew`; they win over the sender's map, PROTOCOL.md 6.1), and which channel goes to each of the outputs 1 to 8. All saved in
the patch. The module answers PING with PONG, so a sender sets the clock, and sends a REPORT once a second.

## VOLTERGEIST TX (10 HP)

- **Display:** the destination `host:port` and the stream name; the clock offset to the receiver and the round trip,
  from its PONGs (`clk +0.01 rtt 0.21ms`), or "no answer", "off", "host not found"; lost and late from the receiver's
  REPORT (or "no report").
- **LINK** light: green when REPORTs arrive with no new loss, yellow when something arrived late in the last 2 s, red
  when something was lost in the last 2 s or no REPORT came for 2 s. **SEND** light: lit while sending.
- **RATE:** samples a second, 250, 500, 1000, 2000 or 4000; default 1000. **ON** starts and stops sending.
- **CV IN 1 to 8:** the channels are CV 1 up to the highest connected input; unconnected inputs below it send 0 V.
- **POLY:** when connected it is the channel source (1 to 16 channels) and CV 1 to 8 are ignored.
- **GATES:** polyphonic; each channel going to 1 V or above is a gate on, falling below 1 V a gate off, timed to the
  engine sample. They go out as EVENTS on a stream of their own, each frame sent twice 5 ms apart (PROTOCOL.md 4.2).

Right-click menu, all saved in the patch: destination `host:port` (default `127.0.0.1:9100`; a name is resolved on the
module's network thread), stream name (default `rack`), per channel a name, a unit and `min..max` (defaults `cv1`, `V`,
`-10..10`), batch (1, 2, 5, 10 or 20 samples a frame, default 10), redundancy (each frame repeats the previous frame's
samples, the R flag; default off), sample format (f32, default, or i16 scaled by min and max). Unit V sends volts; any
other unit maps 0..10 V onto min..max, so an RX on its default "0..10 V" setting gives back the same volts.

What it sends, as PROTOCOL.md asks: two stream ids picked at random each time it starts (samples, and gates); MAP at start,
again at 50 and 100 ms and then once a second, and whenever a channel count, rate, format or name changes (with a new
map id); SAMPLES in batches, stamped on the engine's clock with an exact rate inside each frame; EVENTS for gates, twice;
PING twice a second (eight quick ones at start); CLOCK once a second after the first PONG, so the receiver plays on its
own clock. The clock estimate is the C core's `vg_clock_*`, the same estimator as the JS `clockEstimator` (checked to the
last bit on the same PONGs). Only a PONG that answers one of its own last 16 pings counts.

## Install

1. Take the `.vcvplugin` for your machine (mac-arm64 for Apple silicon, mac-x64, lin-x64, win-x64).
2. Put it in Rack's user plugins folder, for example `~/Library/Application Support/Rack2/plugins-mac-arm64/` on an
   Apple silicon Mac. If it came by AirDrop or a browser: `xattr -d com.apple.quarantine <file>`.
3. Restart Rack, right-click the rack, search "Voltergeist", add VOLTERGEIST RX or TX. RX reads "9100  no stream". On a
   Mac, allow Rack to accept incoming connections when asked.

If it does not load, Rack's `log.txt` (in the same Rack2 folder) says why. Both modules write their counts there when
they are removed or Rack quits ("voltergeist rx: ..." and "voltergeist tx: ...").

## Patches to try

Each needs the plugin installed (above) and, for the terminal ones, Node 22 and a clone of the repository.

**A terminal into RX.** From the Rack machine or any other:

```sh
$ node tools/send.mjs --to <address>:9100 --gate
```

Within a second the clock lights, LINK goes green, CV 1 to 4 carry the test signal (0 to 1 V) and GATES toggles every
250 ms.

**TX into RX in the same Rack.** Add both, leave TX at `127.0.0.1:9100`, patch an LFO into TX's CV 1. Within a second
TX shows `clk` and `lost 0  late 0`, RX's LINK and CLOCK go green and its CV 1 follows the LFO 40 ms later. No relay.

**TX into a browser, or a browser into RX**, through a relay room. Pick a room name nobody else knows, then on the Rack
machine:

```sh
# TX into a browser: leave TX at 127.0.0.1:9100, then open the Receive page in the same room.
$ node tools/relay.mjs --room <room> --port 9100

# A browser into RX: open the Send page in the same room and press Start.
$ node tools/relay.mjs --room <room> --port 9101 --to 127.0.0.1:9100
```

The pages for a room are `https://voltergeist.positron.studio/receive?relay=wss://ws.positron.studio&room=<room>` and
the same with `/send` ([browser pages](../../docs/js.md#browser-pages)). The relay prints its counts every 5 seconds:
`udp in 0` means TX is not pointed at its `--port`; RX reading `no stream` means `--to` is not RX's port.
`tools/relay.mjs` was measured 2026-12-06 between two UDP tools through the relay: 11,896 samples, 0 lost, 24 late at
120 ms, round trip 59 ms. Not yet run end to end with Rack.

## How it stays up

The plugin RX replaces in our tests (trowaSoft cvOSCcv) crashed Rack under load and at patch load, from unlocked queue
reads on the audio thread and a module list walked without its lock. Both modules follow the opposite rules:

- One network thread per module owns the socket and encodes or decodes with the C core (`c/voltergeist.h`); it never
  touches the module, the engine, expanders or ports.
- RX: frames reach the audio thread through a fixed 512-slot lock-free single-producer single-consumer ring. TX: the
  audio thread pushes fixed-size sample and gate records into a 4096-slot ring of the same kind (one second at 4 kHz).
  When a ring is full the newest item is dropped and counted; a gap in TX's samples starts a new frame at its own clock.
- `process()` takes no lock, allocates nothing and makes no system call beyond reading the clock. TX's settings go from
  the menu to its network thread under a mutex that the audio thread never sees; the status comes back in atomics.
- The thread starts in `onAdd`, after the patch settings load, and is stopped and joined in `onRemove` and the destructor.

## Tested (in containers)

- **RX unit tests:** 1,224 checks, in plain, AddressSanitizer plus UBSan, and ThreadSanitizer builds: the ring across two
  threads (5,000,000 items in order, drops counted), playout timing (worst error 3.8e-7 V), events to the microsecond,
  limits, hold and interpolate, all repository vectors, PONG and REPORT over a real socket.
- **TX unit tests:** 109 checks, plain, ASan plus UBSan and TSan: sample counts and spacing at every rate at 48 and
  44.1 kHz engines (exact count at 48 kHz, spacing within one engine period), the full ring, batching, MAP content and
  its seq, map changes, a gap, a 100 ppm fast audio clock (frames within 30 us, no re-anchor), gate edges to EVENTS
  (seq, channel, time, the copy 5 ms later), redundancy (and into RX's core: nothing lost), i16 and non-V units, PONG
  (offset 2,500 us recovered, five kinds of forged PONG ignored), REPORT to LINK, settings changed 3,000 times while
  sending. All 3,646 frames the tests produce decode with the JS library, and the JS `clockEstimator` over the same
  PONGs gives the C estimate exactly.
- **TX end to end, no Rack:** into `tools/receive.mjs` over UDP for 30 s at 1 kHz, 4 channels and a gate: 30,002
  samples, **0 lost, 0 late** at 40 ms, 122 events received (244 frames, each twice), receiver jitter 0.79 ms; into
  RX's core in one process for 6 s, 12 runs: values within 0.001 to 0.010 V of the input 40 ms earlier (a 0.5 Hz,
  5 V sine), 28 of 28 gate edges within 0.05 ms of their time. The comparison skips 1 s after a stall of the test's
  simulated engine (0 to 2 a run under the sanitizers); one run before that rule read 0.45 V, the clock catching up.
- **Stress:** each module about 3 to 4 minutes under ASan plus UBSan and under TSan, no reports. RX: floods, random and
  cut frames, engine stalls, about 290 create and destroy cycles. TX: four slots creating and destroying 550 senders at
  4 kHz with 16 channels and 16 gates, 307 stop and start cycles, 2,250 settings changes, destinations alternating
  between a live RX core, a closed port, an address nobody answers and a name that does not resolve, bursts that
  overfill the ring, and 0.9 to 1.3 million garbage datagrams (random bytes, forged and bit-flipped PONGs and REPORTs).
- **VCV Rack Free 2.6.6 for Linux, headless:** a Fundamental LFO into TX (sine to CV 1, square to GATES), TX into RX on
  127.0.0.1 in the same Rack, 40 s: exit 0; TX sent 35,827 samples and 144 gate events, heard 87 PONGs and 78 REPORTs,
  lost 0, late 0, clock 0.004 ms; RX handled 4,174 frames, 0 rejected. RX alone: three runs including a flood before Rack
  started, exit 0 every time.
- **Sabotage:** `test/sabotage.sh` breaks five things in RX and six in TX (MAP seq, the second EVENTS copy, a PONG that
  answers no ping, the redundant frame's seq, the 1 V threshold, the settings lock under TSan); every one is caught.
- **Not yet:** a run in Rack on macOS or Windows.

## Build

Containers only (`docker/`, `build.sh`, `Makefile`): `test/run.sh unit | sender | stress-asan | stress-tsan |
stress-tx-asan | stress-tx-tsan | e2e-send`, `test/decode-frames.mjs` (node) checks the TX frames with the JS library,
`test/sabotage.sh [rx|tx]` breaks things and checks each is caught, `test/rack-headless.sh` runs Rack for Linux headless.
The panel SVGs and previews are generated by `tools/panel.mjs`.
