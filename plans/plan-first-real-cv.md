# Plan: the first real control voltages

Asked 2026-12-07: the smallest real setup that turns voltergeist into control voltages on the owner's own instruments,
which are a Formanta Polivoks, a Faemi-1M, a Formanta UDS, a Soviet reel-to-reel (model not yet known) and a Korg
Monotron. A cheap new synth bought for the test is in here too.

This is a plan. Nothing in it has been wired, bought or measured. Every claim carries one of:

- **READ**: from a manual, a datasheet or a shop page, with the source
- **INFERRED**: reasoned from something read, not stated anywhere
- **MEASURE**: only a meter on the desk can settle it

The owner cannot solder, the budget is tight, and changes to the vintage instruments are reversible only.

## The verdict

1. **Bench first, no instrument**: the Pi 4, the Electrokit EKM016 (MCP4728), a multimeter. Static codes by hand with
   `i2ctransfer`, then `vgrx` fed by `tools/send.mjs`. About 10 € of cables if a meter is already there.
2. **Then a new Behringer Pro-1 (179 €)** as the first instrument, before any vintage gear. Its manual gives every input
   range, its gate fires at 2 V (so 3.3 V has margin), its cutoff CV is 0 to +5 V (so 0 to 3.3 V moves two thirds of it),
   and its DRONE switch holds the sound open, so the first filter sweep is heard with no gate at all.
3. **Then the Formanta UDS**, whose trigger inputs are on 1/4" jacks and meant for outside sources: the clearest gate test.
4. **Then the Polivoks pedal input**, documented by a restorer as taking a CV.
5. **Then the Faemi-1M pedal input**, which looks like the Polivoks's but is undocumented.
6. **The reel-to-reel gets no CV.** It records the results through its line input. Every CV route into it needs the
   case open.
7. **The Monotron is ruled out.** No version has a CV or gate jack as made, and every known mod is soldered.

**Or a minimal Eurorack (section 2b)**: about the same money (about 192 €), less certain as a first test. Buy the Pro-1
first and a Eurorack case later as its home; the case is where the op-amp stage, an FH-2 and later voltergeist hardware go.

## Ordered

- **MCP4728** (Electrokit EKM016), ordered 2026-12-06: the bench board. 0 to 3.3 V, so it needs an op-amp stage for
  Eurorack levels.
- **Two DFRobot GP8413 boards** (DFR1073), ordered 2026-12-07 from a Polish shop, cable included: 0 to 10 V with no
  op-amp stage, two channels each, so four with both. `vgrx --gp8413` drives them (tested without a board, see
  `skills/voltergeist-develop/hardware.md`, "The GP8413 boards"). Wiring: `site-src/hardware.html`, "0 to 10 V".

## 1. The bench test

### What is on the desk

| part | state |
| --- | --- |
| Raspberry Pi 4 with I2C on (`dtparam=i2c_arm=on`, 400 kHz), an SSD1306 OLED at 0x3c on bus 1 | READ, `notebook/hardware-research.md` |
| `firmware/linux/vgrx` built and run on that Pi, with no chip attached | READ, `skills/voltergeist-develop/hardware.md` |
| Electrokit EKM016 (MCP4728, 12 bit, 4 outputs, default address 0x60, two Qwiic connectors) | ordered 2026-12-06, not arrived |
| Pico 2 W firmware (USB in, MCP4728 out, gates on GP16 to GP19 at 3.3 V) | READ, `firmware/pico/` |

### Before anything is plugged in: check the board

- **MEASURE (look)**: does the EKM016 come with its pin headers soldered on, or loose in the bag? Electrokit's page says
  only "breadboard-friendly connectors and dual Qwiic connectors" (READ, 2026-12-07). The Qwiic side needs no solder.
  The **outputs VA to VD are only on the header row**. If the header is loose, getting a voltage out needs one row
  soldered, about two minutes for anybody with an iron. That is the one blocker this plan cannot remove.
- The Pico 2 W has the same question for its gate pins (GP16 to GP19), if it came without headers.

### Wiring (from `skills/voltergeist-develop/hardware.md`, not yet done)

| Pi header pin | EKM016 | through |
| --- | --- | --- |
| 1, 3V3 | VCC (Qwiic red) | Qwiic to 4 female jumpers cable |
| 3, SDA | SDA (Qwiic blue) | the same cable |
| 5, SCL | SCL (Qwiic yellow) | the same cable |
| 6, GND | GND (Qwiic black) | the same cable |
| none | LDAC, RDY | not needed: Multi-Write with UDAC 0 |

