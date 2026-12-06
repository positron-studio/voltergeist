# Capability inventory, 2026-12-06

Written before the website rewrite asked for by `reviews/website-review-2026-12-06.md`, section 15. It says what exists,
what was run today to check it, and what the review assumed that is no longer true. "Run today" means run on the
owner's Apple M2 Pro laptop (macOS, Node 25.9.0, Chrome) on 2026-12-06 by the agent doing the rewrite. "From the
README" means a measurement already written in the repository, not repeated today.

The review's diagnosis stands: the site followed the history of building voltergeist rather than the journey of using
it. The stale points below correct details; none of them answers that point.

## What exists and is tested

| thing | status | evidence |
| --- | --- | --- |
| Wire format, draft v1 (`SPEC.md`) | written, draft | 12 sections; the spec review (`reviews/spec-review-2026-12-06.md`) is a separate workstream |
| Golden vectors (`vectors/`) | implemented, tested | 37 valid, 3 skip, 83 reject (123), checked by the JS tests, the C tests and the VCV tests |
| JS reference library (`src/`) | implemented, tested | `node --test 'test/*.test.mjs'`: **261 of 261 pass** at the start of the day, **296 of 296** later as the spec work added tests. Plain `node --test` (the old `npm test` and the README's command) also picks up `firmware/pico/pi-test.mjs`, which needs a Pico on `/dev/ttyACM0` and fails on any other machine: `package.json` now globs `test/*.test.mjs` |
| CLI tools (`tools/`) | implemented, tested | `test/tools.test.mjs` is part of the 261; the two terminal loopback run below was run today |
| Two terminal loopback (send and receive on one machine) | works | run today: 3 s, 3,006 samples, 0 lost, 0 late, jitter 0.5 to 0.6 ms (output quoted in `docs/develop.md`) |
| Loopback measurement table (clean, 2 % loss, redundancy) | measured | from the README, M2 Pro, Node 25.9, 30 s runs (moved to `notebook/measurements.md`) |
| Browser pages through positron's relay (`web/send.html` to `web/receive.html`) | works | `node web/check.mjs`, run today twice: 50 of 52, then 52 of 52. The relay legs carry real traffic to `wss://ws.positron.studio`; late counts at an 80 ms delay vary run to run (16 of 3,024, then 145 of 3,004), which is what failed in the first run |
| Browser pages locally (`web/serve.mjs`) and through `tools/bridge.mjs` to UDP | works | same `web/check.mjs` runs |
| Home page demo (two sockets in one tab through the relay) | works | driven in headless Chrome after the rewrite: 8 s, 3,730 received, 0 lost, 328 late at its 150 ms delay (age p95 215 ms that minute), clock synced, round trip 61 ms |
| Laptop to a Raspberry Pi 4 over UDP | measured today | **the README had no measurement for this** (Stage 2 gave commands only). Run today: laptop on Wi-Fi to a Pi 4 on Ethernet, 30 s at 1 kHz, 8 channels: 0 lost both runs, late 0.56 % at 20 ms delay and 0.02 % at 40 ms (`notebook/measurements.md`) |
| `--mcp4728` output on a Pi | partly measured | from the README: about 236 `i2ctransfer` processes a second on a Pi 4 with **no chip attached**. Never run with a DAC |
| Pico 2 W firmware (`firmware/pico/`) | built, runs on a real Pico, no DAC yet | from its README: on a Pi 4 over USB, 14,992 samples, 0 lost, 0 late, round trip 0.51 ms median; from Chrome on the studio Mac, 0 lost, 0.59 ms round trip. `i2c=error` everywhere: no MCP4728 attached yet. Host test 30 of 30, sabotage 5 of 5 (container) |
| Pico page (`web/serial.html`) | tested headless | `node firmware/pico/check-page.mjs`, run today: **24 of 24** |
| C99 core (`c/voltergeist.h`) | implemented, tested | from its README: 8,300 checks in an arm64 container. Not run today (containers only) |
| VCV Rack module (`plugins/vcv/`) | built, tested on Linux | from its README: 1,224 unit checks under plain, ASan plus UBSan and TSan; 4 minute stress runs; VCV Rack Free 2.6.6 for Linux headless, 3 runs. **Not yet run in Rack on macOS or Windows**, although mac and win builds are offered |
| MIDI out to Ableton Live via Web MIDI (`web/receive.html`) | built, checked without a port | `web/check.mjs` checks the MIDI bytes the page produces. **Not yet tested in Live** (no record of a run in Live in the repository) |
| MIDI in from Live (`web/send.html`, `source=midi`) | built, checked without a port | same as above |
| OSC out (`receive --osc`) | implemented, unit tested | `test/osc.test.mjs`. No record of a run into Max, Pd or TouchDesigner |
| MIDI out from `receive` (`--midi`, `--midi-cmd`) | implemented, unit tested | `test/midi.test.mjs`. No record of a run into a device |

## Experimental or unmeasured

- Hardware outputs other than the Pico: the NTX-8CV, FH-2, LTC2668 build and the op-amp stage are research only
  (`hardware/README.md` said so: "Nothing here has been built or measured").
- Multi-receiver: not supported. One receive page per room, because every receiver answers the sender's clock pings
  (`web/README.md`). The relay itself fans out to every socket in a room.
- Authentication: none. Extension type 1 is reserved for it. A relay room is open to anybody who knows its name.
- v2in's UDP relay: does not carry these frames yet (it parses v2in's older frame).
- The Pico firmware's real DAC writes, voltages, timer jitter under I2C, and LED: listed in its README as not yet run.

