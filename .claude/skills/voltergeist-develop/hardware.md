# Hardware: the detail

Moved verbatim from `hardware/README.md` on 2026-12-07; paths in it are relative to `hardware/`. Below this line it is unchanged.

---

# Hardware

What turns voltergeist samples into voltages, and what has been tried. Short version: the Pico 2 W firmware runs on a
real Pico and receives frames over USB with nothing lost, but **no DAC has been wired to anything yet**, so no voltage
has been measured. Everything else on this page is a plan with its wiring written down.

## Built and run

| build | state | where |
| --- | --- | --- |
| Pico 2 W cable receiver (`firmware/pico/`) | firmware flashed and run on a real Pico 2 W: 0 lost, 0 late over USB from a Pi 4 and from Chrome; I2C writes fail as expected with no board attached | `firmware/pico/README.md`, recipe `firmware/pico/recipe.md` |
| `tools/receive.mjs --mcp4728` on a Pi 4 | runs; about 236 `i2ctransfer` writes a second with no chip attached | `notebook/measurements.md` |
| VCV Rack module (software voltages) | tested on Linux | `plugins/vcv/README.md` |

## The MCP4728 board

A 4 channel 12 bit DAC on I2C (Microchip MCP4728): 4,096 steps, about 0.8 mV each over 0 to 3.3 V. The breakouts used
are the Electrokit EKM016 (ordered 2026-12-06, not yet wired) and the Adafruit 4470; both have the same pins.

Their outputs give 0 V up to the reference (3.3 V with `ref=vdd`). Eurorack levels (0 to 10 V, or ±5 V) need an op-amp
stage after the DAC; none has been built. Stay on the 3.3 V supply: on 5 V the board's I2C pull-ups may put 5 V on the
Pi's or Pico's pins, which they do not tolerate. A software clamp (`--limit`, or a map's `clamp`) is not an electrical
protection.

### Wiring to a Pico 2 W

Written before the board arrived; not yet wired.

| Pico 2 W pin | signal | board pin |
| --- | --- | --- |
| 36, 3V3 OUT | 3.3 V supply, and the full scale with the VDD reference | VCC |
| 38 (or any GND) | ground | GND |
| 6, GP4 | I2C0 SDA | SDA |
| 7, GP5 | I2C0 SCL | SCL |
| 21, 22, 24, 25: GP16 to GP19 | gates for EVENTS channels 0 to 3, 3.3 V logic | (not on the board) |

LDAC and RDY stay unconnected: the firmware writes with UDAC 0, which updates each output by itself.

### Wiring to a Raspberry Pi

Written before the board arrived; not yet wired.

| Pi header pin | board pin | note |
| --- | --- | --- |
| 1, 3V3 | VCC | the supply, and with `ref=vdd` the full scale (0 to 3.3 V) |
| 3, SDA (GPIO 2) | SDA | |
| 5, SCL (GPIO 3) | SCL | |
| 6, GND | GND | |
| a free GPIO, optional | LDAC | not needed: the kit writes Multi-Write with UDAC 0 |
| none | RDY | busy only during an EEPROM write, which the kit never does |

The Qwiic connector carries the same four wires. Enable I2C (`sudo raspi-config`, Interface Options, I2C), install
`i2c-tools`, check the chip answers with `/usr/sbin/i2cdetect -y 1` (a `60` in the grid), then:

```sh
node tools/receive.mjs --port 9100 --delay 20 --mcp4728 bus=1,addr=0x60,ref=vdd,channels=0-3
```

The flags: `node tools/receive.mjs --help`, and `docs/cli.md`.

## Research

Ready made DC coupled interfaces (Expert Sleepers NTX-8CV, FH-2), a 16 channel LTC2668 board drawn but not built, ADCs
for the sending end, prices and a station per synth: `notebook/hardware-research.md`.