Stay on 3.3 V. On 5 V the board's pull-ups may put 5 V on the Pi's pins, and the output scale changes.

### Step 1: the chip answers

```sh
/usr/sbin/i2cdetect -y 1          # expect 60 (the DAC) and 3c (the OLED)
```

### Step 2: static codes, by hand, no voltergeist (UNTESTED)

The Multi-Write for one channel is three bytes: `0x40 | channel << 1`, then `VREF PD1 PD0 GX D11..D8`, then `D7..D0`
(`src/mcp4728.mjs`, `multiWrite`). With `ref=vdd` the second byte is just the high four bits of the code.

```sh
# channel A (0x40). B is 0x42, C 0x44, D 0x46.
/usr/sbin/i2ctransfer -y 1 w3@0x60 0x40 0x00 0x00   # code 0
/usr/sbin/i2ctransfer -y 1 w3@0x60 0x40 0x08 0x00   # code 2048
/usr/sbin/i2ctransfer -y 1 w3@0x60 0x40 0x0f 0xff   # code 4095

# a slow staircase on A, one step every 3 s, slow enough for a meter
for c in 0 512 1024 1536 2048 2560 3072 3584 4095; do
  /usr/sbin/i2ctransfer -y 1 w3@0x60 0x40 $((c >> 8)) $((c & 255)); echo $c; sleep 3
done
```

What to read, meter on DC volts, black probe on Pi pin 6 (GND):

| reading | expect | why |
| --- | --- | --- |
| VCC (pin 1 to pin 6) | about 3.3 V; write it down as VDD | the full scale with `ref=vdd` |
| code 0 | about 0 V | INFERRED, the output stage may sit a few mV above ground |
| code 2048 | VDD x 2048 / 4096, 1.65 V at 3.30 V | the MCP4728 transfer with the VDD reference (datasheet DS22187E) |
| code 4095 | VDD x 4095 / 4096, a few mV under VDD | the same; how close it gets to the rail is MEASURE |
| each staircase step | VDD / 8 apart, about 0.41 V | the same |
| all four channels | the same three readings on B, C and D | one bad channel shows here, not at the synth |

### Step 3: the voltergeist chain (UNTESTED with a chip)

On the Pi (from `skills/voltergeist-develop/hardware.md`):

```sh
cd firmware/linux && make
./vgrx --port 9100 --delay 20 --rate 1000 --mcp4728 bus=1,addr=0x60,ref=vdd,channels=0-3
```

On the Mac, on the same network:

```sh
node tools/send.mjs --to <pi address>:9100 --channels 4 --signals ramp,sine,square,off
```

`send.mjs` maps every channel as 0 to 1, so 0 to 1 becomes code 0 to 4095. The signals (`src/signals.mjs`): ramp is a
1 s sawtooth, sine 1 Hz, square 2 Hz, off 0.

| check | expect |
| --- | --- |
| `vgrx` status line | `writes` near 1000/s, `i2c errors 0/s`, `lost 0`, the four `codes` moving |
| meter on D (off) | 0 V and still |
| meter on A, B, C | a wandering reading near VDD / 2: a meter averages a 1 Hz signal, so it only proves "moving" |
| ear | nothing yet; the 1 Hz shapes become audible on the Pro-1 below |

There is no slow ramp and no constant in `send.mjs`; a static check through the whole chain needs one (a small
addition, not made here). Step 2 covers the static volts.

### Step 4: what the outputs do when the sender stops

`vgrx` is built with the reference's settings: fallback **hold**, stale after 3 s, forget after 60 s
(`vgrx.c`, `cfg.fallback_kind = TR_FB_HOLD`, `cfg.stale = 3e6`, `cfg.forget = 60e6`; PROTOCOL.md 6.3).

| event | expect | check |
| --- | --- | --- |
| stop `send.mjs` (Ctrl-C) | every output holds its last code, wherever the ramp was | meter stays put; status `lost` stops counting, codes frozen |
| after 3 s | stream stale, outputs still held | the same reading |
| start `send.mjs` again | outputs move again from the held value | moving again |
| stop `vgrx` itself | the chip keeps its last code: nothing writes it | meter unchanged (INFERRED from the datasheet: the register holds until written) |
| power the Pi off and on | the chip loads its EEPROM at power up | MEASURE; the factory EEPROM is believed to be code 0 (INFERRED) |

