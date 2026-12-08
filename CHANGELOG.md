# Changelog

## 0.3.0

New features, no protocol change.

- `relayRoom()`: the routing of a relay room for anyone writing a relay (sender to receivers, answers to the stream's
  owner so the clock stays end to end, the clash rule of PROTOCOL.md 2). Its first user is the keyed relay of the v2in
  CV test.
- Several receivers on a LAN: `send --to <multicast group>` and `receive --group <group>`. The sender keeps a clock
  estimate per receiver, sends each its own CLOCK (PROTOCOL.md 6.5) and prints a line per receiver. Tested with two
  receivers in containers.
- The Send and Receive pages can go peer to peer: `?carrier=webrtc` on both. The relay room carries the handshake, then
  frames go over an unordered WebRTC data channel with no retransmits, and events go twice, as on UDP. If the channel
  does not open the pages stay on the relay. `web/rtc.mjs`; `node web/check.mjs --only webrtc`.

## 0.2.0

The protocol gains one rule (MAP nesting), so this is a minor version.

- `encode` throws instead of writing a frame a reader rejects (NaN or infinite values or clock, decreasing offsets, a
  bad map), as the C encoder refuses. Such a frame used to be sent and then dropped at the receiver, where it read as
  loss. The check decodes the frame just written: about 0.45 us a frame.
- The protocol limits a MAP's JSON to 32 levels of nesting (PROTOCOL.md 4.3); JS now rejects deeper as `json`, as C
  did. Vectors `map-depth-32` (valid) and `map-depth-33` (reject) pin it in both.
- The skills and README say `npx voltergeist <tool>` first; the README has a Get it table (npm, the browser through
  jsDelivr `+esm`, the C header from the GitHub release).

## 0.1.0

The first published version. The protocol is a draft (PROTOCOL.md, v1): until 1.0 a minor version may change it.

- The protocol: samples, events, maps and MIDI frames on a shared clock, over UDP, WebSocket or a byte stream.
- The JS library for Node 22 and the browser, with no dependencies: `import { ... } from 'voltergeist'`.
- Node-only parts: `voltergeist/midi` (MIDI out) and `voltergeist/mcp4728` (the DAC on a Raspberry Pi).
- The command line tools: `npx voltergeist send | receive | measure | bridge | relay`.
- The browser send and receive pages, served offline by `voltergeist bridge`.
- `c/voltergeist.h`, the C core, and the test files in `vectors/` for anyone implementing the protocol.

Tested before release, 2026-12-07:

- VCV Rack 2.6.6 on macOS (Apple silicon) and on Linux: RX and TX, 0 lost.
- OSC out into oscdump and Pure Data (Linux), Max 9.2.1 and TouchDesigner 2025 (macOS).
- MIDI out into a virtual ALSA port on a Pi 4, and into Ableton Live 11 over IAC, with 14 bit CC read at all 16,384 steps.
- The Pi DAC receiver in C, `firmware/linux/vgrx`: 1,000 writes a second on 2.9 % of a core. No DAC wired yet.
- `receive --midi-rate` now defaults to 100 pairs a second per output: at 500, Live over IAC lost note offs.
