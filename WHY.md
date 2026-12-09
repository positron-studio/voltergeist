# Why voltergeist, and not an existing standard

voltergeist is small on purpose:

- a 16-byte head shaped like RTP's
- samples and events on one clock
- a map sent once
- loss counted and optionally repaired
- **bridges out to the standards people already run**: OSC for Max and Pure Data, 14-bit MIDI for VCV and DAWs,
  DC-coupled audio interfaces and DAC chips for real voltages

A studio that speaks OSC or MIDI joins without writing a line of voltergeist. A studio that wants the whole chain gets a
C header and a JavaScript module that agree byte for byte.

Read on 2026-12-06 unless marked: RFC 3550, RFC 2198 and OSC 1.0 in full, and the Network MIDI 2.0 (UDP)
specification's overview and release date. The AES67, Dante and AVB / Milan rows are from their public descriptions, not read from
their specifications. The prior art at the end is from the projects' own pages on the dates given.

## The comparison

Many standards can carry control signals, and each is the right choice for some jobs. One row per protocol: what it
does well, and what is missing or costly when the job is CV.

| Protocol | Main features | Issues with CV |
| --- | --- | --- |
| Raw serial or custom UDP | The simplest baseline: your own bytes over a cable or in datagrams, nothing to agree on but your own code. | Every project reinvents timestamps, loss counting, channel meaning and what plays when data is late, and no other tool can read it. |
| MIDI 1.0 | Notes, controllers and clock between instruments, understood almost everywhere. | 7 bit controllers (14 bit only as CC pairs), and no timestamps: a value plays when it arrives. |
| MIDI 2.0 | Notes and controllers at 32 bit resolution, with jitter reduction timestamps; Network MIDI 2.0 over UDP since 2024. | Values are events, not a sampled stream: no sample rate, and no rule for what plays when data is late. Little supported yet. |
| OSC | Addressed messages between creative software, with timed bundles and any number type. | No clock synchronisation, batching, numbering or playout: each pair of programs settles timing and loss its own way. |
| RTP | Timestamped media streams on IP networks, with sequence numbers and an established ecosystem. A credible alternative. | No payload format for many channels of sampled control values, one session per medium, and it needs IP: not a USB serial link to a microcontroller. |
| RTCP | Reception reports and clock mapping alongside an RTP stream. | Comes only with RTP, as a second protocol beside the values. |
| USB Audio | Many channels at audio rates from one computer, sample accurate. | Needs a DC-coupled interface for CV, and reaches only as far as one USB cable. |
| AES67 | An open standard for audio over IP: RTP streams on a PTP clock, interoperable between vendors. | Audio semantics: no gates or notes as events, and voltages need a DC-coupled output stage. 24 bit at 48 kHz is about 1.15 Mbit/s a channel, and PTP and multicast are heavy for a microcontroller. |
| Dante | Audinate's audio network, the most widely installed, with discovery and routing; it can also run an AES67 mode. | Proprietary: endpoints need Audinate's licensed modules, chips or software. Audio only, with no event model, and a DC-coupled output stage for voltages. |
| AVB / Milan | IEEE 802.1 audio and video bridging with reserved bandwidth and bounded latency; Milan is the Avnu interoperability profile. | Needs AVB-capable switches and endpoints, Ethernet only. Audio semantics, no gates or notes as events, and a DC-coupled output stage for voltages. |
| Ableton Link | Shared tempo, beat and phase between music applications on a network. | Tempo and phase only: no channel values. |
| SLIP or COBS | Framing for a byte stream such as a UART: where one packet ends and the next begins. | Framing only: no timing, numbering or channel meaning. voltergeist uses COBS with a CRC-16 on a raw UART (PROTOCOL.md 1.1). |

If one computer drives your modular directly, a DC-coupled audio interface is the simpler choice, and you do not need
voltergeist.

