# Response to the consolidated review of 2026-12-07

The review is `reviews/consolidated-review-2026-12-07.md`. Every finding was checked against the repository at commit
e90ace6 (SPEC.md 959 lines, the same on GitHub; the review's "457 versus 827 lines" no longer holds). Website items
(homepage, navigation, diagrams) belong to the website workstream and are marked n/a here.

**Classes of finding.** *DONE*: already true, with the section, trace or file that shows it. *OPEN*: confirmed and
not done. *AMBIGUITY*: the text let two implementers differ; now fixed by a doc change below. *LIMITATION*: the
behaviour is stated on purpose. *n/a*: outside this workstream.

**Classes of change** (SPEC.md section 10): *doc* changes no byte and no reader's verdict; *receiver* changes what a
receiver does with frames it accepts; *v1.x* an addition old readers skip; *sender* a new MUST on senders; *v2*
changes the meaning of existing bytes. Every change below is doc or tooling. No wire change, and none is proposed.

**What was run on 2026-12-07** (Apple M2 Pro, macOS, Node 25.9.0): `npm test` 360 of 360 before, 363 of 363 after;
the C core as WebAssembly in a throwaway container (`sh c/wasm/docker.sh`): 8,892 checks pass, 38 of 38 traces pass
(28 of 28 core, 363 steps). No native code was compiled on the host. No hardware was touched: the MCP4728 board has
not arrived, so nothing about DAC output is measured.

## Reconcile table (12 rows)

| row | verdict | evidence |
| --- | --- | --- |
| Interpolation | DONE | SPEC 4.2, 4.3 `interp`, 6, 6.2 equal clocks; traces `step-two-samples`, `step-single-sample`, `interp-hold` |
| Stream lifecycle | DONE; one LIMITATION | SPEC 6.3; traces `sender-disconnect`, `sender-restart-same-id`, `sender-restart-boot-clock`, `stream-forgotten`; `sender-restart-quick` is the stated limitation |
| Initial output and safety | DONE in spec; DAC OPEN | SPEC 6.1 start value, trace `slew-from-start`; DAC behaviour unmeasurable until the board arrives |
| MAP ordering and wrap | DONE; wrap was AMBIGUITY | SPEC 4.3; traces `map-rollback-ignored`, `map-change-keeps-samples`, `map-change-new-shape`; map id wrap now stated (change 2) |
| Duplicate JSON keys | DONE | SPEC 4.3; vector `map-duplicate-keys` (top level, array and nested channel), decoded by `test/vectors.test.mjs` and `c/test.c` (line 537); both pass |
| Stream collisions | DONE in spec; relay OPEN | SPEC 2, HELLO role 4, vector `hello-clash`; the room server lives in positron and `tools/relay.mjs` does not detect clashes |
| Clock correction | DONE; drift LIMITATION | SPEC 6.5; traces `clock-step-backwards`, `clock-step-forward` and the two `-at-once`; offset only, no rate model, stated |
| Persistent events | DONE; panic was AMBIGUITY | SPEC 6.4 closing on loss, five traces in JS and C; MIDI not tracked (LIMITATION); local panic now stated (change 3), reference code OPEN |
| Behavioural conformance | DONE | 38 traces, run today in JS (npm test), C (trace.wasm) and the wasm receiver |
| Navigation and notebook | n/a | website workstream |
| Source on request wording | DONE | grep of site-src, docs, README: none |
| Physical CV proof | OPEN | Pico runs over USB with no DAC; MCP4728 board not arrived |

## P0 and P1

| item | verdict | evidence |
| --- | --- | --- |
| 1 R flag on MIDI | DONE | SPEC 2 flag table; vectors `midi-redundant` (valid), `map-redundant-flag`, `clock-redundant-flag` (reject) |
| 2 Persistent state | DONE; snapshot LIMITATION | SPEC 6.4; STATE snapshot proposed for v1.x in `plans/plan-v1-freeze.md`, not built |
| 3 Lifecycle | DONE | SPEC 6.3 |
| 4 Limits are not safety | DONE | SPEC 6.1, three layers: sender metadata, receiver-local limits, hardware |
| 5 Clock model | DONE | SPEC 6.5 monotonic, offset only, slew and step |
| 6 Asymmetry, resolution versus accuracy | DONE | SPEC 6.5 "Asymmetry" and "Resolution is not accuracy"; 4.1 gives the 0.25 us resolution |
| 7 Several receivers | DONE; clock mixing was AMBIGUITY | SPEC 6.5 promises timing faithful at each receiver, not across them; the clock exchange point now stated (change 4) |
| 8 Self contained timing | DONE | SPEC 4.1: MAP with rate or the I flag is a sender MUST; inference deprecated |
| 9 Interpolation and steps | DONE | as row 1 above |
| 10 Stream identity | DONE | SPEC 2: collision maths (7.3 % at 100), ids scoped by source, relay clash rule |
| 11 MAP lifecycle | DONE | SPEC 4.3 |

Transport profiles: DONE (SPEC 1.2 gives 65,507 bytes for IPv4 UDP and about 1,200 as advice; 7.1 covers no congestion
control, reliable is not realtime with a bounded send queue, serial prefix and COBS with CRC-16). Extensions and
security: DONE (SPEC 2.1: no critical extension ever, a new type instead; transport security MUST beyond a trusted
network; 6.1: receiver limits cannot be changed from the wire).

## Behavioural scenarios (15)

| scenario | verdict | trace |
| --- | --- | --- |
| Reordered samples | DONE | `reordered-samples` |
| Duplicate trigger | DONE | `duplicate-trigger` |
| Lost note-off | DONE | `lost-note-off`, `lost-note-off-policy-off`, `lost-gap-repaired`, `lost-gap-next-event` |
| Sender disconnect | DONE | `sender-disconnect`, `disconnect-fallback-value`, `disconnect-fallback-rest` |
| Clock correction | DONE | the four `clock-step-*` traces |
| MAP reordering | DONE | `map-rollback-ignored` |
| Equal timestamps | DONE | `equal-timestamps-events`, `step-two-samples` |
| Sequence wrap | DONE | `sequence-wrap`, `sequence-wrap-reordered-first` |
| Sender restart | DONE; one LIMITATION | `sender-restart-same-id`, `sender-restart-boot-clock`; `sender-restart-quick` |
| Receiver joins late | DONE | `receiver-joins-late` |
| Excessive future timestamp | LIMITATION | `future-timestamp-bounded`, `future-timestamp-stall`; memory is bounded (SPEC 6.6), a horizon rule is open |
| Network congestion | DONE | `held-bounded`; SPEC 6.6 caps |
| Step-valued channel | DONE | `interp-hold` |
| Unknown critical extension | DONE | `unknown-critical-extension`: there are none by definition (SPEC 2.1) |
| Invalid numeric values | DONE | `invalid-numeric`; reject vectors `clock-nan`, `clock-infinity`, `samples-nan`, `samples-infinity`, `pong-nan`, `map-rate-infinite`, `map-min-infinite` |

## Specification cleanup (10) and the rest

| item | verdict | where |
| --- | --- | --- |
| 1.2 frame versus UDP | DONE | SPEC 1.2 |
| 4.1 ranges | DONE | SPEC 4.1 values, inverted and one sided min and max |
| 4.2 first offset, equal time | DONE | SPEC 4.2, 6.2 |
| 4.3 duplicate keys | DONE | SPEC 4.3 |
| 4.4 SysEx limit | DONE | SPEC 4.4: any MIDI 1.0 message except SysEx over 1024 bytes |
| 5.1 unknown roles | DONE | SPEC 5.1: 5 to 255 valid and ignored |
| 5.2 to 5.4 validation, freshness | DONE; freshness LIMITATION | finite values are rejects; CLOCK has no expiry, stated in 5.4 |
| 5.5 accounting | DONE | SPEC 5.5 counting rules |
| 6 equal time, constraints | DONE | SPEC 6.1, 6.2 |
| 7 pacing, congestion | DONE | SPEC 7.1 |
| Minimal profiles | DONE | SPEC 8.2 core sender, core receiver, optional profiles |
| Minimal sender and receiver from scratch | was OPEN, now DONE | change 6 and 7 |
| Zero copy decoding in C | DONE, true | `c/voltergeist.h` line 57: decoded bodies point into the buffer |
| Normative versus history | was OPEN, now DONE | change 1 |
| npm manifest private | was OPEN, now DONE | change 8 |
| CLI entry point, `--help` | was OPEN, now DONE | changes 9 and 10 |
| Two terminal quickstart with output | DONE | README quickstart (captured 2026-12-06); the minimal pair captured 2026-12-07 |
| RTP comparison | not done | not a migration; the review's own gate, left for when a real question needs it |

## What changed

| # | change | class | files |
| --- | --- | --- | --- |
| 1 | SPEC sections 10 to 13 (decisions, C core rules, v1.x additions, review, freeze) moved verbatim; SPEC keeps a section 10 with the change classes and a pointer. The move was checked with `diff` against commit 5a33ade | doc | `SPEC.md`, `notebook/spec-history.md` (new), `notebook/README.md` |
| 2 | Maps are ordered by clock, never by id, so nothing wraps; a sender that used all 65,535 ids starts a new stream id | doc | `SPEC.md` 4.3 |
| 3 | Panic: none on the wire, a hardware receiver SHOULD offer a local one; the reference receivers have none yet | doc | `SPEC.md` 6.4 |
| 4 | The clock exchange is between two peers; several receivers answering one sender's PING mix their answers, which is why the tools run one receiver per room | doc | `SPEC.md` 6.5 |
| 5 | Status paragraph and 8.1 no longer point at the moved sections | doc | `SPEC.md` |
| 6 | Appendix A, not normative: a core sender, a worked 40 byte SAMPLES frame (checked against `encode`), and the six steps every receiver has | doc | `SPEC.md` |
| 7 | A receiver written from SPEC.md with no library, checked against every SAMPLES and MAP vector and the head and SAMPLES rejects; sabotage: removing its offset check fails the test (`samples-irregular-first was accepted`) | tooling | `docs/minimal-receive.mjs`, `test/minimal.test.mjs` |
| 8 | `package.json` no longer private, with `bin`, `files`, `description` and `repository`. Not published. A local `npm pack` install ran `npx voltergeist send` into `receive`: 2,003 samples, 0 lost | tooling | `package.json` |
| 9 | `--help` and `-h` on send, receive, measure, bridge and relay print the usage comment and defaults; an unknown flag is warned about | tooling | `tools/args.mjs`, the five tools |
| 10 | `voltergeist <tool>` dispatcher; sabotage: disabling `--help` fails its test | tooling | `tools/cli.mjs`, `test/tools.test.mjs` |
| 11 | A flaky test (a UDP frame sent before the receiver bound its port) now waits for a PONG | test | `test/tools.test.mjs` |
| 12 | WHY.md said a u16 prefix replaces SLIP or COBS; COBS with CRC-16 has been the raw UART framing since 2026-12-06 | doc | `WHY.md` |
| 13 | README: stale counts (363 tests; 8,892 C checks and 38 traces), the `voltergeist` command, `--help`, the minimal receiver with its captured output | doc | `README.md` |

Changes 7 to 11 were committed as 5a33ade.

## Still open, and why

- **The DAC.** The laptop, USB, Pico, DAC and CV run, the review's highest priority, waits for the MCP4728 board.
- **Relay clash detection.** The room server is positron's; `tools/relay.mjs` forwards and does not detect.
- **A panic in the reference receivers.** It needs the JS receiver, the C trace receiver, a trace step and the wasm
  module; specified as a SHOULD, not built.
- **Deferred in `plans/plan-v1-freeze.md`:** the STATE snapshot (v1.x), a future timestamp horizon, a rate estimate.
- **MIDI lost state.** MIDI streams are not tracked by closing on loss; a receiver MAY send its own all notes off.
- **Several receivers in the tools.** One per room until the clock exchange is per receiver.
- **Breaking wire changes:** none proposed.