## Planned or absent

- No npm package. `package.json` says `"private": true`. Using the library means cloning the repository.
- No releases or tags on GitHub. The two commits are the history.
- No unified CLI entry point (`bin`), and no `--help` flag: `node tools/send.mjs --help` ignores the flag and starts
  sending to 127.0.0.1:9100. The usage lines are the comment at the top of each tool.
- The firmware `.uf2` and the `.vcvplugin` files are git-ignored build outputs (`firmware/.gitignore`,
  `plugins/.gitignore`). They exist on the website's download links only; a clone has to rebuild them in containers.
- No versioned firmware artifact: the HELLO status says `vgrx 1`; the file has no version in its name.

## Current site routes (before the rewrite)

Built by `node build.mjs` into `site/`, static assets on Cloudflare (`wrangler.jsonc`, `auto-trailing-slash`, 404 page).

| route | source |
| --- | --- |
| `/` | `site-src/home.html` plus `site-src/demo.mjs` |
| `/start/` | `README.md` |
| `/spec/` | `SPEC.md` |
| `/why/` | `WHY.md` |
| `/hardware/` | `hardware/README.md` plus the PNGs in `hardware/ltc2668/` |
| `/pico/` | `firmware/pico/README.md`, download `/pico/voltergeist-rx.uf2` |
| `/vcv/` | `plugins/vcv/README.md`, downloads `/vcv/voltergeist-2.0.0-{lin-x64,mac-arm64,mac-x64,win-x64}.vcvplugin` |
| `/c/` | `c/README.md`, download `/c/voltergeist.h` |
| `/tools/` | `web/README.md` plus a generated room picker |
| `/tools/send`, `/tools/receive`, `/tools/serial` | `web/*.html`, importing `/src/*.mjs` and `/tools/common.mjs` |
| `/vectors/` | generated, downloads `/vectors/{valid,skip,reject}.json` |
| `/licence.txt` | `LICENSE` |
| `/404.html` | generated |

## Actual JS exports (`src/index.mjs`, browser safe)

`NAME`, and everything from `frame.mjs`, `map.mjs`, `clock.mjs`, `batcher.mjs`, `stats.mjs`, `playout.mjs`,
`receiver.mjs`, `osc.mjs`, `stream.mjs`, `signals.mjs`, `limit.mjs`, `midi-encode.mjs`:

`encode`, `decode`, `encodeStream`, `streamReader`, `samplesMap`, `eventsMap`, `validateMap`, `sampleBatcher`,
`eventSender`, `clockEstimator`, `nowUs`, `streamStats`, `samplePlayout`, `eventPlayout`, `createReceiver`, `oscMessage`,
`oscName`, `oscOut`, `SIGNALS`, `prng`, `parseLimits`, `limitsFor`, `channelLimit`, the MIDI helpers (`cc7`, `cc14`,
`cc14Unit`, `midi14`, `nrpn`, `pitchBend`, `pitchBendUnit`, `noteOn`, `noteOff`, `noteOnUnit`, `noteOffUnit`, `to7`,
`to14`, `toUnit`, `fromUnit`, `midiParser`, `midiSplitter`, `midiText`, `checkMessage`, `isSysex`, `sendable`,
`statusLength`), and the constants (frame types `SAMPLES EVENTS MAP MIDI HELLO PING PONG CLOCK REPORT`, formats
`F32 I16 I24`, event kinds `GATE TRIGGER NOTE_ON NOTE_OFF`, flags, sizes, `VERSION`). Node only, not exported:
`src/mcp4728.mjs`, `src/midi.mjs`. There is no `send()` or `receive()` function; the review's sketch of one is not an
API.

