# Plan: WebRTC data channels as a carrier, and the other carriers considered

Asked 2026-12-08: *"webrtc ??"*, then *"plan and do"*, and *"other transports?"*.

## Why WebRTC

A browser cannot open a UDP socket. Today a browser reaches anything through a WebSocket, which is TCP: one lost packet
holds back everything behind it, and the relay adds a hop through Cloudflare. Measured through the relay on 2026-12-06:
first sample age at arrival p50 45 ms, p95 61 to 88 ms, max 88 to 173 ms (`notebook/measurements.md`), so the receive
page plays 80 ms behind.

A WebRTC data channel opened with `ordered: false, maxRetransmits: 0` behaves like UDP: a lost message is gone, a late
one is not waited for. That is the loss model voltergeist already handles (playout delay, repeated samples, R flag). It
also goes peer to peer when the network allows, so the relay hop disappears.

No protocol change: one frame per data channel message, as on WebSocket.

## Design

- **Signalling through the relay room.** The positron relay passes text messages verbatim to everyone in the room,
  sender included, and every voltergeist page and tool already ignores text. A page sends JSON:
  `{ "vg": "rtc", "from": <random id>, "to": <id or absent>, "kind": "hello" | "offer" | "answer" | "ice", "data": ... }`
  and ignores its own `from`.
- **Roles.** The Receive page announces itself (`hello`) when its socket opens and again when it hears a sender's
  `hello`. The Send page makes the offer to the receiver it heard. One receiver per room, as today.
- **The channel.** `createDataChannel('vg', { ordered: false, maxRetransmits: 0 })`, `binaryType = 'arraybuffer'`.
- **Switching.** Frames go over the WebSocket until the channel is open, then over the channel only, so nothing is
  doubled. The receiver answers PING with PONG on whichever carrier the PING came. If the channel closes or fails, the
  sender goes back to the WebSocket.
- **ICE servers.** STUN only: `stun:stun.cloudflare.com:3478`. No TURN in step 1: Cloudflare's TURN needs credentials
  minted by a server, which is a Worker change. Without TURN a network that blocks UDP never opens the channel, and the
  page stays on the relay, which is the fallback.
- **Opt in first.** `?carrier=webrtc` on both pages. The pages show the carrier in use (`relay` or `webrtc`). Default
  stays the relay until measurements say otherwise.

## Result, 2026-12-08

Steps 1 to 4 are built and deployed. `node web/check.mjs --only webrtc`: 22 of 22, three runs, the channel open 0.4 to
0.6 s after the send page loaded. Against relay runs the same hour, both pages in one headless Chrome on the M2 Pro:

| | jitter | first sample age, max above p50 |
| --- | --- | --- |
| WebRTC | 2.0 to 2.4 ms | 8 to 10 ms |
| relay | 3.2 to 5.6 ms | 21 to 44 ms |

The absolute ages over WebRTC read slightly negative in two runs. The clock offset is first estimated over the relay, then
over the channel, and the receiver slews a correction at 1 ms a second, so a short run ends mid slew. Jitter and the
spread do not depend on the offset. The VPN app was running and the default route read en0; the channel opened anyway,
both peers on one machine.

## Steps

1. `web/rtc.mjs`: the signalling and the channel, shared by both pages. No DOM.
2. Send and Receive pages: `?carrier=webrtc`, the carrier shown in the status table and in `window` state for the check.
3. `web/check.mjs`: a WebRTC run of the same two pages, checking that the carrier became `webrtc`, every frame arrived,
   and the first sample age, beside the relay run.
4. The transports page: WebRTC as a carrier, with what was measured and its limits.
5. Later, not in this step: Node and the Pi (`node-datachannel`, a native module), TURN through a Worker, VCV.

## Limits, known before building

- No TURN: behind a VPN or a firewall that drops UDP the channel does not open, and the page stays on the relay. This
  project has measured that failure shape for media (positron CLAUDE.md, the VPN section): the handshake succeeds and
  nothing arrives.
- Headless Chrome with no capture permission offers one host candidate. On this machine with the VPN up, a loopback
  between two peers in one tab sat in `checking`. Two pages in one Chrome may meet the same.
- A data channel message can be up to about 256 KB in Chrome, far above voltergeist's advice of 1,200 bytes a frame.
- Node has no WebRTC: the CLI, the Pi receiver and VCV cannot join until step 5.

## Other carriers considered

