# Laptop to a Raspberry Pi over UDP

**Outcome:** a laptop sends 8 channels at 1 kHz to a Raspberry Pi on the same network; the Pi plays them out on the
laptop's clock and reports back loss and lateness. From there the Pi can drive OSC, MIDI or a DAC.

**State:** measured 2026-12-06: an M2 Pro laptop on Wi-Fi to a Raspberry Pi 4 on Ethernet, 30 s runs, 30,006 samples,
**0 lost**; late 0.56 % at a 20 ms delay and 0.02 % at 40 ms (`notebook/measurements.md`).

## Prerequisites

- Node 22 or newer on both machines (tested: Node 25.9 on the laptop, Node 24.21 on the Pi).
- The repository on both (`git clone https://github.com/positron-studio/voltergeist`, or copy the folder).
- Both on the same network, and UDP port 9100 open on the Pi.

## Setup

On the Pi:

```sh
node tools/receive.mjs --port 9100 --delay 40
```

On the laptop, with the Pi's address:

```sh
node tools/send.mjs --to <pi address>:9100 --rate 1000 --channels 8 --batch 10
```

## Expected result

The sender prints once a second, and after the first second its report from the Pi reads `lost 0`:

```text
send: 3001 frames (0 dropped by --loss), 30006 samples, clock 1.703 ms rtt 2.988, report lost 0 (0.0 % now), recovered 0, late 6, jitter 0.67 ms
```

The Pi prints the same stream, with `offset ... (clock)`: the sender measured the offset between the two clocks from
the Pi's answers to its pings.

## Troubleshooting

- **The sender says `no report yet`:** nothing comes back from the Pi. Check the address, and that a firewall lets UDP
  9100 in.
- **late climbs:** raise `--delay` on the Pi. Over Wi-Fi 40 ms was nearly clean; 20 ms was not.
- **lost climbs:** add `--redundant` on the laptop: each frame repeats the previous batch, for twice the bytes.

## Next

Add `--osc 127.0.0.1:9000` on the Pi for an OSC host, or `--mcp4728` for a DAC (`hardware/README.md`; not yet wired).
The flags: `docs/develop.md`.

## Limitations

- Same network only: across the internet the two cannot reach each other without a relay, and the UDP tools do not
  speak to the WebSocket relay without `tools/bridge.mjs`.
- No authentication or encryption.
