# Into VCV Rack with the voltergeist module

**Outcome:** a voltergeist stream arrives in VCV Rack 2 as up to 8 CV outputs, a polyphonic cable and gates, played
out on the sender's clock inside Rack's engine. No MIDI in between.

**State:** tested on Linux: 1,224 unit checks, stress runs under sanitizers, and VCV Rack Free 2.6.6 for Linux headless
(`plugins/vcv/README.md`). **Not yet run in Rack on macOS or Windows**, although builds for both are offered.

## Prerequisites

- VCV Rack 2 (tested: Rack Free 2.6.6 on Linux).
- The plugin for your machine from https://voltergeist.positron.studio/vcv/.
- A sender: `tools/send.mjs` from a clone, with Node 22 or newer.

## Setup

1. Put the `.vcvplugin` in Rack's user plugins folder (for example `~/Library/Application Support/Rack2/plugins-mac-arm64/`
   on an Apple silicon Mac). If it came by a browser on a Mac: `xattr -d com.apple.quarantine <file>`.
2. Restart Rack, right-click the rack, search "Voltergeist", add it. The display reads `9100  no stream`.
3. From the same or another machine: `node tools/send.mjs --to <Rack's address>:9100 --gate`.

## Expected result

Within a second the CLOCK light comes on, LINK goes green, CV 1 to 4 carry the test signal (0 to 1 V), and GATES
toggles every 250 ms.

## Troubleshooting

- **The module does not appear:** Rack's `log.txt` in the Rack2 folder says why.
- **`no stream`:** UDP 9100 is not reaching Rack. On a Mac, allow Rack to accept incoming connections when asked.
- **LINK yellow:** samples arrive late. Raise DELAY on the panel.

## Limitations

- UDP only. A browser cannot send UDP: from the browser pages, use `tools/relay.mjs` between a relay room and Rack
  (`docs/examples/vcv-browser.md`), `tools/bridge.mjs` to a UDP port, or the MIDI path (`docs/examples/live.md`).
- The plugin version (2.1.0) starts with 2 because VCV requires its own major version; it is not a release number.

## Source

`plugins/vcv/` (module, tests, container build), `c/voltergeist.h`.
