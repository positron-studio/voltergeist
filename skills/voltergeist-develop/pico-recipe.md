# Pico 2 W cable receiver: the recipe

Moved verbatim from `firmware/pico/recipe.md` on 2026-12-07; paths in it are relative to `firmware/pico/`. Below this line it is unchanged.

---

# Chrome to a Pico 2 W on a USB cable

**Outcome:** a browser page sends frames over a USB cable to a Raspberry Pi Pico 2 W, which plays them out on its own
clock and writes four channels to an MCP4728 DAC, with four gate outputs. No network, no Pi.

**State:** the firmware runs on a real Pico 2 W. Measured 2026-12-06 from Chrome on the studio Mac: 887 frames,
**0 lost, 0 late**, round trip **0.59 ms**. **No DAC has been wired yet**, so the Pico reports `i2c=error` and no voltage
has been measured (`README.md`). Experimental: the website does not offer this.

## Prerequisites

- A Raspberry Pi Pico 2 W (RP2350) and a USB cable.
- Chrome or Edge on a desktop (Web Serial). Tested: Chrome on macOS.
- For voltages: an MCP4728 breakout (Electrokit EKM016 or Adafruit 4470) and four wires. Not yet tested.

## Setup

1. Build the firmware (`README.md`, Build): it lands in `build/voltergeist-rx.uf2`.
2. Hold BOOTSEL on the Pico and plug it in; a drive called `RP2350` appears. Copy the `.uf2` onto it. The Pico
   reboots and its LED blinks once a second.
3. Wire the DAC if you have one: `../../hardware/README.md` has the table (3V3, GND, GP4 to SDA, GP5 to SCL).
4. From the clone, `node web/serve.mjs`, open http://127.0.0.1:8091/web/serial.html in Chrome, press **Connect Pico**
   and pick "voltergeist receiver".
5. Leave Source on **test signal** and press **Start**.

## Expected result

Within a second the round trip shows (well under 1 ms), the Reports table shows a row with lost 0 and late 0, and the
LED stays on. With no DAC the Pico panel shows `I2C error`; with a DAC answering at 0x60 it should show `I2C ok` and
DAC writes climbing (not yet seen on hardware).

## Troubleshooting

- **No port to pick:** the firmware is not running, or the page is not in Chrome or Edge. `?any` on the page's address
  lists every serial port.
- **`I2C error` with a board wired:** the board is not answering at 0x60. Check the four wires and that it is on 3.3 V.
- **Everything arrives late:** the tab is in the background. Keep it in front.

## Limitations

- The outputs give 0 to 3.3 V. Eurorack levels need an op-amp stage, not yet built.
- Firmware delay is fixed at 20 ms; the page adds its own on top (40 ms by default).
- No versioned firmware release: the download is the current build.

## Source

This folder (firmware, host test, build in a container), `../../web/serial.html`.
