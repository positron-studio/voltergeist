# VCV Rack and a browser, through the relay

**Outcome:** VCV TX plays out in the browser's receive page, or the browser's send page plays out in VCV RX. One
`tools/relay.mjs` on the Rack machine carries frames between UDP and a relay room, both ways.

**State:** the bridge is measured: on 2026-12-06, `tools/send.mjs` into one `tools/relay.mjs`, through positron's
relay, out of a second `tools/relay.mjs` into `tools/receive.mjs` over UDP: 11,896 samples, 0 lost, 24 late at a 120 ms
delay, round trip 59 ms, REPORTs back to the sender. The VCV modules are tested on Linux (`docs/examples/vcv.md`).
**Not yet run end to end with Rack, and not yet run in Rack on macOS or Windows.**

## Prerequisites

- VCV Rack 2 with the voltergeist plugin from https://voltergeist.positron.studio/vcv/ (VOLTERGEIST RX and TX).
- Node 22 or newer and a clone of the repository, on the Rack machine.
- A relay room: open https://voltergeist.positron.studio/tools/ and note the room it picked (`vg-...`), or pick a name
  of your own that nobody else knows.

## VCV TX into a browser

1. On the Rack machine: `node tools/relay.mjs --room <room> --port 9100`.
2. In Rack, add VOLTERGEIST TX, leave its destination at `127.0.0.1:9100`, and patch an LFO into CV 1.
3. Open the Receive link from the Tools page (it carries the room) on any device.

## A browser into VCV RX

1. In Rack, add VOLTERGEIST RX. It listens on UDP 9100.
2. On the Rack machine: `node tools/relay.mjs --room <room> --port 9101 --to 127.0.0.1:9100`.
3. Open the Send link from the Tools page (it carries the room) on any device and start it.

## Expected result

The relay prints its counts every 5 seconds (`udp in`, `to room`, `from room`, `udp out`). TX into a browser: the
receive page shows the LFO on channel 1, and TX shows `clk` once the page's PONGs come back. A browser into RX: RX's
CLOCK light comes on, LINK goes green and CV 1 to 4 carry the test signal.

## Troubleshooting

- **Nothing from the room:** the room name in the page's address and in `--room` must match exactly.
- **`udp in 0`:** TX's destination is not the relay's `--port`.
- **RX reads `no stream`:** the relay's `--to` is not RX's address and port.
- **Late samples:** raise the receiver's delay; a relay round trip adds tens of milliseconds.

## Limitations

- One receiver per room: every receiver answers the sender's clock pings.
- No authentication: anybody who knows the room's name can join it.

## Source

`tools/relay.mjs`, `plugins/vcv/`, `web/send.html`, `web/receive.html`.
