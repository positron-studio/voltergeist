# voltergeist

**Control voltage over the network.** voltergeist streams timestamped control signals and events between software,
instruments and electronics. A knob, an LFO or a gate on one machine arrives on another as a steady signal. It is played
out a fixed delay after it was made, so the network's jitter does not reach the output.

It is an open protocol (`PROTOCOL.md`), a JavaScript library for Node and the browser with no dependencies (`src/`),
command line tools (`tools/`), browser pages (`web/`), a C header (`c/`) and a VCV Rack plugin. Pico firmware and DAC
hardware are in the repository as experiments. Draft v1, MIT licensed, not production software.

Website: https://voltergeist.positron.studio/

Coding agents: the skills are in `skills/` (and `.claude/skills/` for Claude Code). Install them into any agent with `npx skills add positron-studio/voltergeist`. Prompts: https://voltergeist.positron.studio/skills/.

## Quickstart: two terminals, one machine

Needs Node 22 or newer. Nothing is published on npm. The tools run from the clone.

```sh
git clone https://github.com/positron-studio/voltergeist && cd voltergeist
node tools/receive.mjs --port 9100 --delay 20          # terminal 1
node tools/send.mjs --to 127.0.0.1:9100 --gate         # terminal 2
```

Within a second the receiver prints a line per stream with `0 lost` and `0 late`, and the sender prints the receiver's
reports.

- What the output means, every tool and its `--help`: [CLI](docs/cli.md).
- The library by example: [JS](docs/js.md).
- Recipes, each saying what was tested:
  - a Raspberry Pi in [CLI](docs/cli.md#a-raspberry-pi-as-the-receiver)
  - browser to browser and Ableton Live in [JS](docs/js.md#browser-pages)
  - VCV Rack in [plugins/vcv/README.md](plugins/vcv/README.md#patches-to-try)
- A live demo through a relay is on the website's home page.

## Status

| part | state |
| --- | --- |
| protocol | draft v1, may change; golden vectors in `vectors/` |
| JS library and tools | `npm test`: 371 pass (2026-12-07) |
| browser pages | tested in headless Chrome through the relay (`node web/check.mjs`) |
| C header | 8,892 checks and 38 behavioural traces, in a container ([c/README.md](c/README.md)) |
| VCV Rack plugin | tested on Linux; run in VCV Rack Free 2.6.6 on macOS (Apple silicon), 2026-12-07; not run on Windows ([plugins/vcv/README.md](plugins/vcv/README.md)) |
| OSC out | run into liblo oscdump and headless Pure Data in a Linux container (`node test/e2e/osc.mjs`), and into Max 9.2.1 and TouchDesigner 2025.33500 on macOS, 2026-12-07 |
| MIDI out | run into a virtual ALSA port on a Pi 4, read back with `aseqdump` (`node test/e2e/midi.mjs`, 2026-12-07); the ramp step back in 3 of 9 runs was the check misreading a wrap, now fixed. Run into Ableton Live 11 on a Mac over IAC (2026-12-07): every gate note played with `--midi-rate 100`; at the default 500 notes stuck in 5 of 6 runs. A Live knob mapped as Absolute (14-bit) read all 16,384 steps; plain Absolute gave 128. Hardware devices not run |
| Pi receiver for the DAC | `firmware/linux/vgrx`, a C program: 1,000 Multi-Writes a second at 2.9 % of a Pi 4 core, no DAC wired ([hardware/README.md](hardware/README.md)) |
| Pico firmware, DAC | experimental: 0 lost over USB, no DAC wired ([firmware/pico/README.md](firmware/pico/README.md), [hardware/README.md](hardware/README.md)) |
| several receivers on one stream | not supported: one receiver per relay room |
| authentication | none: a trusted network, or a relay room nobody else knows |

Measurements, studio notes and research: [notebook/README.md](notebook/README.md). Why a new protocol: [WHY.md](WHY.md).

## Layout

| path | what |
| --- | --- |
| `PROTOCOL.md` | the protocol, draft v1 |
| `vectors/` | golden frames any implementation checks itself against |
| `src/` | the JS library; `index.mjs` exports the browser safe part |
| `tools/` | send, receive, measure, bridge, relay, and `cli.mjs`, the `voltergeist` command |
| `web/` | the browser pages: send, receive, and the experimental Pico cable page |
| `c/` | the C core, one header |
| `plugins/vcv/` | the VCV Rack plugin |
| `firmware/pico/`, `hardware/` | experimental: the Pico 2 W receiver and DAC wiring |
| `docs/` | CLI, JS, the minimal sender and receiver |
| `notebook/` | measurements, studio setup, research |
| `skills/` | how agents use, implement and develop voltergeist, with the test and build detail (`.claude/skills/` links here) |

The website is built from these files: `node build.mjs && node site-src/check.mjs`. Licence: MIT, see `LICENSE`.
