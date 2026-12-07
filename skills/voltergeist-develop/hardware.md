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
| `firmware/linux/vgrx` on a Pi 4 (the Pi path) | runs; 1,000 Multi-Writes a second at 2.9 % of one core, no chip attached | "The Pi receiver in C" below |
| `tools/receive.mjs --mcp4728` on a Pi 4 | runs; about 213 to 236 `i2ctransfer` writes a second with no chip attached | `notebook/measurements.md` |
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
cd firmware/linux && make
./vgrx --port 9100 --delay 20 --rate 1000 --mcp4728 bus=1,addr=0x60,ref=vdd,channels=0-3
```

`node tools/receive.mjs` takes the same `--mcp4728` options and still works, at about a fifth of the rate.

### The Pi receiver in C

`firmware/linux/vgrx.c` (with `Makefile` and `test.mjs`), added 2026-12-07:

- UDP in, PING answered with PONG, CLOCK applied, a REPORT back to each stream's sender once a second.
- Playout through `c/trace-rx.h`, the receiver the 38 traces run through, at `--delay` ms.
- One Multi-Write per update through the `I2C_RDWR` ioctl on `/dev/i2c-N`, at most `--rate` a second (default 1000),
  only when a code changed. A failed write is retried on the next update.
- Codes as `dacCode` in `src/mcp4728.mjs`. Events are drained and counted; the Pi has no gate pins here.
- A status line once a second: lost, late, writes a second, I2C errors.
- `--i2c-dry` opens no device; `--i2c-log` writes each Multi-Write as hex, for the test.
- Everything is static; nothing is allocated after start.

`trace-rx.h` remembered seqs in a list of 8,192 that it scanned per sample and stopped filling when full. It is now
one bit per seq over the 65,536 window, so a receiver that runs for hours keeps dropping repeats. The 38 traces and
both sabotage builds read the same after the change (RUN 2026-12-07).

`test.mjs` (RUN 2026-12-07, in `vgr-build` plain and under ASan plus UBSan, and on the Pi plain and under UBSan):

- `send --gate` for 8 s over 127.0.0.1: 0 lost, every write a 4 channel Multi-Write, the off channel always 0, the
  square only 0 and 4095, the sine 0 to 4095, about 980 writes a second.
- Late is 0 unless the process itself stalled (a busy Docker VM made up to 121 late with 11 tick overruns; on the Pi 0).
- Four known values on four ranges give `0 2048 1024 4095`, the codes `multiWrite(dacCode(...))` gives.
- `send --loss 5` shows as lost 220.
- Sabotage, `make sabotage` (codes truncated, not rounded): the known-values check fails with `0 2047 1023 4095`.

On the Pi 4 (2026-12-07), `send --gate` from an M2 Mac on the LAN for 34 s, 1 kHz, 4 channels, no chip at 0x60, so
every write NACKs (`Input/output error`). CPU is the process and its reaped children, from `/proc`, over 30 s:

| receiver | I2C writes a second | CPU of one core | lost | late of 34,003 |
| --- | --- | --- | --- | --- |
| `vgrx --rate 1000` | 1,000 | 2.9 % | 0 | 141 |
| `receive.mjs --mcp4728 ...,rate=1000` | 213 (`i2ctransfer` processes) | 125.7 % | 0 | 122 |

The late samples came from the Mac and the network: `vgrx` counted 0 tick overruns, and a loopback run on the Pi had
0 late. What is still untested: a real MCP4728 answering, and its voltages.

The flags: `node tools/receive.mjs --help`, and `docs/cli.md`.

## Research

Ready made DC coupled interfaces (Expert Sleepers NTX-8CV, FH-2), a 16 channel LTC2668 board drawn but not built, ADCs
for the sending end, prices and a station per synth: `notebook/hardware-research.md`.