voltergeist carries control only. The instrument's sound back to the player is audio, and goes over WebRTC, JackTrip or
SonoBus ([hardware page](https://voltergeist.positron.studio/hardware/#return)).

MIDI can also travel inside voltergeist. MIDI frames carry the messages on the same clock as the CV, so notes and
modulation stay aligned at the receiver.

RTP is a close relative. voltergeist uses its own framing so that small embedded receivers and links that are not IP
work too.

## What it has to do

1. **Continuous values at a declared rate**, 500 Hz to 2 kHz per channel, not only when something changes.
2. **Events at exact times**, a gate edge to the microsecond, not quantised to a sample grid.
3. **A shared clock**, so the receiver plays every value a fixed delay after it was made, and network jitter disappears
   into that delay.
4. **Loss you can count and survive**: a sequence per sample, optional repeats of the previous samples.
5. **Meaning on its own channel**: which node and port a channel is, its unit, range and volts per octave, sent once.
6. **Small enough for a microcontroller and a browser**: a C header with no allocation, and a JavaScript module.

## The standards

### RTP (RFC 3550) and its companions

What it gets right: almost exactly our head.

- a version and a payload type
- a sequence number
- a timestamp in the payload's own sample units
- a source id per stream (SSRC)
- an extension mechanism

RTCP, its companion, maps the timestamp to wall clock and sends back loss and jitter reports. RFC 2198 adds redundancy.
RFC 6295 (RTP-MIDI, Apple's network MIDI) adds a recovery journal for MIDI.

Why not as it is:

- It wants one session per medium (*"Separate audio and video streams SHOULD NOT be carried in a single RTP session"*).
  A studio's CV and its gates would be two sessions on two ports.
- RTCP is a second protocol to run.
- It is big endian where every machine in play is little endian.
- No RTP payload format describes many channels of sampled control values with their meaning.

What we took:

- the head's shape
- the source id per stream
- the extension flag with a length in 32-bit words
- the receiver report: fraction lost, cumulative lost, highest sequence, jitter
- redundancy as repeating earlier samples. This is simpler than RFC 2198, because our samples are numbered one by one.

### OSC 1.0

What it gets right: every music tool speaks it (Max, Pure Data, TouchDesigner, vvvv, VCV through plugins). It has typed
values, bundles and NTP timetags, and a blob can carry any bytes.

Why not as it is:

- The OSC 1.0 document says it outright: *"OSC does not provide any mechanism for clock synchronization"*.
- There is no sequence number and no versioning.
- There is no discovery in 1.0. OSCQuery is a separate document.
- Its transport section is two sentences.
- Every message repeats its address as a padded text string, which is heavy at 1 kHz on many channels.

What we took: OSC is the **bridge**, not the wire. A voltergeist receiver plays values out on the shared clock and sends
plain OSC to tools on the same machine, at a capped rate per channel (`receive --osc`, `--osc-steady`).

A note from experience: our first OSC test into VCV Rack crashed Rack four times. The protocol was not at fault. The
receiving plugin, trowaSoft cvOSCcv, has two unlocked paths:

- it reads its message queue from the audio thread without a lock
- it walks its module list from the network thread without one

This was read from its source (positron `research/trowasoft-cvoscv-crash-2026-12-06.md`). That is why a voltergeist
receiver caps its OSC rate and why VCV gets MIDI instead.

### MIDI 1.0, 14-bit MIDI, MIDI 2.0 and Network MIDI 2.0

What it gets right: everything has MIDI in.

- 14-bit controllers, NRPN and pitch bend give 16,384 steps, about 0.6 mV over 10 V. A 14-bit controller is a coarse CC
  and a fine CC 32 higher.
- MIDI 2.0's Universal MIDI Packet has 32-bit controllers, per-note controllers and jitter reduction timestamps.
- Network MIDI 2.0 (UDP), released 2024-11-06, adds sessions and discovery.

Why not as it is: MIDI is events, not a sampled signal.

- A CV is sent only when it changes, with no rate, so a receiver cannot tell a held value from a lost one.
- MIDI 1.0 has no timestamps, so network jitter lands on the voltage.
- MIDI 2.0 over the network is new, little supported, and still event shaped. No vintage synth speaks it.

What we took:

- MIDI as an **output** (`receive --midi`), so VCV Rack, a DAW or an Expert Sleepers FH-2 gets it. Each channel goes out
  as a 14-bit CC pair, pitch bend or NRPN, and events as notes.
- The idea of exact event timestamps.

voltergeist can now carry any MIDI message timed on the shared clock (a MIDI frame, PROTOCOL.md 4.4). MIDI stays at the
edges.

### AES67, Dante, JackTrip: CV as audio

What it gets right: a DC-coupled audio interface (an Expert Sleepers ES-8, ES-9 or NTX-8CV) turns audio channels into
voltages, 24 bit at 48 kHz. So audio-rate modulation works, and JackTrip or SonoBus carries it.

Why not as it is:

- 1.15 Mbit/s per channel uncompressed.
- Two audio interfaces' buffers in the path.
- A dropout is a step in a pitch CV.
- Opus or WebRTC's voice processing would mangle DC.

It is the right tool for the few channels that must be audio rate, and the wrong one for twenty knobs.

What we took: nothing in the wire. voltergeist can drive an NTX-8CV as an output, and the two can run side by side on
one clock.

### Ableton Link

Tempo, beat and phase between apps on a network. It keeps a band in time. It carries no control values. A voltergeist
stream can sit beside it.

## Prior art

- **[Patchwerk](https://resenv.media.mit.edu/pubs/papers/2012-NIME-MAYTON.pdf)** (MIT Media Lab, NIME 2012): a museum
  modular played from browsers, with a voltage range per output. The closest precedent, with no clock, sequence numbers
  or playout buffer.
- **Play-a-Synth** and **Stompenberg FX**: real hardware played remotely, its sound streamed back.
- **Network CV modules** ([20N02](https://nime.org/proceedings/2019/nime2019_paper079.pdf), Rebel Technology's Open Sound
  Module, Instruō Aithēr, Instruments of Things 2.4SINK): OSC, MIDI or a WebSocket over Wi-Fi, none with timestamps. The list is on
  the [hardware page](https://voltergeist.positron.studio/hardware/#others).
- **[midiMESH](https://github.com/nanassound/midimesh_esp32)** (Nanas Sound, FOSDEM 2026): ESP32 controllers sending 7 bit MIDI
  CC in UDP broadcasts, about 7 times a second, with no clock.
- **Play My Synth** (ECCM): where voltergeist started. Its relay test measured UDP against WebSocket on emulated bad
  lines.

More: [notebook/prior-art.md](notebook/prior-art.md), and the 28 item survey with links,
[research/prior-art-2026-12-06.md](research/prior-art-2026-12-06.md).
