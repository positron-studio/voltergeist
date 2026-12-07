# Pico 2 W cable receiver (experimental)

Firmware for a Raspberry Pi Pico 2 W that takes voltergeist frames over a USB cable from `web/serial.html`, plays them
out on its own clock and writes four channels to an MCP4728 DAC, with four gate outputs. It runs on a real Pico 2 W
(0 lost, 0 late over USB, 2026-12-06); **no DAC has been wired yet**, so no voltage has been measured. Not on the
website.

Build it in a container, never on the host: `sh firmware/pico/build.sh`. What the firmware does, the files, the page,
flashing, wiring, the tests and the measurements: `.claude/skills/voltergeist-develop/pico.md`, and the step by step
recipe in `.claude/skills/voltergeist-develop/pico-recipe.md`.
