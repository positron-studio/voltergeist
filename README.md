# voltergeist

**Patch across machines.** voltergeist streams timestamped control signals and musical events between software,
instruments and electronics: a knob, an LFO or a gate on one machine arrives on another as a steady signal, played out a
fixed delay after it was made, so the network's jitter does not reach the output.

It is an open wire format (`SPEC.md`), a JavaScript library for Node and the browser with no dependencies (`src/`),
command line tools (`tools/`), browser pages (`web/`), a C99 header (`c/`), a VCV Rack module and Pico firmware.
Draft v1, MIT licensed, not production software.

Website: https://voltergeist.positron.studio/

## Quickstart: two terminals, one machine

Needs Node 22 or newer and git. Nothing to install: there is no npm package, the tools run from the clone.

```sh
git clone https://github.com/positron-studio/voltergeist
cd voltergeist
```

Terminal 1, the receiver:

```sh
node tools/receive.mjs --port 9100 --delay 20
```

Terminal 2, the sender (a ramp, a sine and a square on 4 channels at 1 kHz, and a gate):

```sh
node tools/send.mjs --to 127.0.0.1:9100 --gate
```

Within a second the receiver prints a line per stream, once a second, with nothing lost and nothing late:

```text
receive: udp 0.0.0.0:9100, delay 20 ms, hold
127.0.0.1:57117 stream 40565 test (samples): 166 frames, 1660 received, 0 lost, 0 recovered, 0 late, 0 fired late, jitter 0.52 ms, offset -0.004 ms (clock), ok 0.648 0.100 1.000 0.648
127.0.0.1:57117 stream 40566 test (events): 14 frames, 7 received, 0 lost, 0 recovered, 0 late, 0 fired late, jitter 3.16 ms, offset -0.004 ms (clock), kind 1 1.000
```

and the sender prints what the receiver reports back:

```text
send: 218 frames (0 dropped by --loss), 2000 samples, clock -0.002 ms rtt 0.287, report lost 0 (0.0 % now), recovered 0, late 0, jitter 0.52 ms
```

The four numbers at the end of the samples line are the channels' current values. The stream ids are random each run.
Stop either side with Ctrl+C. Run on 2026-12-06 on macOS with Node 25.9.

Next: the same receiver on another machine (`--to <its address>:9100`), out to OSC with `--osc 127.0.0.1:9000`, or your
own sender in 25 lines (`docs/minimal-send.mjs`). The library and every flag: `docs/develop.md`.

## Try it without installing anything

The live demo at https://voltergeist.positron.studio/tools/#live runs a sender and a receiver in one tab, connected through positron's public relay
(`wss://ws.positron.studio`, a WebSocket room on Cloudflare). The browser pages that send a test signal or MIDI input and
receive into a MIDI output are at https://voltergeist.positron.studio/tools/.

## Recipes

Each one says what was tested and what was not: `docs/examples.md`.

- Browser to browser through the relay (tested).
- Laptop to a Raspberry Pi over UDP (measured: 0 lost).
- Chrome to a Pico 2 W on a USB cable (measured: 0 lost, 0.59 ms round trip; no DAC attached yet).
- Into VCV Rack with the voltergeist module (tested on Linux; not yet run on macOS).
- Out to Ableton Live through Web MIDI (built; not yet tested in Live).

## Status

| part | state | evidence |
| --- | --- | --- |
| wire format | draft v1, may change | `SPEC.md`, golden vectors in `vectors/` |
| JS library and tools | implemented, tested | `npm test`: all pass (296 tests on 2026-12-06) |
| browser pages, via relay | implemented, tested in headless Chrome | `node web/check.mjs`: 52 checks, real traffic through the relay |
| C99 header | implemented, tested | 8,300 checks in a container (`c/README.md`) |
| VCV Rack module | tested on Linux | 1,224 unit checks, stress runs, Rack 2.6.6 headless (`plugins/vcv/README.md`); not run on macOS or Windows |
| Pico 2 W firmware | runs on a real Pico, no DAC yet | 0 lost over USB from a Pi and from Chrome (`firmware/pico/README.md`) |
| MCP4728 DAC on a Pi | code tested, never wired | `hardware/README.md` |
| OSC and MIDI out of `receive` | implemented, unit tested | no run into Max, Pd, a DAW or a device recorded |
| several receivers on one stream | not supported | every receiver answers the clock pings, so one per room |
| authentication | none | run on a trusted network, or in a relay room nobody else knows |
| npm package, releases | none | clone the repository |

Measurement diaries, studio notes and hardware research: `notebook/README.md`.

## Layout

| path | what |
| --- | --- |
| `SPEC.md` | the wire format, draft v1 |
| `vectors/` | golden frames any implementation checks itself against |
| `src/` | the JS library; `index.mjs` exports the browser safe part |
| `tools/` | `send.mjs`, `receive.mjs`, `measure.mjs`, `bridge.mjs` |
| `web/` | the browser pages: send, receive, Pico cable |
| `c/` | the C99 core, one header |
| `plugins/vcv/` | the VCV Rack module |
| `firmware/pico/` | the Pico 2 W cable receiver |
| `hardware/` | DAC wiring and reference hardware |
| `docs/` | develop, examples, the minimal sender |
| `notebook/` | measurements, studio setup, research |
| `test/` | `npm test` |

The website is built from these files: `node build.mjs && node site-src/check.mjs`.

## Licence

MIT, see `LICENSE`.
