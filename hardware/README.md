# Hardware (experimental)

What turns voltergeist samples into voltages. **No DAC has been wired to anything yet**, so no voltage has been
measured. The Pico 2 W firmware (`firmware/pico/`) runs on a real Pico and receives frames over USB with nothing lost,
and `tools/receive.mjs --mcp4728` drives an MCP4728 from a Raspberry Pi through `i2ctransfer`. Not on the website.

The MCP4728 board, its wiring to a Pico 2 W and to a Raspberry Pi, and the I2C setup:
`.claude/skills/voltergeist-develop/hardware.md`. Research (ready made interfaces, the unbuilt LTC2668 board in
`ltc2668/`, prices): `notebook/hardware-research.md`.

A software clamp (`--limit`, or a map's `clamp`) is not an electrical protection. Stay on 3.3 V: on 5 V the boards'
pull-ups may put 5 V on the Pi's or Pico's pins.
