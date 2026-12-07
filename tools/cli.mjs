#!/usr/bin/env node
// voltergeist <tool> [flags]: runs tools/<tool>.mjs with the flags. voltergeist --help lists the tools,
// voltergeist <tool> --help prints that tool's flags and defaults.
import { fileURLToPath } from 'node:url';

const TOOLS = {
  send: 'UDP sender of test signals; pings the receiver for the clock and prints its REPORTs',
  receive: 'UDP receiver: plays every stream out a fixed delay after its clock, prints, drives OSC, MIDI or a DAC',
  measure: 'one loopback run of send and receive, then loss, delay and jitter',
  bridge: 'WebSocket in, UDP out, for a browser page; also serves the pages',
  relay: 'a UDP port and a relay room, both ways',
};
const [tool, ...rest] = process.argv.slice(2);
if (!tool || tool === '--help' || tool === '-h' || !(tool in TOOLS)) {
  if (tool && !tool.startsWith('-')) console.error(`voltergeist: no tool called ${tool}\n`);
  console.log('usage: voltergeist <tool> [flags]    (voltergeist <tool> --help for its flags)\n');
  for (const [k, v] of Object.entries(TOOLS)) console.log(`  ${k.padEnd(8)} ${v}`);
  process.exit(tool && !(tool in TOOLS) && !tool.startsWith('-') ? 2 : 0);
}
const script = fileURLToPath(new URL(`./${tool}.mjs`, import.meta.url));
process.argv = [process.argv[0], script, ...rest];
await import(script);
