# Measurements

What was measured, when, on what. The public pages quote these numbers and link here. Each section keeps the words it
was written with; nothing was rerun to make it fit.

## Laptop to a Raspberry Pi 4 over UDP, 2026-12-06

Run during the website rewrite. Sender: the Apple M2 Pro laptop on Wi-Fi, Node 25.9. Receiver: a Raspberry Pi 4 Model B
on Ethernet on the same home network, Node 24.21, the repository's `src/` and `tools/` copied to a temporary folder.
1 kHz, 8 channels f32, batch 10, 30 s per run:

```sh
node tools/receive.mjs --port 9100 --delay 20 --seconds 33                                   # on the Pi
node tools/send.mjs --to <pi address>:9100 --rate 1000 --channels 8 --batch 10 --seconds 30  # on the laptop
```

| receiver delay | samples | lost | late | jitter | round trip |
| --- | --- | --- | --- | --- | --- |
| 20 ms | 30,006 | 0 | 169 (0.56 %) | 0.76 ms | 3.0 to 3.1 ms |
| 40 ms | 30,006 | 0 | 6 (0.02 %) | 0.67 ms | 3.0 ms |

Late samples were not played (held over), which is what the delay is for: over Wi-Fi, 20 ms is tight and 40 ms is
nearly clean. One run each; Wi-Fi varies.

## Loopback on one machine, 2026-12-06

From the README as it was (Stage 1).

```sh
node tools/receive.mjs --port 9100 --delay 20          # terminal 1: prints each stream once a second
node tools/send.mjs --to 127.0.0.1:9100 --gate         # terminal 2: ramp, sine, square on 4 channels at 1 kHz, a gate
node tools/measure.mjs --seconds 30                    # or both at once, with a summary
node tools/measure.mjs --seconds 30 --loss 2 --redundant --delay 30    # drop 2 % of frames, watch redundancy recover them
```

Measured on an Apple M2 Pro laptop, Node 25.9, 2026-12-06, 30 s per run at 1 kHz, 4 channels f32, batch 10, playout
delay 20 ms unless noted. Delay is from a sample's clock to its arrival, so it includes the batch wait (up to 9 ms):

| run | lost | recovered | late | delay p50 / p99 / max ms | jitter ms | bytes/s |
| --- | --- | --- | --- | --- | --- | --- |
| clean | 0 of 30,007 | 0 | 4 | 5.81 / 10.90 / 22.89 | 0.54 | 19,018 |
| `--loss 2` | 530 (1.77 %) | 0 | 0 | 5.74 / 10.87 / 19.38 | 0.58 | 18,682 |
| `--loss 2 --redundant` | 0 | 540 | 31 | 5.65 / 15.23 / 22.20 | 0.72 | 34,396 |
| `--loss 2 --redundant --delay 30` | 10 (0.03 %) | 550 | 0 | 5.66 / 15.15 / 22.03 | 0.68 | 34,500 |

A full batch of redundancy doubles the sample bytes and needs one more frame period of delay; the 10 lost in the last
row are two consecutive frames dropped, which one frame of redundancy cannot cover.


## Browser pages through positron's relay, 2026-12-06

`node web/check.mjs`, two runs during the website rewrite, the M2 Pro laptop on Wi-Fi, both pages in one headless
Chrome, through `wss://ws.positron.studio` in a random room, receive page delay 80 ms:

| run | checks | late | jitter | first sample age at arrival p50 / p95 / max |
| --- | --- | --- | --- | --- |
| 1 | 50 of 52 | 16 of 3,024 | 6.63 ms | 45.9 / 61.5 / 87.7 ms |
| 2 | 52 of 52 | 145 of 3,004 | 10.15 ms | 45.0 / 87.8 / 172.6 ms |

The relay is TCP (WebSocket): a slow packet holds up everything behind it, so the tail is long and varies run to run.
The two failures of run 1 were not printed by the summary line kept here.

## MCP4728 writes from Node on a Pi 4, 2026-12-06

From the README as it was ("Out to hardware"). No DAC was attached.

Each write is a Multi-Write command (MCP4728 datasheet DS22187E, section 5.6.2) carrying VREF, gain and the 12 bit
code for every routed channel, with UDAC 0: each output updates as its own three bytes arrive, so the LDAC pin is not
needed and a chip that lost power comes back with the right reference on the next write. The four outputs update up to
about 0.2 ms apart at 400 kHz (0.8 ms at 100 kHz), well under a sample at 1 kHz. Node cannot issue the `I2C_SLAVE`
ioctl without a native module, so each write spawns `i2ctransfer`, one at a time, and writes that arrive while one
runs are coalesced to the latest. MEASURED on the Pi 4 (2026-12-06, bus at 400 kHz, nothing attached at 0x60): about
**236 processes a second** completed, against 257 a second spawning `/bin/true`, so the process is the limit, not the
bus (13 bytes take 0.3 ms at 400 kHz). The default cap of 200 writes a second sits under it. A missing `i2ctransfer`,
a missing `/dev/i2c-N`, no chip answering or a hung bus is printed once, in words, and playout carries on.


## The Pico 2 W and the VCV module

Their measurements stay with their code: `firmware/pico/README.md` (on a Pi 4 over USB, and from Chrome on the studio
Mac) and `plugins/vcv/README.md` (unit, stress and headless Rack runs in containers).
