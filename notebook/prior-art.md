# Prior art: playing instruments over the network

Moved here from `WHY.md` on 2026-12-06, unchanged, so that page can stay a short decision guide.

The full survey, 28 verified items with links, is `research/prior-art-2026-12-06.md`. The ones that matter most:

## Patchwerk (MIT Media Lab and the MIT Museum, NIME 2012)

The closest precedent. Brian Mayton, Gershon Dublon, Nicholas Joliat and Joseph Paradiso put Paradiso's large modular
synthesizer in the MIT Museum online: web users turned real, motorised knobs (so people in the room saw them move), four
analog outputs set anywhere in ±10 V and eight trigger ports reached the patch, a configuration file per patch said what
each output was and its voltage range, the server gave one knob to one user at a time, control went over WebSocket and an
MP3 or Ogg stream came back. In the paper's words it *"brings a broad audience closer to a rare and historically
important instrument"* ([NIME 2012](https://resenv.media.mit.edu/pubs/papers/2012-NIME-MAYTON.pdf)). It had no clock,
no sequence numbers and no playout buffer: a value landed when it arrived. https://synth.media.mit.edu still serves the
stream page; the Patchwerk link on it is commented out. voltergeist keeps its idea of a map with ranges and adds the
clock, the sequence and the delay that make it playable from another country.

## Play-a-Synth (playasynth.com)

Remote access to real hardware synthesizers from a browser: you send MIDI, the synth plays in a studio, and its sound
comes back over *"WebRTC and other peer-to-peer techniques"*. Founded by Jonna Laaksonen (developing it since 2017) and
Asep Bagja Priandana. On 2026-12-06 its catalogue lists five units, all in Finland (an SE-02, a Pulse 2, a Reface DX, a
DeepMind 12 and a Minilogue); every paid session starts with a two-minute refundable trial *"to evaluate the audio
quality and latency"*, and no latency figure is published. Its forum (2022) documents Opus or raw audio over WebRTC or
UDP at 48 kHz. A commit in its makers' fork of a Raspberry Pi 5 Nerves system, *"Add libopus, ALSA rawmidi, USB audio
support for Play-a-Synth"* (2026-04-12), suggests each synth hangs off a Pi 5 running Elixir (INFERRED from that one
commit). No modular, no CV.

What it shows: people want to play a real instrument they do not own, from anywhere, and the sound coming back over
WebRTC works. What it leaves to us: MIDI only, so 7-bit controls and no CV into modulars; no shared clock or jitter
buffer on the control side; nothing a second studio can stand up itself.

## midiMESH (Asep Bagja Priandana, nanassound)

ESP32-C3 controllers with five knobs, each change sent as one UDP broadcast datagram to 255.255.255.255 port 4000 holding
exactly three bytes, a MIDI CC (`B0 4B..4F vv`), with no header, device id, sequence or timestamp. The 12-bit ADC (0 to
4095) is cut to 7 bits, and each knob is polled then sleeps 150 ms, so at most about 6.7 updates a second. No discovery;
a desktop receiver forwards any datagram's bytes to the IAC bus unparsed. Firmware Apache-2.0, hardware CERN-OHL-W.
The "Control Voltage (coming soon)" module is a MIDI to CV receiver and is unpublished; the firmware's last commit is
2025-12-23. The active hardware is EuroPlatvorm, an ESP32-C6 Eurorack carrier documented 2026-11-25, with a footprint
for I/O daughter boards and no DAC. It is the honest version of "crude", and a good neighbour: a voltergeist receiver can
send its three-byte datagrams to midiMESH's receiver as they are, a small bridge can stamp midiMESH's controls into
voltergeist frames, and a DAC daughter board on EuroPlatvorm (an MCP4728 with an op-amp stage) running the C core would
be the CV module it announced.

## Stompenberg FX (Thomann, with Feinarbyte)

More than 200 real guitar and bass pedals in racks, played from a browser: you send audio (a supplied riff, your own
recording, or your instrument live), it runs through the physical pedal, and the result streams back. Each pedal is
modified so that *"potentiometers and switches are measured before being connected to digitally controllable
components"*, the more invasive way to connect a device. Thomann notes that *"live internet audio
also introduces latency and compression that would not be present with a pedal connected directly."* (thomannmusic.com
blog, read 2026-12-06.)

What it shows: remote physical hardware at scale is real and people use it; the controls are replaced, not driven from
outside. voltergeist goes the other way: the instrument is left as it is, and control arrives at its existing CV inputs
(or by MIDI), so a historic synth needs no modification.

## Network CV modules

They exist, and all of them are OSC or MIDI over Wi-Fi at about 12 bits: the Rebel Technology Open Sound Module, the
Instruō Aithēr, Instruments of Things 2.4SINK, and MIT's 20N02 (NIME 2019, an ESP8266 with an I2C 12-bit DAC over
WebSocket). None stamps its values with a clock or numbers them, so network jitter lands on the voltage.

## Museums and collections

TONTO at the National Music Centre in Calgary, SMEM in Fribourg (about 5,000 instruments and a Playroom), MESS in
Melbourne (*"preservation through use"*), the restored Synthi 100s, and Kurenniemi's instruments at the University of
Helsinki keep historic instruments playable, but only in the room. The one remote offer from a collection we found,
Google's AR Synth for SMEM, is an emulation. Remote playing of the real instrument, without modifying it, is the gap
voltergeist is for.

## Telematic music

JackTrip and SoundWIRE (CCRMA), LoLa, NINJAM, Jamulus, SonoBus and Pauline Oliveros's telematic work solved clocks and
buffers for audio between musicians. voltergeist does the same for the control side, and leaves the audio to them.

## Play My Synth (v2in, ECCM)

The project voltergeist grew out of: three musicians in Ukraine playing synths at the Estonian Centre for Contemporary
Music in Tallinn, their CVs over the network into DC-coupled outputs (an NTX-8CV first, an LTC2668 build second), the
sound back over WebRTC (v2in `plans/plan-play-my-synth.md`, 2026-11-16). Its relay test measured the transports on
emulated bad lines: at 25 ms and 2 % loss, p99 per sample 42.8 ms over UDP, 43.0 ms over an unordered WebRTC data
channel, 121.1 ms over WebSocket; with 5 % loss and 2 s cuts, UDP 61.5 ms against WebSocket 322.3 ms. voltergeist's
frame is that test's frame, grown into a specification.
