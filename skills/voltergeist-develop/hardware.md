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
| `firmware/linux/vgrx --gp8413` (two GP8413 boards, 0 to 10 V) | runs on a Pi 4 with no board attached; boards ordered 2026-12-07 | "The GP8413 boards" below |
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
- Playout through `c/trace-rx.h`, the receiver the 39 traces run through, at `--delay` ms.
- One Multi-Write per update through the `I2C_RDWR` ioctl on `/dev/i2c-N`, at most `--rate` a second (default 1000),
  only when a code changed. A failed write is retried on the next update.
- Codes as `dacCode` in `src/mcp4728.mjs`. Events are drained and counted; the Pi has no gate pins here.
- A status line once a second: lost, late, writes a second, I2C errors, and a stale stream with its fallbacks.
- Per channel fallbacks when the sender stops, and once on exit: "Fallbacks in vgrx" below.
- `--i2c-dry` opens no device; `--i2c-log` writes each Multi-Write as hex, for the test.
- Everything is static; nothing is allocated after start.

`trace-rx.h` remembered seqs in a list of 8,192 that it scanned per sample and stopped filling when full. It is now
one bit per seq over the 65,536 window, so a receiver that runs for hours keeps dropping repeats. The 39 traces and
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

## The GP8413 boards

Two DFRobot GP8413 boards (DFR1073) ordered 2026-12-07, for 0 to 10 V with no op-amp stage. Not arrived, not wired, no
voltage measured. The MCP4728 stays for bench tests.

The chip (DFRobot wiki for DFR1073):