| carrier | verdict | why |
| --- | --- | --- |
| WebTransport datagrams (HTTP/3) | later | Unreliable datagrams from a browser to a server, like this plan without the peer to peer part. Needs an HTTP/3 server; Cloudflare Workers do not accept WebTransport today (to check before building) |
| UDP multicast | **done 2026-12-08** | `send --to <group>`, `receive --group`, a clock estimate and CLOCK per receiver; two receivers in containers, 0 lost (docs/cli.md) |
| MIDI SysEx | worth a plan | Frames inside SysEx messages ride any MIDI cable or USB MIDI interface. Costs: 7 bit packing (8 bytes become about 9.2), DIN at 31,250 baud is about 3,125 bytes a second, and a device that treats unknown SysEx badly (the Circuit) must never see it |
| Bluetooth LE | not now | GATT notifications carry 20 to 244 bytes, at connection intervals of 7.5 ms or more; browsers have Web Bluetooth (Chrome). A plan if a wireless pedal or wearable is wanted |
| ESP-NOW | not now | ESP32 to ESP32, about 250 bytes a packet, no router. Fits the ESP32 idea on the hardware page if that is built |
| CAN bus | not now | 8 byte frames (64 with CAN FD): a voltergeist frame needs fragmenting. Belongs to cars and industry rigs |
| audio as a modem | no | An audio cable is AC coupled and has no room for a frame format; carry CV as audio through a DC coupled interface instead |
| RTP | no | voltergeist already has its own sequence numbers and clock; RTP around it adds 12 bytes and no behaviour |

## MIDI SysEx and Bluetooth, noted 2026-12-08, not started

Asked: *"Explain sysex. Other proto? Bt? Midi over bt?"*, then *"Can iphone be one? Or pico2?"*, then *"just add to plan
for now"*. From the MIDI and Bluetooth specs, nothing run.

**SysEx as a carrier.** `F0 7D <data> F7`: `7D` is the non-commercial maker id, data bytes are 7 bit, so every 7 bytes of
a frame pack into 8 (about 14 % more). It rides any MIDI route (DIN, USB MIDI, a DAW port, BLE-MIDI, Web MIDI with the
SysEx permission). DIN at 31,250 baud is about 3,125 bytes a second, roughly 400 samples a second for one channel.
Worth it only when both ends speak voltergeist; standard gear already gets plain MIDI from `receive --midi`. Nothing
goes to the Circuit untested. MIDI 2.0 UMP (SysEx8, Mixed Data Set) carries 8 bit data with no packing, over USB MIDI 2.0
and Network MIDI 2.0, when gear supports it.

**BLE-MIDI** is a standard (Apple, adopted by the MIDI Association): MIDI in BLE packets with millisecond timestamps,
built into macOS, iOS, Android and Linux, partly Windows. Once paired it is an ordinary MIDI port. Connection intervals
of 7.5 to 15 ms, so roughly 10 to 20 ms of latency; a few KB a second.

Three ways, smallest first:

1. **Plain MIDI out over a BLE-MIDI port, the iPhone as the instrument.** No code. Pair the iPhone with the M1
   (Audio MIDI Setup, Bluetooth; on the phone GarageBand's Bluetooth MIDI Devices or a small app such as midimittr;
   which side advertises, confirm on the devices). Then `receive --midi-cmd "midisend <port>"` on the M1 with
   `send --gate` running: a note per gate in GarageBand. Measures what Bluetooth adds. Safari has no Web MIDI, so the
   phone cannot run the Receive page's MIDI output.
2. **The Pico 2 W as a BLE-MIDI device.** Its CYW43439 does BLE; the Pico SDK has BTstack, and open BLE-MIDI code for
   the Pico W exists to port. It pairs with a phone or Mac like a Bluetooth synth and turns MIDI into its DAC outputs.
3. **voltergeist frames over a custom BLE service**, Web Bluetooth in Chrome as the sender. Keeps the timing rules but
   only our pages and firmware speak it. 20 to 244 bytes a notification.

Before Bluetooth on the Pico, Wi-Fi UDP on the same chip is the cheaper step: voltergeist already speaks UDP everywhere,
and the LAN round trip to the Pi measured 3 ms. Firmware builds in a container or on the M1 (this laptop kills locally
compiled binaries). No DAC is wired yet, so outputs cannot be checked until the boards arrive.

## Not settled

- Whether peer to peer beats the relay by as much as expected on real networks (two homes, a phone on 5G). The headless
  check runs both peers on one machine, which shows the mechanism, not the gain.
- Whether to make WebRTC the default once measured.
