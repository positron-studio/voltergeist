# Changelog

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
