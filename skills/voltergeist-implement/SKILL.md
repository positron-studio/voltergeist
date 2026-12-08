---
name: voltergeist-implement
description: 'Load before writing a voltergeist sender or receiver in another language or on a board (Python, Rust, C++, a microcontroller, a plugin host), before checking an implementation against the vectors and the 39 behavioural traces, or before claiming one conforms.'
---

# Implementing the protocol

Where the files are: in a clone, at the paths below. In an installed package, `PROTOCOL.md`, `c/voltergeist.h` and
`vectors/` are under `node_modules/voltergeist/`. The minimal sender and receiver, `c/example.c` and the trace runners
are in the repository only: https://github.com/positron-studio/voltergeist.

`PROTOCOL.md` is normative and the only source of truth; the JS in `src/` is the reference implementation and
`c/voltergeist.h` the second one. Read the protocol section for the task, not a library. When the two disagree with the
protocol, the protocol wins and the disagreement is a bug to report.

## Where to read, by task

| task | PROTOCOL.md |
| --- | --- |
| byte order, the u16 length prefix on TCP or USB serial, COBS plus CRC-16 on a raw UART | 1, 1.1 |
| largest frame (65,535 bytes) | 1.2 |
| the 16 byte head: version, type, flags, stream, seq, clock | 2 |
| extensions, and skipping what you do not know | 2.1, 2.2, 2.3 |
| the type table | 3 |
| SAMPLES (formats, I and R flags, offsets) | 4.1 |
| EVENTS (kinds, sent twice) | 4.2 |
| MAP (the JSON keys, lifecycle, map id 0) | 4.3 |
| MIDI frames, SysEx off by default | 4.4 |
| HELLO, PING, PONG, CLOCK, REPORT | 5.1 to 5.5 (the clock estimator is 5.3) |
| playout at a fixed delay, hold or interpolate | 6 |
| clamp, slew and start values | 6.1 |
| order, repeats, seq extension | 6.2 |
| stale and forget timeouts, restart, fallbacks | 6.3 |
| state carried by events and closing it on loss | 6.4 |
| clock offsets and slewing corrections | 6.5 |
| bounds a receiver must hold | 6.6 |
| what a sender must do; transports | 7, 7.1 |
| what "conforms" means; traces; profiles | 8, 8.1, 8.2 |
| a minimal sender and receiver walked through (not normative) | Appendix A |

## Start from these

- `docs/minimal-send.mjs`: the smallest sender, one channel at 100 Hz with a MAP, using the library.
- `docs/minimal-receive.mjs`: a core receiver's parts in about 100 lines with **no library**, written from
  PROTOCOL.md alone. Its `parseFrame` is checked against the SAMPLES, MAP, head reject and skip vectors by
  `test/minimal.test.mjs`. It holds rather than interpolates, guesses the offset from transit and has no lifecycle,
  timeouts or limits, so it is **not** a conforming core receiver. Port it, then add what section 8.2 lists.
- `c/example.c`: encode one SAMPLES frame and decode it with the C header (`make example` prints `encoded 40 bytes`
  and the values; RUN in a container 2026-12-07).
- `c/voltergeist.h`: when the target can take C or C++, include it instead of porting (`c/README.md`).

Run the pair against each other (RUN 2026-12-07):

```sh
node docs/minimal-receive.mjs 39211               # terminal 1: prints "0.50 s  127.0.0.1:<port>/7 knob  2.948"
node docs/minimal-send.mjs 127.0.0.1:39211        # terminal 2
```

`npx voltergeist send --to 127.0.0.1:<port> --gate` is a full sender to test a receiver with (PING, CLOCK, MAP,
SAMPLES, EVENTS); `npx voltergeist receive --port <port>` is a full receiver to test a sender with: it prints lost, late
and the offset source per stream, and sends REPORTs back.

## Profiles: claim only what you implement whole (PROTOCOL.md 8.2)

- **Core sender**: SAMPLES of one stream, seq numbered, monotonic clock, f32 or i16, map id 0 with the I flag on
  multi-sample frames (or a MAP). Conforms when it encodes the `valid.json` SAMPLES vectors of its formats byte for byte.
- **Core receiver**: decodes every head, skips unknown types and extensions, plays SAMPLES with and without a MAP,
  takes the offset from CLOCK or the smallest transit, extends seq and drops repeats, holds frames for their map
  within a bound, plays at a fixed delay with hold, follows the MAP lifecycle, applies stale and forget, fallbacks,
  restart and the offset slew, and applies its own limits with start values when it drives hardware. Conforms when it
  passes **every defined `core` trace** and decodes every SAMPLES, MAP and CLOCK vector.
