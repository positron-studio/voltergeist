# Browser to browser through the relay

**Outcome:** a test signal sent from one browser plays out in another, on the same machine or on another continent,
with the loss and lateness counted.

**State:** tested 2026-12-06. `node web/check.mjs` runs exactly this in headless Chrome 158 on macOS, through the
public relay, and checks every frame (52 of 52 on the second run that day). By hand: the live demo on the Tools page is the same
path in one tab.

## Prerequisites

- Two browser windows or two devices, any current browser.
- The internet: both pages connect to positron's relay, `wss://ws.positron.studio`, a WebSocket room on Cloudflare.

## Setup

1. Open https://voltergeist.positron.studio/tools/. The page picks a random room and puts it in both links.
2. Open **Receive**. Copy its address if the other end is another device: the room is in it.
3. Open **Send** with the same room, and press **Start**.

## Expected result

Within a second the receive page shows a stream named `browser` with four channels whose bars move (ramp, sine, square
and a fourth ramp), *received* climbing by about 1,000 a second, *lost* at 0 and *late* small. Over the relay the
receive page waits 80 ms before playing each sample; *age p95* shows how old samples were on arrival.

## Troubleshooting

- **Nothing arrives:** the two pages are in different rooms. Compare the `room=` in both addresses.
- **late climbs:** the relay is slower than the delay. Add `&delay=150` to the receive page's address.
- **connection closed:** the relay dropped the socket; reload the page.
- **The send page stops in a background tab:** browsers slow timers in hidden tabs. Keep it in front.

## Limitations

- One receive page per room: a second one corrupts the first one's clock estimate.
- The relay is TCP: one slow packet holds up the ones behind it, so the delay needed varies (45 ms median first sample
  age, up to 170 ms in one run; `notebook/measurements.md`).
- No authentication: anybody who knows the room's name can join it.

## Source

`web/send.html`, `web/receive.html`, `web/check.mjs`. The pages: `web/README.md`.
