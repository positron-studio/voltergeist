# Out to Ableton Live through Web MIDI

**Outcome:** a voltergeist stream reaches Ableton Live (or any MIDI host on the same Mac) as 14 bit MIDI CCs, through
the browser receive page and the Mac's IAC Driver.

**State:** **built, not yet tested in Live.** `node web/check.mjs` checks the MIDI bytes the receive page produces for a
known stream (14 bit CC pairs, 7 bit CCs, pitch bend, notes), with no MIDI port and no Live. Nobody has recorded a run
into Live yet. Treat this as a recipe to try, and report what happens.

## Prerequisites

- A Mac with Ableton Live, Chrome or Edge (Web MIDI).
- The IAC Driver switched on: Audio MIDI Setup, Window, Show MIDI Studio, double-click IAC Driver, tick *Device is
  online*. Its port is `IAC Driver Bus 1`.
- A sender: the send page, or `tools/send.mjs` through `tools/bridge.mjs`.

## Setup

1. Open https://voltergeist.positron.studio/tools/ and open **Receive** on the Mac with Live. Allow MIDI when Chrome
   asks, and choose *IAC Driver Bus 1* as the MIDI output.
2. Open **Send** with the same room, on any machine, and press Start.
3. In Live: Settings, Link Tempo MIDI, turn **Remote** on for the input *IAC Driver (Bus 1)*.
4. Map a knob: Cmd+M, click the device knob, press **learn** next to one channel on the receive page (only that channel
   is sent while learn is on), Cmd+M again, then press learn again to send every channel.

## Expected result (not yet seen in Live)

Channel 1 goes out on CC 1 and 33, channel 2 on CC 2 and 34 and so on, MIDI channel 1; the mapped knob follows the
signal. If the knob moves in coarse steps, set that row to *CC 7-bit* on the receive page and map it again.

## Troubleshooting

- **No MIDI output to choose:** Web MIDI needs a secure page (https or 127.0.0.1) and permission; the page's MIDI cell
  says when permission was refused. The IAC Driver must be online.
- **The knob jumps:** some hosts read only 7 bit CCs. Use *CC 7-bit* for that row.

## Limitations

- Untested in Live, as above. The same output into VCV Rack's MIDI-CC to CV module is also untested.
- At most 500 values a second per channel (the page's Max rate box), and only when a value changes.

## Source

`web/receive.html`, `src/midi-encode.mjs`, `web/check.mjs`.