- 2 channels, VOUT0 and VOUT1, 15 bit (0 to 32767).
- Range 0 to 5 V or 0 to 10 V, set by a register.
- Supply 3.3 to 5 V.
- I2C address 0x58 to 0x5F from three DIP switches A2 A1 A0 (the table in the library's `GP8413outputData.ino`).
- Board pins: `+`, `-`, `C` (SCL), `D` (SDA) on the I2C side. VOUT0, VOUT1, GND on the output side.

### The register protocol, as read

From `DFRobot/DFRobot_GP8XXX` at commit `0fcd909` (2025-09-17). The comment above `gp_code` in `vgrx.c` cites the
same lines.

| what | bytes after the address | source |
| --- | --- | --- |
| range 0 to 10 V | `01 11` | `.cpp:29` to `:30`, register `GP8XXX_CONFIG_CURRENT_REG >> 1` (`.h:61`) |
| range 0 to 5 V | `01 00` | `.cpp:23` to `:26` |
| VOUT0 | `02 lo hi` | `.cpp:66` to `:68` |
| VOUT1 | `04 lo hi` | `.cpp:70`, register `0x02 << 1` |
| both | `02 lo0 hi0 lo1 hi1` | `.cpp:72`, 4 bytes from 0x02 |

- The code is clamped to 0x7FFF (`.cpp:39` to `:40`) and shifted left by one (`.cpp:45`). 15 bit is the GP8413
  default (`.h:224`). Then it goes low byte first.
- `writeRegister` (`.cpp:76` to `:90`) is one plain I2C write: address, register, data.
- `store()` (`.cpp:92`) bit-bangs a sequence that saves the output in the chip. vgrx never sends it.
- The library only ever sends the same code twice in the 4 byte form. Two different codes in it is INFERRED from the
  layout. `write=each` sends the library's own two single channel writes instead, in case `pair` turns out wrong.

### The flag

`vgrx --gp8413 bus=1,addr=0x58,range=10,channels=0-1,write=pair,min=,max=,stream=`, once per board:

- `addr` defaults to the previous board's plus one, starting at 0x58. Only 0x58 to 0x5F is accepted.
- `channels` defaults to the next two source channels, so `--gp8413 addr=0x58 --gp8413 addr=0x59` gives 0-1 and 2-3.
  One channel feeds VOUT0 only.
- `range` is 10 (default) or 5. It is written before the board's first data write, and again after any failed write.
- A channel whose map `unit` is `"V"` gets its volts as they are, clamped to the range. That is VoltergeistRX's rule
  (`plugins/vcv/src/core/core.cpp`, `unitV`). vgrx reads the unit from the MAP JSON itself, since `vg_map_channel_t`
  has no unit field.
- Any other channel maps the map's min and max (or `min=` and `max=`) onto the full scale, rounded and clamped as
  `dacCode`. A `min=` or `max=` overrides the unit too.
- At most `--rate` updates a second. A board is written only when one of its codes changed.
- `--mcp4728` with `--gp8413` is refused: one kind of DAC a run.
- `--i2c-log` writes a GP8413 write as `<us> @58 02 00 40 ...`. MCP4728 lines are unchanged.
- The `vgrx done` line gains `ranges=` (range writes that succeeded) when a GP8413 is configured.

### Tests

`test.mjs` adds two runs. RUN 2026-12-07 in `vgr-build`, plain and under ASan plus UBSan, and on the Pi plain and
under UBSan:

- gp known: three boards. 0, 2.5, 5 and 10 V (unit V) on two 0 to 10 V boards. On a 0 to 5 V board with
  `write=each`, 2.5 V and an mV channel at its max. The log must be these bytes, written by hand from the library:
  `@58 01 11`, `@58 02 00 00 00 40`, `@59 01 11`, `@59 02 00 80 fe ff`, `@5a 01 00`, `@5a 02 00 80`, `@5a 04 fe ff`.
- gp stream: `send.mjs` into two boards for 8 s. 0 lost, one range write a board before its first code, about 980
  writes a second to 0x58. The ramp and sine span 0 to 3277 (1 V: `send.mjs` channels are unit V from 0 to 1).
  0x59's square is only 0 and 3277, its off channel always 0, written only on change.

Sabotage (`make sabotage-gp`), both caught:

- `vgrx-sabotage-shift` (code not shifted): `@58 02 00 00 00 20` against `00 40`, and the stream checks fail.
- `vgrx-sabotage-swap` (VOUT0 and VOUT1 swapped): `@58 02 00 40 00 00`, and the stream checks fail.

On the Pi 4 (2026-12-07), `send.mjs` from the M2 Mac for 10 s at 1 kHz into `--gp8413 addr=0x58 --gp8413 addr=0x59`,
with nothing at either address (`i2cdetect -y 1` showed only the OLED at 0x3c):

- 0 lost, 0 late, codes moving on 0x58.
- Every write NACKed (`Input/output error`), 2,000 a second: with no board, each update retries the range write on
  both boards.
- No other address was written.

Not tested: a board answering, the 0 to 10 V range taking effect, and `write=pair` with two different codes. Check
those first with a meter when the boards arrive. Two boards at 1,000 updates a second come close to the bus time at
100 kHz. The Pi here runs at 400 kHz.

## Fallbacks in vgrx

Added 2026-12-07 (PROTOCOL.md 6.3). Before, vgrx was built with fallback hold, and every output held for ever.

The flags, as `createReceiver` in `src/receiver.mjs`:

- `--fallback hold|rest|<value>`: every source channel. Default hold.
- `--fallback-ch <ch>=hold|rest|<value>[@<ms>]`: one source channel by index, 0 to 7, once per channel. `@<ms>`
  defaults to `--stale` and must be under `--forget`.
- `--stale <ms>`: default 3000.
- `--forget <ms>`: default 60000, must be over `--stale`.

Behaviour:

- A value is in the channel's unit: volts for unit V on a GP8413, else mapped from the map's min and max.
- `rest` is the map's `rest`. A channel whose map has none holds.
- The fallback goes through `tr_read` in `c/trace-rx.h` (`tr_config`: `fallback_kind`, `fallbacks`). So it takes the
  same clamp, slew and code mapping as a live sample. `c/trace-rx.h` was not changed.
- After `--forget` the stream is dropped and nothing writes. The DAC keeps the fallback code.
- On exit (SIGINT, SIGTERM or `--seconds`), each DAC written in this run gets its fallback codes in one write,
  clamped but not slewed. A hold channel keeps its code.
- With every fallback hold, nothing is written on exit and each output keeps its last code.
- A DAC never written in this run (no board answering) is not written on exit.
- The status line gains `stream <id> stale <s> s:` and, per channel, `ch0 to 0.25`, `ch1 hold`, `ch2 rest 1.5`,
  `ch3 hold (no rest)` or `ch4 waits 0.5 s`.
- The `vgrx done` line gains `exitwrites=`.

Tests (`test.mjs`, RUN 2026-12-07 in `vgr-build` plain and under ASan plus UBSan, and on the Pi plain and under UBSan):

- fb value: `send.mjs --seconds 3` into the MCP4728, with `--stale 1000 --fallback rest --fallback-ch 0=0.25
  --fallback-ch 1=hold --fallback-ch 2=0.75@500`. ch2 goes to 3071 about 482 ms after the last live write. ch0 goes
  to 1024 about 982 ms after. ch1 holds, and ch3 holds because `send.mjs`'s map has no rest. SIGTERM writes the same
  codes once more.
- fb rest: two GP8413 boards, a map with rest 1.5 V, 0 V, 2.5 (an mV channel on -5 to 5) and one channel without.
  With `--fallback rest --stale 600` the rest codes arrive about 580 ms after the last live write, then once more on
  SIGINT.
- fb hold: no fallback flags, `--stale 300 --forget 2000`. Nothing is written after the sender stops or at exit, and
  the status line reads `stale ... ch0 hold`.

Sabotage (`make sabotage-fb`), both caught:

- `vgrx-sabotage-fb-after` (`@<ms>` ignored): ch2 moves at 982 ms with ch0, so 2 writes after the stop, not 3.
- `vgrx-sabotage-fb-value` (value plus 0.1): codes 3481 and 1433 against 3071 and 1024.

On the Pi 4 with nothing at 0x58 or 0x59 (`--fallback 0 --fallback-ch 1=hold`, `send.mjs` on loopback for 3 s, then
SIGTERM):

- The status line read `stale 1.4 s: ch0 to 0, ch1 hold, ch2 to 0, ch3 to 0`.
- Every write NACKed, so no board was ever written and the exit wrote nothing (`exitwrites=0`).
- Only 0x58 and 0x59 were written.

Not tested: the exit write against a board that answers.

## Research

Ready made DC coupled interfaces (Expert Sleepers NTX-8CV, FH-2), a 16 channel LTC2668 board drawn but not built, ADCs
for the sending end, prices and a station per synth: `notebook/hardware-research.md`.
