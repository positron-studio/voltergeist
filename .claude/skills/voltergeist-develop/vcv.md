# VCV Rack plugin: internals, tests and build

Moved verbatim from `plugins/vcv/README.md` on 2026-12-07 (TX's "What it sends" paragraph, "How it stays up",
"Tested (in containers)" and "Build"). Paths are relative to `plugins/vcv/`. The container commands that run these are
in `SKILL.md`, "VCV Rack plugin".

## What TX sends

What it sends, as PROTOCOL.md asks: two stream ids picked at random each time it starts (samples, and gates); MAP at start,
again at 50 and 100 ms and then once a second, and whenever a channel count, rate, format or name changes (with a new
map id); SAMPLES in batches, stamped on the engine's clock with an exact rate inside each frame; EVENTS for gates, twice;
PING twice a second (eight quick ones at start); CLOCK once a second after the first PONG, so the receiver plays on its
own clock. The clock estimate is the C core's `vg_clock_*`, the same estimator as the JS `clockEstimator` (checked to the
last bit on the same PONGs). Only a PONG that answers one of its own last 16 pings counts.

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
