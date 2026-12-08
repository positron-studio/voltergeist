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
| UDP multicast | small, worth doing | One sender, many receivers on a LAN with no relay. Node supports it. Answers "several receivers on one stream", which the README lists as not supported |
| MIDI SysEx | worth a plan | Frames inside SysEx messages ride any MIDI cable or USB MIDI interface. Costs: 7 bit packing (8 bytes become about 9.2), DIN at 31,250 baud is about 3,125 bytes a second, and a device that treats unknown SysEx badly (the Circuit) must never see it |
| Bluetooth LE | not now | GATT notifications carry 20 to 244 bytes, at connection intervals of 7.5 ms or more; browsers have Web Bluetooth (Chrome). A plan if a wireless pedal or wearable is wanted |
| ESP-NOW | not now | ESP32 to ESP32, about 250 bytes a packet, no router. Fits the ESP32 idea on the hardware page if that is built |
| CAN bus | not now | 8 byte frames (64 with CAN FD): a voltergeist frame needs fragmenting. Belongs to cars and industry rigs |
| audio as a modem | no | An audio cable is AC coupled and has no room for a frame format; carry CV as audio through a DC coupled interface instead |
| RTP | no | voltergeist already has its own sequence numbers and clock; RTP around it adds 12 bytes and no behaviour |

## Not settled

- Whether peer to peer beats the relay by as much as expected on real networks (two homes, a phone on 5G). The headless
  check runs both peers on one machine, which shows the mechanism, not the gain.
- Whether to make WebRTC the default once measured.
