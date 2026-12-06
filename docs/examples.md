# Examples

Recipes that have been run, each with what was tested and what was not. A recipe that has not been run end to end
says so at the top.

| recipe | outcome | state |
| --- | --- | --- |
| [Browser to browser](examples/relay.md) | a test signal from one browser plays out in another, anywhere | tested 2026-12-06, through positron's relay |
| [Laptop to a Raspberry Pi](examples/pi.md) | a 1 kHz, 8 channel stream over UDP on a home network | measured 2026-12-06: 0 lost |
| [Chrome to a Pico on a cable](examples/pico.md) | a browser drives a Pico 2 W over USB, four channels and gates | measured on a real Pico: 0 lost, 0.59 ms round trip; no DAC wired yet |
| [VCV Rack](examples/vcv.md) | a stream as CV and gates inside Rack, no MIDI between | tested on Linux; not yet run on macOS |
| [VCV TX into a browser, a browser into VCV RX](examples/vcv-browser.md) | Rack and a browser page through a relay room, both ways, with `tools/relay.mjs` | the bridge measured 2026-12-06: 0 lost; not yet run end to end with Rack, nor in Rack on macOS |
| [Ableton Live through Web MIDI](examples/live.md) | a stream as 14 bit MIDI CCs into Live | built and checked without Live; **not yet tested in Live** |

Not offered yet, because nothing has been run: a phone as the sender (the send page should work in a phone browser;
no run is recorded), one source feeding several receivers (not supported: one receiver per room), and OSC into Max,
Pure Data or TouchDesigner (`receive --osc` is unit tested only).