## Actual CLI tools and flags

| tool | flags |
| --- | --- |
| `tools/send.mjs` | `--to 127.0.0.1:9100 --rate 1000 --channels 4 --batch 10 --redundant [r] --loss pct --signals ramp,sine,square --gate --format f32\|i16\|i24 --irregular --name test --stream id --seconds 0 --seed 1 --quiet --json` |
| `tools/receive.mjs` | `--port 9100 --delay 20 --mode hold\|interpolate --event-late 10 --osc host:port --osc-rate 200 --osc-steady Hz --seconds 0 --json file --quiet --mcp4728 [...] --mcp4728-cmd path --midi dev --midi-cmd cmd --midi-format raw\|text --midi-map ... --midi-rate 500 --midi-note 60 --midi-channel 1 --midi-stream name\|id --midi-sysex --limit ch:lo..hi[@slew]` |
| `tools/measure.mjs` | `--seconds 20 --rate 1000 --channels 4 --batch 10 --redundant [r] --loss 0 --delay 20 --format f32 --gate` |
| `tools/bridge.mjs` | `--port 8090 --to 127.0.0.1:9100 --host 127.0.0.1` |
| `web/serve.mjs` | `--port 8091 --host 127.0.0.1` |

## Actual downloads

`/c/voltergeist.h` (50 kB), `/pico/voltergeist-rx.uf2` (601 kB; the Pico README's table says 600,064 bytes, the file
on disk is 600,576 since the 1200 baud reboot was added), four `.vcvplugin` files (version 2.0.0, which is VCV's
required major, not a release number), three vector JSON files. Each listed with its SHA-256 on its page.

## Stale assumptions in the review, checked

| the review says | found |
| --- | --- |
| remove "source on request" language if present | **not present** anywhere in the repository's Markdown or the site source |
| a private npm manifest | **true**: `"private": true`; no package is published. The rewrite says "clone the repository" and advertises no package |
| no unified CLI entry point | **true**: four separate scripts, no `bin`, no `--help` |
| sections Start, Why, Spec, Hardware, Pico, C, Tools, Vectors | **all exist**; there is also `/vcv/` |
| "Phone to browser" recipe | the send page runs in a phone browser, but **no phone run is recorded**; not offered as a verified recipe |
| "Browser to VCV Rack: installable compatible plugin" | the plugin exists, **receives UDP only**: a browser cannot send UDP, so browser to VCV needs `tools/bridge.mjs` or the MIDI path. Not offered as a verified recipe |
| "One source to sound and visuals" | fan-out to several receivers is not validated (clock ping answers collide); planned |
| QR codes, a routing panel, faders and an XY pad in the sender | absent; the sender has test signals and MIDI input |
| a hypothetical `send()` / `receive()` API | absent; see the exports above |
| the waveform and relay statistics demo | present on the home page, and it is networked (through the relay), not a local simulation |

## Not verified here

- The C tests, the Pico firmware build and host test, and the VCV tests run only in containers; their numbers are the
  READMEs', not re-run today.
- The Pi measurements (UDP, MCP4728 process rate) and the Pico on Chrome measurement were not repeated today.
- Nothing has been tried in Ableton Live, Max, Pure Data, TouchDesigner or VCV Rack on macOS.
- Phones: no run recorded.

## Found while checking (not in the review)

- The task brief said the laptop to Pi run was "measured: 0 lost, in README". The README held commands only; the
  measurement was made today and is now in `notebook/measurements.md`.
- `node --test` as the README gave it failed on every machine without a Pico (1 of 262), because it ran
  `firmware/pico/pi-test.mjs`. `npm test` now runs `test/*.test.mjs` only.
- The Pico README gives the `.uf2` as 600,064 bytes; the file served is 600,576 (rebuilt with the 1200 baud reboot).
- Counts move while the spec work runs: vectors went from 123 to 130 (reject 83 to 90) and tests from 261 to 296 during
  the day. The public pages give the test count with its date and no vector count.
