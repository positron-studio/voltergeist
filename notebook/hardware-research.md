# Hardware research

Shopping research, comparisons and an unbuilt board, moved here from `hardware/README.md` on 2026-12-06 so that page can say what has been built. Unchanged below this paragraph, apart from the paths to the LTC2668 files.

What a voltergeist receiver can drive to turn samples into voltages on a synth, and what a sender can read knobs and CV
from. Gathered 2026-12-06 from two earlier plans, unchanged in substance:

- v2in `plans/plan-play-my-synth.md` sections 4, 4b and 5 (2026-11-16): the DAC choice, stations, power, the LTC2668
  build. Its files were in v2in's git-ignored `tmp/ltc2668/` and are copied to `../hardware/ltc2668/` here.
- positron `research/cv-over-network-2026-11.md`, "Hardware for a high-resolution control signal to CV" and "ADC
  options for the musicians' end" (2026-11-15).

Prices and specs were read from shop pages and manuals on those dates. Nothing here has been built or measured.

## The receiver: samples to volts

### First choice: Expert Sleepers NTX-8CV (ready made)

- 8 outputs, DC coupled, ±11 V maximum, factory calibrated. As USB audio a software ±1.0 is ±10 V (VCV Rack's
  convention, so 0.1 is +1 V). 4 HP, 36 mm deep. £179 with VAT, €172.25 without, $219.
- USB-C, High Speed USB 2.0, USB Audio 2.0 and MIDI class compliant: no driver on macOS, Linux or a Pi. 32 bit audio at
  32 to 96 kHz. Outputs can be split between USB audio and MIDI to CV.
- Takes no power from USB: Eurorack ±12 V, 74 mA on +12 V, 17 mA on -12 V.
- No daisy chain over USB. Several are several USB sound cards, each with its own clock (harmless for CV, inferred).
- Not stated: the real DAC resolution. To ask Expert Sleepers.
- How a receiver drives it: each channel's value written as samples at 48 kHz, value = volts / 10.

### The MIDI alternative: Expert Sleepers FH-2

8 outputs, 14 bit DACs, 0-10 V, ±5 V, 0-5 V or 0-1.8 V, up to 7 FHX-8CV expanders, USB MIDI device and host, per
output smoothing, €261 without VAT. Fed one CV per MIDI channel as pitch bend (all 14 bits in one message). Its output
update rate is not in the manual.

### The build: LTC2668-16 (16 outputs, 16 bit, ±10 V, about €100 in parts)

- Chip `LTC2668CUJ-16#PBF`, QFN-40 only (6 x 6 mm, 0.5 mm pads, exposed pad is V-). Farnell €57, 199 in stock on
  2026-11-16.
- Mounted for us: Proto-Advantage PA0071 (QFN-40 to DIP-40), option "pins and IC assembled"; their service buys the chip
  from Digi-Key and solders it. Order two. Ask whether the adapter brings out the exposed pad.
- Wiring (datasheet Rev A): MSP0-2 to AVP (SoftSpan, every output starts at 0 V, range set over SPI with `0x6n`, a value
  with `0x3n`); ±12 V from a Eurorack bus is enough for ±10 V (1.4 V headroom); OVP at 3.3 V from the Pi; 1 µF and
  100 nF on each rail, 100 nF on REF and REFCOMP; 1 kΩ on each output to a Thonkiconn jack.
- Files in `../hardware/ltc2668/`: `ltc2668-cv.png` and `.svg` (the schematic, drawn with schemdraw by `draw.py`), `breadboard.png`
  and `.svg` (`breadboard.py`), and `ltc2668-cv/` (a KiCad 8 schematic with 16 Thonkiconn jacks and a symbol library,
  written by `kicad.py`, opened without errors in KiCanvas, `view.html`). **Not checked by KiCad's ERC**, and the QFN
  and jack footprints are named, not compared with their drawings.
