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

Needs Node 22 or newer. Nothing to install: `npx` fetches the package from npm.

```sh
npx voltergeist receive --port 9100 --delay 20          # terminal 1
npx voltergeist send --to 127.0.0.1:9100 --gate         # terminal 2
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

## Get it

| part | how |
| --- | --- |
| command line tools | `npx voltergeist <tool>`, nothing to install ([CLI](docs/cli.md)) |
| JS library, Node | `npm install voltergeist`, then `import { ... } from 'voltergeist'` ([JS](docs/js.md)) |
| JS library, browser | `import { ... } from 'https://cdn.jsdelivr.net/npm/voltergeist@0.1.0/+esm'`, one bundled file ([JS](docs/js.md)) |
| C | copy one header into your project, attached to every [release](https://github.com/positron-studio/voltergeist/releases): `curl -LO https://github.com/positron-studio/voltergeist/releases/download/v0.1.0/voltergeist.h` ([C](c/README.md)) |
| VCV Rack plugin | a download per platform on https://voltergeist.positron.studio/vcv/ |
| agent skills | `npx skills add positron-studio/voltergeist` |

## Status

What was run, and where. Dates are 2026-12-07 unless given.

| part | tested |
| --- | --- |
| protocol | draft v1, may change; golden vectors in `vectors/` |
| JS library and tools | `npm test`: 379 pass |
| C header | 9,201 checks and 39 behavioural traces, in a container ([c/README.md](c/README.md)) |
| browser pages | headless Chrome through the relay (`node web/check.mjs`) |
| VCV Rack plugin | Linux in containers; VCV Rack 2.6.6 on macOS (Apple silicon): 0 lost. Not run on Windows ([plugins/vcv/README.md](plugins/vcv/README.md)) |
| OSC out | oscdump and Pure Data on Linux (`node test/e2e/osc.mjs`); Max 9.2.1 and TouchDesigner 2025.33500 on macOS |
| MIDI out | a virtual ALSA port on a Pi 4 (`node test/e2e/midi.mjs`); Ableton Live 11 over IAC: every note played, a knob mapped Absolute (14-bit) reads all 16,384 steps. No hardware device yet |
| Pi DAC receiver | `firmware/linux/vgrx`, in C: 1,000 writes a second on 2.9 % of a Pi 4 core. No DAC wired yet ([hardware/README.md](hardware/README.md)) |
| Pico firmware | experimental: 0 lost over USB. No DAC wired yet ([firmware/pico/README.md](firmware/pico/README.md)) |
| real voltages | none measured yet: the DAC boards are on order |
| return CV (a synth's CV back to the network) | voltergeist TX in VCV Rack. No hardware input yet: the Pico plan is on the [hardware page](https://voltergeist.positron.studio/hardware/#return) |
| several receivers on one stream | UDP multicast on a LAN (`send --to <group>`, `receive --group`): two receivers in containers, 0 lost. A relay room still takes one receiver |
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
