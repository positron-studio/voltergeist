# Changelog

## 0.1.0

The first published version. The protocol is a draft (PROTOCOL.md, v1): until 1.0 a minor version may change it.

- The protocol: samples, events, maps and MIDI frames on a shared clock, over UDP, WebSocket or a byte stream.
- The JS library for Node 22 and the browser, with no dependencies: `import { ... } from 'voltergeist'`.
- Node-only parts: `voltergeist/midi` (MIDI out) and `voltergeist/mcp4728` (the DAC on a Raspberry Pi).
- The command line tools: `npx voltergeist send | receive | measure | bridge | relay`.
- The browser send and receive pages, served offline by `voltergeist bridge`.
- `c/voltergeist.h`, the C core, and the test files in `vectors/` for anyone implementing the protocol.