- No-solder fallback: the demo board DC2025A-A (about $130, chip mounted, ±15 V).

### Compared

| DAC | 24 CVs | bits | range | fed by | cost without VAT |
| --- | --- | --- | --- | --- | --- |
| 3 x NTX-8CV | yes, 3 USB devices | not stated (32 bit audio) | ±10 V | USB audio | about €517 |
| FH-2 + 2 FHX-8CV | yes | 14 | ±5 V or 0-10 V | USB MIDI | €261 + expanders |
| disting NT + 2 NTX-8CV | 8 by audio, the rest by MIDI | | ±10 V | USB audio + MIDI | about €932 |
| ES-9 + ES-8 | yes | 24 | about ±10 V | USB audio | about €1,100 to €1,200 |
| LTC2668-16 build | 16 a chip | 16 | ±10 V | SPI | about €60 a chip + adapter + fee |
| EuroPi (Pico 2 W, Wi-Fi) | 6 a module | 12 (PWM) | 0-10 V | UDP (inferred, unbuilt) | about €97 kit, $169 to $199 built |
| MCP4728 + op-amp stage (below) | 4 a module | 12 | uni or bi, set by jumper | I2C from a Pi | breakout €9.90 at Botland, plus the board |

Single DAC chips for other builds: DAC8568 (8 ch) and DAC8564 (4 ch) from TI, AD5686 (4 ch) from ADI, all 16 bit with a
2.5 V internal reference; through Farnell.

## A station: one per synth

- One small Pi per synth, on the network by itself, with an NTX-8CV (CV) or a USB-MIDI cable (MIDI) beside the synth.
  One station down silences one synth, not all.
- The work is about 100 UDP packets a second, a playout buffer and 8 channels at 48 kHz (inferred): any current Pi. Pi 4
  (1 or 2 GB, about €45) for wired Ethernet and a proper USB host; Pi Zero 2 W (about €18) as the minimum, Wi-Fi only.
- Each output is clamped to the range that synth input takes.
- Power: the NTX-8CV in the synth's own Eurorack case if it has one, else a small powered case: 4ms Pod48X (48 HP,
  +12 V 1.4 A, -12 V 0.67 A, +5 V 1 A, needs a 15-20 V brick, about $158) or Tiptop uZeus (€93, EU adapter €39). A Pi 4
  does not fit in a Pod (about 90 mm deep against 50); it sits beside the case on its own 5 V 3 A supply.

### A historic synth with no CV input: the owner's Formanta Polivoks (1982)

Its pedal input sets the filter cutoff and takes a control voltage without modification (the pedal is a potentiometer
divider). Through a DIN5 to 3.5 mm adapter, an NTX-8CV output goes into the wiper's jack. Measure first which pin is the
pedal's supply (the top of the CV range, never patch into it), which is ground and which is the wiper; check the sleeves
are the synth's ground; start at 0 V, raise slowly, never above the measured supply. Only reversible changes, by a
technician who knows these synths.

## The sender: knobs and CV to samples

| ADC | bits | channels | rate | input | price | fit |
| --- | --- | --- | --- | --- | --- | --- |
| Pico 2 (RP2350) built in | 12 (about 9 effective) | 3 to 4 | 500 kSPS | 0 to 3.3 V | on the chip | knobs only, with averaging |
| ADS1115 | 16 | 4 | 860 SPS total | 0 to VDD | a few euros | knobs and faders at about 200 Hz a channel |
| ADS1256 | 24 | 8 | 30 kSPS | 0 to 5 V | €12 to $23 | high resolution knobs |
| AD7606 | 16, simultaneous | 8 | 200 kSPS | ±5 V or ±10 V built in | about €19 | a modular's CV straight in |
| ADS8688 | 16 | 8 | 500 kSPS | ±10.24 V built in | not found | the same, single 5 V supply |

## An MCP4728 board with an op-amp stage