- Optional, each on top of core: **events** (every `events` trace), MIDI (the MIDI vectors), clock exchange, report,
  redundancy (the R vectors), relay, serial.
- A sender behind a relay handles HELLO role 4 (`hello-clash`): new random id, MAP again. A relay refuses the later
  source on an id and tells it (PROTOCOL.md 2); reference `src/clash.mjs` and `tools/relay.mjs`.

## The vectors (PROTOCOL.md 8)

`vectors/*.json`, built by `vectors/make.mjs` from the protocol's tables with its own byte writer (not the reference
encoder checked against itself). Counted 2026-12-07:

| file | entries | your reader or writer must |
| --- | --- | --- |
| `valid.json` | 39 | decode `hex` to exactly `frame`; a writer encodes `frame` to exactly `hex` (skip `decodeOnly` entries) |
| `skip.json` | 3 | skip as an unknown type, not reject |
| `reject.json` | 92 | reject; matching `error` is recommended, not required (check order is not normative) |

Entries: valid `{ name, about, hex, frame, decodeOnly? }`, skip `{ name, about, hex, type }`, reject
`{ name, about, hex, error }`. Hex is lowercase, no spaces.

## The 39 traces (PROTOCOL.md 8.1)

`vectors/traces.json`: 39 traces (36 defined, 3 limitation, 0 pending; 28 `core`, 11 `events`). Each is
`{ name, status, profile, spec, about, config, steps }`. Configure your receiver from `config` (delay, mode,
eventLate, bounds, closeOnLoss, stale, forget, fallbacks, limits, restartBack, offsetSlew, offsetStep; times in
microseconds), then run `steps` in order on one virtual clock (`at`, microseconds, never decreasing):

| step | do | compare to `expect` |
| --- | --- | --- |
| `hex` | decode and hand the frame in at `at` | `map`, `data`, `held`, `clock`, `ignored`, or `reject:<reason>` |
| `read: <stream>` | read that samples stream at `at` | `{ values, state }`, state `ok`, `hold`, `gap` or `empty`; values within 1e-6 |
| `due: <stream>` | take the events due at `at` | list of `{ t, channel, kind, note, value }`, in order |
| `probe: <stream>` | inspect its buffers | `{ samples, events, held, stale }` |

`test/trace-run.mjs` is the reference harness (`runTrace`, `compareStep`): copy its comparison rules exactly.

- JS: `npm test` runs every trace through `src/receiver.mjs` (`test/traces.test.mjs`).
- C: `cd c && make trace` through `c/trace.c` and `c/trace-rx.h` (RUN in a container 2026-12-07: `39 of 39 defined
  and limitation traces pass (28 of 28 core) ... 373 steps, 0 failed`).
- A new language: port `trace-run.mjs` and run it over `traces.json` in your own test suite.

Matching the limitation traces says you behave as the reference does today. It is not required.

## Prove the check can fail (do this before claiming a pass)

A harness that cannot fail proves nothing. Break one rule on purpose and see the trace that pins it go red:

- JS does it in `test/traces.test.mjs` ("sabotage"): `closeOnLoss: false` must fail `lost-note-off` and
  `gate-closed-on-silence`; `stale: Infinity` fails `sender-restart-same-id`; `offsetSlew: 0` fails
  `clock-step-backwards`; equal-clock events fired newest first fail `equal-timestamps-events`.
- C: `-DTR_SABOTAGE` fails `sequence-wrap-reordered-first`; `-DTR_SABOTAGE_LOSS` fails `lost-note-off`,
  `lost-gap-next-event` and `gate-closed-on-silence` (both RUN 2026-12-07, exit 1). Detail:
  `skills/voltergeist-develop/c-tests.md`.
- For yours: switch off one behaviour (closing state on loss, the stale timeout, the offset slew) behind a flag, run
  the traces, and record which ones failed. Report the pass count **and** the sabotage result together.

## Rules

- Never invent behaviour the protocol does not state; if it is silent, say so and point at the section.
- Report conformance as "passes N of the M defined traces of profile P", with the date and the sabotage result.
- A clamp in software is not electrical protection; a board driving hardware still needs limits with start values
  (6.1).