**Closed 2026-12-07**: `vgrx` now takes `--fallback hold|rest|<value>`, `--fallback-ch <ch>=...[@<ms>]`, `--stale` and
`--forget`, and writes the fallbacks once on exit (`skills/voltergeist-develop/hardware.md`, "Fallbacks in vgrx").
The steps above use the default, hold. The gap as it was written:

**A gap this shows**: `vgrx` has no flag for a per-channel fallback value or `rest`, although `c/trace-rx.h` supports
both (`TR_FB_REST`, `TR_FB_VALUE`). On a synth, "hold the last voltage for ever" can mean a filter left wide open or a
drone. For the first tests it is harmless (every value is within 0 to 3.3 V); before anything is left running, a
`--fallback` flag is worth adding.

The Pico firmware differs: it stops writing after 0.5 s of silence and the DAC holds its last code (PROTOCOL.md 6.3).

## 2. A cheap new synth first

The clean first target: a new instrument with a published spec table, a warranty and nothing irreplaceable inside.

### Ranked

Rank: takes 0 to 3.3 V usefully with no op-amp stage, then price, then how clearly the result is heard. Prices are
Behringer's EU street prices of November 2026 (synthanatomy.com, READ) unless marked Thomann.

| synth | price | what 0 to 3.3 V does | gate at 3.3 V | verdict |
| --- | --- | --- | --- | --- |
| **Pro-1** | **179 € at Thomann, 12 V supply included** (READ 2026-12-07); 177 € street | cutoff CV 0 to +5 V: 66 % of it. OSC CV -5 to +5 V (1 V/oct): 3.3 octaves. Resonance, mod wheel 0 to +5 V | GATE/CLK "more than 2 V (envelope triggers @ 2V)": **fires, with margin** | **buy this one** |
| Model D | 199 € | cutoff 0 to +5 V, loudness 0 to +5 V, 1 V/oct | FC and LC gate: "+5 V input triggers"; no threshold stated, MEASURE | second; 20 € more for an unstated gate |
| Crave | 149 € | every CV input -5 to +5 V: 0 to 3.3 V is the top third of each | env gate, play, reset, hold: "more than 3.2 V": **0.1 V of margin, unreliable** | cheaper, but gates are marginal |
| Edge | 140 € | OSC CV -5 to +5 V, VCF mod -5 to +5 V, VCA 0 to 8 V | trigger "0 to +5 V pulse or gate", threshold not stated; clock "more than 3.2 V", marginal | a percussion voice, less clear for a CV test |
| TD-3 | 79 to 99 € | **nothing: it has no CV in and no gate in**, only CV and gate outs | sync in "more than 2.5 V" clocks its sequencer | only a clock test. (A search summary claimed a CV in; the manual's spec table has none) |
| Spice, MS-1 MKII | 189 €, 222 € | not read | not read | not checked |

Sources (READ 2026-12-07):

- Pro-1 quick start guide, spec table: Mod Wh CV 0 to +5 V, OSC CV -5 to +5 V, Gate/Clk more than 2 V, LFO CV -5 to +5
  V, Cutoff CV 0 to +5 V, Resonance CV 0 to +5 V; external 12 V DC adaptor
  (https://www.analoguehaven.com/behringer/pro-1/quickstart.pdf). Item 29: the REPEAT/EXT NORMAL switch **enables the
  GATE/CLK input**; item 30: DRONE holds the gate on.
- Model D user manual, specifications: cutoff and loudness 0 to +5 V, gates "+5 V input triggers", 12 V DC 1000 mA
  (https://archive.org/details/behringer_model_d_user_manual_en).
- Crave quick start guide, specifications: inputs -5 to +5 V, gate-type inputs "more than 3.2 V"
  (https://files.kraftmusic.com/media/ownersmanual/Behringer_Crave_Quick_Start_Guide.pdf).
- Edge quick start guide, as summarised by search (https://www.manualslib.com/manual/3105512/Behringer-Edge.html).
- TD-3 quick start guide, specifications: filter in +12 dBu, sync in more than 2.5 V, CV out, gate out
  (https://files.kraftmusic.com/media/ownersmanual/Behringer_TD-3_Quick_Start_Guide.pdf).
- Prices: https://synthanatomy.com/2026/11/more-behringer-price-drops-in-europe-solina-string-ensemble-kobol-expander-cat.html,
  Thomann https://www.thomann.de/be/behringer_pro_1.htm (179 €, 4 to 5 weeks on 2026-12-07).

### Why the Pro-1

- Every input it would get has a written range, and all of them include 0 to 3.3 V. No op-amp stage.
- The gate threshold is the lowest found (2 V), the only one with real margin over a 3.3 V output.
- DRONE: the first test is cutoff CV alone, heard as a sweep, with no gate and no Pico.
- Three useful CVs from four DAC channels: cutoff, pitch, and a gate made from a DAC channel (a square at 0 and 3.3 V),
  so the Pi path, which has no gate pins, can still play notes.
- 3.5 mm TS patch points: a plain patch cable from the DAC's jack.

### The Pro-1 test

| step | patch | settings | hear |
| --- | --- | --- | --- |
| 1 | DAC A (ramp) to CUTOFF CV | DRONE on, cutoff knob low, resonance up a little | a sweep once a second |
| 2 | DAC C (square, 0 and 3.3 V) to GATE/CLK | DRONE off, REPEAT/EXT NORMAL on | notes at 2 Hz |
| 3 | DAC B (sine) to OSC CV | as 2 | the pitch swings over about 3.3 octaves |
| 4 | stop `send.mjs` | | the sound freezes where it was (fallback hold) |

## 2b. Or a minimal Eurorack?

Asked the same day: *"or still minimal eurorack?"*. Prices READ at Thomann Belgium on 2026-12-07 unless marked.

### The smallest system that makes a sound

| part | what | price | state |
| --- | --- | --- | --- |
| case | Behringer Eurorack Rack: 84 HP, one row, desktop or 19", CP1A supply included (+12 V 1 A, -12 V 1 A, +5 V 0.5 A), in stock | 78 € | READ |
| or a bigger case | Behringer Eurorack Go: 2 x 140 HP, supply included (+12 V 3 A, -12 V 1 A, +5 V 1 A), module depth 40 mm lower row, 62 mm upper, 1 to 2 weeks | 169 € | READ |
| voice | Behringer 110 VCO/VCF/VCA (System 100): one oscillator, a low pass filter, a VCA, "2 CV inputs with attenuator" per section, 16 HP, 80 mA +12 V, 50 mA -12 V, in stock | 55 € | READ; **its CV ranges are not published** |
| envelope | Behringer 140 Dual Envelope/LFO: two ADSRs and an LFO, gate inputs with a **minimum of +3 V**, 50 kOhm, DC coupled, 16 HP, 40 mA on each rail, 1 to 2 weeks | 39 € | READ (the gate figure via a search summary of the quick start guide) |
| patch cables | 3.5 mm, five or six | about 10 € | price not read |

**About 182 € for a voice with the Eurorack Rack**, 38 HP of 84 used, about 120 mA of 1 A on +12 V. Doepfer's A-100
basics (VCO, VCF, VCA, ADSR as separate modules) do the same job for several times the price; not priced here.

### How voltergeist gets in

| route | what | extra cost | range | state |
| --- | --- | --- | --- | --- |
| (a1) Pi + MCP4728 straight in | the EKM016's 0 to 3.3 V into the 110's attenuated CV inputs and the 140's gate | 0 € | 0 to 3.3 V: a third of a 10 V Eurorack span. Gate 3.3 V against a 3 V minimum: **0.3 V of margin** | works today (vgrx); the 110's response to 0 to 3.3 V is MEASURE |
| (a2) Pi + MCP4728 + an op-amp stage | the planned 0 to 10 V and ±5 V stage | parts a few €; **needs a board built and soldered**, which nobody has drawn yet | full range | not built |
| (a3) Pi + DFRobot DFR0971 (GP8403) | 2 channels, 0 to 5 V or 0 to 10 V, screw terminals, **no soldering, no op-amp stage** | 11.90 € (Botland, in stock) | full 0 to 10 V | **vgrx cannot drive it**: needs a small driver; how it makes 10 V from 3.3 V is unread, see section 5 |
| (b) Expert Sleepers FH-2 | 8 outputs, 14 bit, 0 to 10 V, ±5 V, 0 to 5 V or 0 to 1.8 V, USB MIDI device and host (READ, `notebook/hardware-research.md`), fed by `receive --midi --midi-map 0:pb@1,1:pb@2,...` (one channel as 14 bit pitch bend per MIDI channel) | 261 € without VAT (READ 2026-11-16); about 315 € with VAT (INFERRED) | full | `receive --midi` is tested only into a virtual ALSA port; a ramp stepped back once in 3 of 9 runs, not explained (`docs/cli.md`) |
| (c) Behringer CM1A | MIDI to CV, 16 bit, 6 HP, USB class compliant MIDI and 5 pin DIN, two CVs and two gates, V-trig or S-trig, 70 mA +12 V, 10 mA -12 V, in stock | 39 € | 1 V/oct note pitch, a second CV that follows velocity, aftertouch or any CC (READ via KVR and Thomann) | **INFERRED**: `receive --midi` already sends the gate as note 60 on and off, so the gate works; channel 0 as CC 1 can drive the second CV; pitch only follows notes and pitch bend, so one continuous CV, not four. Whether it reads 14 bit CC pairs: not read. Thomann reviewers say it needs calibration |
| (d) Expert Sleepers NTX-8CV | 8 DC coupled outputs, ±10 V, USB audio | 172.25 € without VAT, £179 with (READ 2026-11-16) | full | **no voltergeist receiver writes samples to an audio device yet**, so this needs new code. On a Mac, the VCV Rack RX module into Rack's Audio module could reach it (INFERRED; RX is tested in Rack 2.6.6, never with an interface) |

### The two routes priced

| route | parts | total | proves |
| --- | --- | --- | --- |
| **Pro-1** (section 2) | Pro-1, patch cables, the bench parts | **about 190 €** | the Pi path (vgrx, MCP4728) into documented inputs: cutoff, pitch, a gate made from a DAC channel. No building. Second route in the same box with no extra cost: `receive --midi` into its USB MIDI (note 60 as the gate) |
| **Eurorack, minimal** (a1) | Eurorack Rack, 110, 140, patch cables, the bench parts | **about 192 €** | the same Pi path into a modular, but into inputs with no published range and a gate with 0.3 V of margin |
| Eurorack + CM1A (c) | the above + CM1A | **about 231 €** | adds the MIDI path with a proper 5 V gate and one 16 bit CV |
| Eurorack + FH-2 (b) | the above (without CM1A) + FH-2 | **about 510 €** | the full 0 to 10 V on 8 channels from `receive --midi`, no soldering: the closest thing to a real station |

### Recommendation: the Pro-1 first, and a Eurorack case later as its home

- **The first test should have one unknown, not five.** The Pro-1 publishes the range of every input it would get, and
  its gate fires at 2 V. The 110 publishes none of its ranges, and the 140's gate at 3 V leaves 0.3 V. A silent
  first test on the Eurorack could be the DAC, the patch, the attenuator, the envelope or the threshold.
- **One box, one supply, one cable per input.** The Eurorack voice needs an envelope patched to the VCA before it
  makes a sound at all; the Pro-1's DRONE makes a sound with nothing patched.
- **Nothing is wasted.** The Pro-1 is an 80 HP Eurorack voice (READ, Thomann). With a Eurorack Go (169 €) later, it
  goes into the case and the case holds the rest. It does not fit the 84 HP Eurorack Rack beside anything else.
  Whether its depth fits the Go's rows is not read.
- **The case is the right home for what comes after**: the op-amp stage, an FH-2, the LTC2668 board, a voltergeist
  module of its own. That is the reason to buy one, and it is a reason for the second step, not the first.
- **When Eurorack first is the better choice**: if the owner already wants a modular, or wants full 0 to 10 V on day
  one without soldering. Then buy the Eurorack Go rather than the Rack (room for the Pro-1 later) and the FH-2 rather
  than the CM1A, and the first test is `receive --midi` into the FH-2, the route with the least new code and the
  widest range. It costs about 2.5 times the Pro-1 route.

## 3. The owner's instruments

### Formanta Polivoks (1982): pedal input, one CV

- **READ** (v2in `plans/plan-play-my-synth.md`, from Polynominal, Vintage Synth Explorer forum threads, Mod Wiggler and
  the Analog Monster restoration blog, 2013): no CV or gate inputs as made. 5 pin DIN sockets. A **pedal input for the
  filter cutoff**: the pedal is a potentiometer divider, the synth's positive supply at one end, ground at the other,
  the wiper back to the synth (1.2 kOhm at rest to 2.78 kOhm pressed, the middle three DIN pins used). A restorer fed CV
  in, ground to sleeve and CV to tip, positive line left open, "with both unipolar and bipolar signals". Supplies
  ±12.5 V.
- **INFERRED**: 0 to 3.3 V covers only part of the pedal's travel, since the top is the pedal supply, likely several
  volts. Enough to hear a sweep.
- Connector: the owner's DIN5 to 5 x mono 3.5 mm female adapter.

### Faemi-1M (Formanta, Kachkanar, from 1983): pedal input for the filter

- **Identified, READ**: "Фаэми-1М", a polyphonic analog string, organ and brass synthesizer from the Kachkanar radio
  plant Formanta, the Polivoks factory; 48 keys, 4 fixed timbres (piano, harpsichord, strings, brass), filter, VCA,
  vibrato, phaser and chorus; 20 VA, 15 kg; a volume pedal and a decay pedal in the kit
  (https://retrotexnika.ru/formanta/elektromuzyikalnyij-instrument-faemi-1m.html, via search; the page itself answered
  403). The name is the keyboard's range, F to E, "Fa" to "Mi".
- **READ**: "PEDAL input for filter control, PHONE, main OUTPUT and input for SUSTAIN pedal. All connectors are
  constructed in standard 5-din plugs." 220 V mains, power switch and fuse
  (https://www.matrixsynth.com/2009/08/vintage-rare-ussr-soviet-analog.html).
- **Not the Faemi-M.** The Faemi-M (UPO Vektor, from 1988) is a different, smaller instrument that is powered through a
  rectifier **built into its pedal** (https://rw6ase.narod.ru/index1/muzykal/emi_prof/faemi_m.html). If the instrument on
  the desk turns out to be a Faemi-M, its pedal socket may carry supply from the mains rectifier: stop, it is not this
  plan.
- **INFERRED**: the filter pedal input works like the Polivoks's (same factory, same era, same "pedal sets the filter"
  wording). Not documented anywhere found. The pinout, the voltage on each pin and whether the pedal is a pot or an
  optocoupler are all MEASURE.
- The SUSTAIN input is most likely a switch (a contact closure), which a DAC cannot work. INFERRED; leave it.
- **INFERRED**: Soviet 5 pin connectors of this era (СГ-5, ОНЦ-ВГ-4-5) mate with DIN 41524 5 pin 180° plugs, so the
  owner's DIN5 adapter should fit. Check by hand, without force.

### Formanta UDS (УДС, "Rokton", about 1986): a trigger input per channel

- **READ**: seven channels, from the Formanta plant in Kachkanar. "Each channel has trigger input on a standard 1/4
  mono jack and two additional inputs for pedals." It "can be triggered from drum pads like Simmons ... or any audio
  source, line outs of the drum machine or soundcard". A SENSITIVITY knob per channel. Outputs on 1/4" jacks and 5 pin
  DIN; a 5 pin DIN for the Rhythm-Stick hand controller; 220 to 230 V, 50 Hz
  (https://www.matrixsynth.com/2012/03/formanta-uds-soviet-analog-7chdrum.html,
  https://www.matrixsynth.com/2010/03/formanta-uds-soviet-analog-7ch-drum.html). "Input sensitivity matters because
  trigger shape and level can affect reliable firing" (https://tapechild.com/blog/soviet-drum-machines).
- **INFERRED**: an input made for piezo pads and line level audio fires on a 3.3 V edge with the sensitivity turned up.
  The Pico's trigger (3.3 V for 5 ms, `firmware/pico`) is the right shape; so is a DAC channel square. Whether it fires
  on the rising edge only, and at what level, is MEASURE.
- Connector: 3.5 mm female to 6.35 mm male adapter on the end of a 3.5 mm patch cable.

### The Soviet reel-to-reel: no CV, record on it instead

Model not known yet. The common ones: Mayak-001, Mayak-203 and 231, Olimp-003, 004 and 005, Elektronika-004, Vilma,
Rostov-105, Saturn-202, Yupiter-202 and 203, Nota (a deck).

| route | what exists | verdict |
| --- | --- | --- |
| remote start and stop | READ: the Olimp-004 has a remote socket (СНЦ4-10/20Р-1) with the recorder's own supply on it, for the СДУ-2.1 remote (https://radioham.ru/en/posts/355-magnitofon-olimp-004-stereo.html, https://vega-brz.ru/products/15634961); the Mayak-001 has an infrared remote receiver board inside (https://radioham.ru/en/posts/485-katushechnyi-magnitofon-pristavka-majak-001-stereo.html) | a switch closure at best, needs a relay or optocoupler and the pinout; **not now** |
| capstan varispeed | READ: a DC capstan with a speed trimmer can be hacked by swapping the trimmer for an outside pot (gearspace, Mod Wiggler threads); the Olimp-003 and Elektronika-003 have DC motors with their own controller (https://github.com/KP1533TM2/e003-capstan) | **needs the case open** and a technician; AC capstans follow the mains and cannot be varispeeded at all (INFERRED); **leave it** |
| pilot tone or sync | none found on any of these | no |
| line input | every one has one | **the safe use: record the Pro-1 or the UDS played by voltergeist** |

The honest answer: not without opening it, so leave it. It belongs in the chain as the recorder.

### Korg Monotron: ruled out

- **READ**: three versions, the original (2010), Duo and Delay (2011). None has a CV or gate jack as made. The original's
  AUX IN carries audio into its filter, not a control. Korg published the schematics and labelled the board's pads
  (gate, Vrib for pitch and others), which is where every mod starts (https://en.wikipedia.org/wiki/Monotron).
- **READ**: the open CV mod for the Delay needs wires soldered to the test pads and a track cut, and wants 1 V/oct at 0
  to 10 V and a gate of 5 to 12 V, so it would need scaling too (https://github.com/Hamlob/Monotron_CV_mod).
- No solderless route was found. Ruled out.

## 4. Order, with reasons

| # | target | needs | why here |
| --- | --- | --- | --- |
| 0 | bench, meter only | Pi, EKM016, meter, Qwiic cable | proves the volts with nothing to damage |
| 1 | Behringer Pro-1 | 3.5 mm patch cables | documented ranges, gate margin, DRONE, a warranty |
| 2 | Formanta UDS | 3.5 to 6.35 mm adapter | inputs are outside jacks meant for foreign signals; a drum hit is the clearest timing result |
| 3 | Polivoks pedal | owner's DIN5 adapter | documented by a restorer; one CV |
| 4 | Faemi-1M pedal | the same adapter | probably the same as 3, undocumented, so after it |
| 5 | reel-to-reel | a line cable | audio only, records 1 to 4 |

## 5. Parts, cheapest first, only what blocks the next step

| for | part | shop | price | state |
| --- | --- | --- | --- | --- |
| 0 | Qwiic to 4 x female jumper, 100 mm | Electrokit | 29 SEK | READ |
| 0 | a multimeter, if none on the desk | Electrokit, cheapest digital | 99 SEK | READ (model not read) |
| 0 | female to female jumper wires, from the DAC outputs | Electrokit or Botland | a few € | price not read |
| 0 | soldering the EKM016 header, only if it comes loose | anybody with an iron | 0 | MEASURE on arrival |
| 1 | 3.5 mm female jack with screw terminals, 2 or 3 (wire in, patch cable out) | Botland KAB-05565, or Laskakit | about 1 to 2 € each | listed, price not read; Botland's matching plug KAB-06171 is discontinued |
| 1 | 3.5 mm TS patch cables, 3 or 4 | Thomann | a few € each | price not read |
| 1 | Behringer Pro-1 (12 V supply included) | Thomann | 179 € | READ 2026-12-07, 4 to 5 weeks |
| 2 | 3.5 mm female to 6.35 mm male adapter | Thomann, Seetronic MMJ3-PM | about 3 € | READ as $2.95 |
| 3, 4 | DIN5 to 5 x 3.5 mm female | already owned | 0 | |
| 2 to 4 | a small breadboard and 1 kOhm resistors, for a series resistor on every line into a vintage input | Electrokit | a few € | price not read |

Total for steps 0 and 1: about 190 € with the Pro-1, about 10 € without.

**Later, not blocking**: the DFRobot DFR0971 (GP8403, 2 channels, 12 bit, 0 to 5 V or 0 to 10 V, 3.3 to 5 V supply,
I2C high level 2.7 to 5 V, outputs on screw terminals, a Gravity cable included), 11.90 € in stock at Botland
(https://botland.store/ac-and-ca-converters/21993-gravity-2-channel-i2c-dac-module-0-10v-dfrobot-dfr0971.html). It would
give 0 to 10 V with **no op-amp stage and no soldering**. Not supported by `vgrx`, which speaks only the MCP4728: it would
need a small driver. How it makes 10 V from 3.3 V, its output current and its power-up value are not in its wiki: read
the GP8403 datasheet before buying.

## 6. Safety, per instrument

Common to all:

- Measure before patching. Reversible changes only. Never above a measured supply. Anything inside a vintage instrument
  is a technician's job, and the owner decides.
- **Grounds first.** The Pi is on a mains adaptor, the vintage instruments on 220 V. Before the first cable joins them,
  measure **AC and DC volts between the Pi's GND and the instrument's jack sleeve**. More than a fraction of a volt:
  stop and work out why before joining them.
- The DAC can only make 0 to 3.3 V, so it cannot over-drive any of these inputs. The risk is the other way: an input
  that carries a voltage back into the DAC or the Pi's pins. Hence the meter on every pin first, and a 1 kOhm resistor in
  series on every line into a vintage input (solderless, on the breadboard).
- Pico GPIO gates go only into inputs measured at 0 V with nothing plugged in; never into a pin that shows a voltage.
- `--limit` or a map's `clamp` is software, not protection.
- Volume down at the amplifier for every first patch.

| instrument | measure first | start at | never |
| --- | --- | --- | --- |
| Pro-1 | nothing special: a documented 0 to +5 V input | 0 V, cutoff knob low | patch a DAC output into another output |
| UDS | powered on, DC volts tip to sleeve on the trigger jack (expect about 0 V); powered off, ohms tip to sleeve | one channel, sensitivity low, then up until it fires | a DC voltage held on a jack that shows its own voltage |
| Polivoks | the adapter's continuity alone (which DIN pin is which jack, where the sleeves go); powered on, each jack against synth ground: the steady positive one is the pedal supply (write it down, never patch into it), 0 V is ground, the wandering one is the CV | 0 V, raised slowly, no negative voltages at first | patch into the pedal supply pin |
| Faemi-1M | the same as the Polivoks, plus: confirm it is a 1M (mains cable into the synth itself) and not a Faemi-M (supply through the pedal) | the same | the same; and anything at all if a pin reads more than the 3.3 V DAC can make |
| reel-to-reel | nothing: line cable only | its record level low | open it, or touch the remote socket or the motor |

## 7. What only the desk can settle

1. The EKM016's header: soldered or loose.
2. The Pi's 3V3 rail under load (the DAC's full scale), and the four outputs at codes 0, 2048 and 4095.
3. The MCP4728's power-up value (EEPROM), so the outputs' state is known before `vgrx` starts.
4. The AC and DC volts between the Pi's ground and each instrument's sleeve.
5. Polivoks: the DIN pinout through the adapter, the pedal supply voltage, the resistance of the CV pin to ground with the
   synth off (the load the DAC drives).
6. Faemi-1M: which model is on the desk, the filter pedal socket's pinout and voltages, whether the pedal is a pot or an
   optocoupler (look inside the pedal, not the synth), and whether the Soviet DIN mates with the adapter.
7. UDS: the DC level on a trigger jack, whether 3.3 V for 5 ms fires a channel and at what SENSITIVITY setting, whether
   it fires on the rising edge only.
8. Reel-to-reel: the model, from its front panel or badge.
9. Pro-1, once bought: that GATE/CLK fires at 3.3 V (the manual says 2 V), and how far 0 to 3.3 V moves the cutoff.

## 8. Not found

- Any documentation of the Faemi-1M's pedal circuit, pinout or voltages. retrotexnika.ru answered 403, ruskeys.net
  refused the connection, a Soviet radio forum answered 503.
- The UDS trigger input's level, impedance or circuit.
- The EKM016's exact pinout and whether its headers ship fitted.
- Gate thresholds for the Model D and the Edge's trigger; the Spice and MS-1 MKII spec tables.
- Prices for the patch cables, jumpers, breadboard and screw-terminal jacks.
- The Behringer 110's CV input ranges; whether the CM1A reads 14 bit CC pairs; the FH-2's price with VAT; whether the
  Pro-1's depth fits a Eurorack Go row.