The cheaper way to real voltages, and a common one in Eurorack: a 4-channel 12-bit DAC on I2C (Microchip MCP4728)
followed by an op-amp stage that scales each output to Eurorack levels and, with a jumper, to a bipolar range. 12 bit is
4,096 steps: about 2.4 mV over 10 V, about 3 cents at 1 V/oct.

- **The control side** is I2C plus the chip's LDAC and RDY pins (3V3, GND, SDA, SCL, LDAC, RDY), straight to a Pi or a
  Pico. On a Pi the chain is: frames in over UDP, unpack, playout on the shared clock, the four channels written over
  I2C, LDAC (or the Multi-Write command) updating all four, op-amp, jack.
- **Breakouts to test with**, before a board with the op-amp stage exists:
  - Adafruit 4470 (MCP4728 with EEPROM) at Botland, Poland:
    https://botland.store/ac-and-ca-converters/16457-mcp4728-dac-i2c-converter-4-channels-eeprom-adafruit-4470-5904422326043.html.
    READ on 2026-12-06: €9.90, back order (not kept in stock); 12 bit, 4 outputs, I2C, 2.7 to 5.5 V, internal 2.048 V or
    VDD reference, EEPROM, Qwiic connectors, LDAC and RDY pins, about 6 µs settling.
  - Electrokit's own board, EKM016 "DAC 4 channel 12-bit - Qwiic"
    (https://www.electrokit.com/en/da-omvandlare-4-kan-12-bit-i2c-qwiic), READ on 2026-12-06: the same chip and pins
    (LDAC, RDY, 8 addresses, default 0x60, EEPROM, two Qwiic connectors), internal reference 2.048 V or 4.096 V (gain 2,
    needs a 5 V supply) or the supply; 129 SEK with 25 % VAT; in stock, 1 to 3 working days. **Ordered on 2026-12-06**
    for testing the chain.
  - Either breakout outputs 0 V up to its reference or supply only: Eurorack levels and the bipolar range need the op-amp
    stage after it.
- **One small computer per synth**, handling CV out and receiving the synth's sound, is the shape a station takes (see
  "A station: one per synth" above). CV back from the synths is not needed.
- **Open per instrument:** how many CVs each synth really needs, and whether every parameter that matters takes CV at
  all (envelopes rarely do); clock and gate are binary. Thomann's Stompenberg FX
  (https://www.thomannmusic.com/blog/inspire/stompenberg-fx/) replaced the controls inside guitar pedals instead, the
  more invasive way.

## Wiring the Electrokit board to a Pi

Written 2026-12-06 before the board arrived; nothing here has been wired or measured with the chip.

| Pi header pin | board pin | note |
| --- | --- | --- |
| 1, 3V3 | VCC | the supply, and with `ref=vdd` the full scale (0 to 3.3 V) |
| 3, SDA (GPIO 2) | SDA | |
| 5, SCL (GPIO 3) | SCL | |
| 6, GND | GND | |
| a free GPIO, optional | LDAC | not needed: the kit writes Multi-Write with UDAC 0, which updates each output by itself |
| none | RDY | busy only during an EEPROM write, which the kit never does |

The Qwiic connector carries the same four wires (3V3, GND, SDA, SCL). The Pi 4 here has I2C on (`dtparam=i2c_arm=on`,
`i2c_arm_baudrate=400000`) and the board's own OLED panel answering at 0x3c on bus 1 (an SSD1306, driven by positron's rig/board/panel.mjs), so the board's
0x60 is free. Stay on 3V3: `ref=4.096` needs a 5 V supply, and on 5 V the board's I2C pull-ups may put 5 V on the
Pi's pins. Check with `/usr/sbin/i2cdetect -y 1` (a `60` in the grid), then `node tools/receive.mjs --mcp4728` (README.md,
"Out to hardware"). The outputs give 0 V to the reference only; Eurorack levels and bipolar range need an op-amp stage
such as the one described above.
