# Tools

Three pages that run in the browser, with nothing to install. Each one is a real connection, not a simulation.

| page | what it does | needs |
| --- | --- | --- |
| `send.html` | sends a test signal (four channels at 1 kHz) or a **MIDI input** (CCs, 14 bit CC pairs, pitch bend, notes) as voltergeist frames | any current browser; Chrome or Edge for MIDI input |
| `receive.html` | plays frames out a fixed delay after their clock, shows each channel, and sends them to a **MIDI output** | any current browser; Chrome or Edge for MIDI output |
| `serial.html` | sends frames over a USB cable to a Pico 2 W running the voltergeist firmware, from a test signal or a relay room | Chrome or Edge on a desktop (Web Serial) |

## How the pages connect

On this website, send and receive join **positron's relay**, a WebSocket room on Cloudflare at `wss://ws.positron.studio`.
The links on this page put both in the same room, picked at random for you. Frames leave your browser, go through the
relay and come back; every page in the room gets every frame. Anybody who knows the room's name can join it.

From a clone of the repository, `node web/serve.mjs` serves the pages at `http://127.0.0.1:8091/web/` and relays
between pages on that machine with no internet; with no `relay` parameter the pages meet there in the room `local`.

| parameter | page | meaning |
| --- | --- | --- |
| `relay` | send, receive | a relay base URL (`wss://ws.positron.studio`), or a full `ws://host:port/ws` |
| `room` | send, receive | the relay room; both pages must use the same one |
| `delay` | receive | playout delay in ms; default 20, or 80 over a relay |
| `cap` | receive | max MIDI values a second per channel, default 500 |
| `mode` | receive | `hold` (default) or `interpolate` across a lost sample |
| `source=midi` | send | start with the MIDI input chosen |
| `start` | send | start sending on load |

## What to watch

- **received, lost, late** on the receive page. *late* counts samples that arrived after their play time and were
  not played. If it climbs, raise `delay`: it must be above *age p95* and *age max*.
- **One receive page per room.** Every receive page answers the sender's clock pings, so a second one would mix its
  answers into the first one's clock. Several receivers on one stream are not supported yet.
- **MIDI needs a secure page**: https, or `http://127.0.0.1`. Chrome asks once for permission; if it is refused the
  page says so in its MIDI cell. An output named Circuit is never listed.
- **Keep the tab in front.** A background tab's timers slow to about once a second and every frame arrives late.

## Recipes

- [Browser to browser through the relay](../docs/examples/relay.md)
- [Out to Ableton Live through Web MIDI](../docs/examples/live.md) (not yet tested in Live)
- [Chrome to a Pico on a USB cable](../docs/examples/pico.md)
- The send page into the UDP tools through `tools/bridge.mjs`: [Develop](../docs/develop.md#across-the-internet)
- [VCV Rack and the browser](../docs/examples/vcv-browser.md) through `tools/relay.mjs`, UDP and a relay room both ways

How these pages were used between the studio's machines: [studio setup](../notebook/studio-setup.md) in the notebook.

## Checking the pages

`node web/check.mjs` drives both pages in headless Chrome (muted, a temp profile it deletes) and checks the bytes
they produce, with no MIDI port: both pages through `web/serve.mjs`, the send page through `tools/bridge.mjs` to a
UDP socket, and both pages through the Cloudflare relay in a random room for a few seconds. `--only local`,
`--only bridge` or `--only relay` runs one of them, and `--delay <ms>` sets the relay run's delay.
`node firmware/pico/check-page.mjs` does the same for `serial.html` with a fake serial port.

`../src/midi-encode.mjs` holds the MIDI encoders and the input parser. `src/midi.mjs` imports Node modules, so a browser
cannot load it.
