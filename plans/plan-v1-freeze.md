# Decisions before freezing v1

What the protocol review of 2026-12-06 (`reviews/spec-review-2026-12-06.md`, answered in
`reviews/spec-review-response-2026-12-06.md`) leaves for the owner.

**Decided 2026-12-06: "As recommended".** The owner accepted every recommendation below. Each section ends with its
status: **DONE** (in PROTOCOL.md, the JavaScript receiver, the C core or the C trace receiver, and the traces, with JS and C
agreeing on all 38 traces) or **deferred** (with the reason). PROTOCOL.md 13.1 lists every change with its class.

Change classes, as PROTOCOL 2.3: **doc** changes no byte; **receiver** changes what receivers do with frames they already
accept (observable, so it goes in PROTOCOL.md and the traces, but no byte changes); **v1.x** is an addition an old reader
skips or ignores; **v2** changes the meaning of existing bytes. v1 is not frozen and nothing is deployed beyond the
owner's own rigs, so a v2-class change costs least now.

The order is the review's: state and lifecycle first, then timing, identity and maps, then profiles and transports.

## 1. Lost state: a gate off or note off that never arrives

Today: the gate stays open, the note sounds, until the next event on that channel (PROTOCOL 6.4, trace `lost-note-off`).
Sending every frame twice makes it rarer, and the 10 ms late rule makes it more likely for a slow gate off.

| option | what | class |
| --- | --- | --- |
| A. receiver policy | on a seq gap in an events stream, or on silence, the receiver closes every gate and ends every note it holds open; owner configurable | receiver |
| B. all off event | a new event kind ("everything on this channel off"), sent periodically or on stop | v1.x, but an old player ignores it and stays stuck |
| C. state snapshot | a new frame type (or a periodic EVENTS frame flagged as state) listing what is on now per channel; a receiver reconciles to it | v1.x |
| D. RTP-MIDI style journal | each frame carries a compact summary of recent state changes (RFC 6295 recovery journal) | v1.x, much more code |

**Recommendation: A now, C next.** A is a few lines in a receiver and fixes the dangerous case (a held note or an open
gate on a dead link) without waiting for any sender. C makes state converge under loss with a bounded cost: one small
frame a second listing open gates and notes, the same rhythm as the MAP re-send. D is the right answer for MIDI at
scale and too much for a microcontroller sender. B alone does not help receivers that predate it.

**Status. A: DONE.** PROTOCOL 6.4 "Closing on loss", setting `closeOnLoss` (on by default), `src/receiver.mjs` and
`c/trace.c`. Loss is a seq gap still missing when the playhead reaches what showed it, a gate or note event dropped
for lateness, silence past the stale timeout, or a detected restart. Traces `lost-note-off`, `lost-note-off-policy-off`,
`lost-gap-repaired`, `lost-gap-next-event`, `gate-closed-on-silence`. MIDI streams are not tracked (a receiver MAY
send its own all notes off). **C: deferred to v1.x**, as recommended, with the proposal below.

**Proposal for v1.x: the state snapshot (option C), not implemented.**

- *Carrier.* An EVENTS frame with a new extension type, `state` (a number to assign from the unassigned range), whose
  presence says "these events are the current state, not new events". An old reader skips the extension and would play
  the events as new ones, which is harmless only for gate on and note on that are already on; so, by item 10, a
  snapshot whose meaning must not be lost is better a **new frame type**, `STATE` (type 5), that an old reader skips.
  This proposal takes the new type.
- *Body.* The EVENTS body layout (m, r 0, map id, m x 12 byte events), so a reader reuses its event parser. Each event
  is one thing that is on now: a gate with its level, or a note on with its velocity and note number. Nothing off is
  listed. `seq` is the stream's next event number at the time of sending (as a MAP's), `clock` the send time; the
  offsets are 0.
- *Rhythm.* Sent every second with the MAP re-send, and at once after any change of state when the sender is idle;
  at most one frame a second otherwise. At 12 bytes an open item, 16 open notes cost 216 bytes a second.
- *Reconciliation.* A receiver compares the snapshot with what it holds open at the snapshot's play time: it closes
  what it holds that is not listed and opens what is listed that it does not hold (a gate on, a note on), then carries
  on. A snapshot whose `seq` is behind events the receiver already fired is stale and ignored, so a snapshot never
  undoes a newer event.
- *What it replaces.* With snapshots, closing on loss can close only what the snapshot says is off, so a held drone
  survives a lost packet; without them closing everything is the safe default.
- *To settle before writing it:* whether MIDI streams get the same (a list of sounding notes per MIDI channel), and
  whether a STATE frame may carry samples channels' values for receivers that joined late.

## 2. Silence and disconnect

Today: a samples output holds its last value forever; JavaScript never forgets a stream; the Pico stops writing its DAC
after 0.5 s, which leaves the DAC at its last code (PROTOCOL 6.3, trace `sender-disconnect`).

| option | what | class |
| --- | --- | --- |
| A. receiver fallback | per output: a timeout and a fallback (hold, a value, or a ramp to a value over a time), set by the instrument's owner; default hold, as today | receiver |
| B. end of stream | a frame (or a MAP key) saying the stream ended on purpose, so a receiver can tell a stop from a failure | v1.x |
| C. stale state | after a timeout the receiver forgets the stream (its seqs, map and buffers), so a later sender on the same id starts clean | receiver |

**Recommendation: A and C, B later.** A is what the review asks for ("configurable fallback for physical outputs").
C also fixes most of item 4 (restart). B is nice to have; it does not help when the network dies.

**Status. A and C: DONE.** PROTOCOL 6.3: a fallback per output channel (hold, a value, or the map's new `rest`
key) after a timeout, the stale timeout (3 s) and the forget timeout (60 s); `createReceiver` options `fallback`,
`fallbacks`, `stale`, `forget`; `c/trace.c`. Traces `sender-disconnect` (now defined), `disconnect-fallback-value`,
`disconnect-fallback-rest`, `stream-forgotten`. **B: deferred** (v1.x later, as recommended; it does not help when
the network dies).

## 3. Output limits

Today: sender clamp and slew, receiver-local limits that win, hardware outside the spec (PROTOCOL 6.1). The first output is
not slewed.

| option | what | class |
| --- | --- | --- |
| A. initial output | a receiver-local start value per channel (and the slew applies from it), so the first sample ramps rather than steps | receiver |
| B. required local limits | a receiver that drives hardware MUST have local limits configured; the map's are advice | doc |

**Recommendation: both.** Neither touches the wire. B says out loud what the hardware owner is responsible for.

**Status. A and B: DONE.** PROTOCOL 6.1: a start value per channel (`limits[].start`, `--limit ...=<start>` in
`parseLimits`, `vg_limit_start` in the C core), and a receiver that drives hardware MUST apply limits of its own, the
map's being advisory. Trace `slew-from-start`.

## 4. Sender restart on the same id

Today: dropped as repeats until the new seq passes the old highest (PROTOCOL 6.3, trace `sender-restart-same-id`).

| option | what | class |
| --- | --- | --- |
| A. detect a restart | a MAP whose clock is earlier than the current MAP's, or a frame whose seq is far behind the highest while its clock is ahead of everything seen, resets the stream | receiver |
| B. stale timeout | item 2 C | receiver |
| C. a sender epoch | a field or extension that changes at every start | v1.x as an extension, v2 in the head |

**Recommendation: B plus A's MAP rule.** A sender that restarts sends its MAP first (PROTOCOL 7), so "a MAP with an older
clock than the current one starts the stream afresh" catches a restart within the first frames, as long as sender
clocks are monotonic across restarts (Unix-epoch clocks are; a clock from boot is not, and then B catches it).

**Status. B plus A's MAP rule: DONE.** PROTOCOL 4.3 rule 1 and 6.3: the stale timeout starts a stream afresh, and so
does a MAP more than `restartBack` (1 s) older than the stream's newest clock. Traces `sender-restart-same-id` (now
defined), `sender-restart-boot-clock`. A restart within the stale timeout with a clock that kept counting stays a
limitation (`sender-restart-quick`). **C (a sender epoch): deferred**, as recommended.

## 5. Clocks: drift and corrections

Today: offset only, a new offset applies at once (PROTOCOL 6.5, traces `clock-step-backwards` and `clock-step-forward`,
both pending).

| option | what | class |
| --- | --- | --- |
| A. slew the offset | a receiver moves toward a new offset at a bounded rate (say 1 ms per second) instead of jumping | receiver |
| B. rate estimate | the receiver fits `a x sender + b` over its PONG or CLOCK history | receiver |
| C. CLOCK carries a rate | add a rate field | v2 (CLOCK is fixed length) or v1.x as an extension |

**Recommendation: A, specified, with the traces' pending expectations filled in:** backwards correction never empties
the output (hold instead) and never repeats an event; forwards correction fires skipped events in order, not dropped.
B as an optional reference algorithm. 50 ppm is 3 ms a minute, which a CLOCK every second already follows; a rate
model matters only for long silences between estimates.

**Status. A: DONE.** PROTOCOL 6.5: a correction slews at `offsetSlew` (1 ms per second, 0 for at once) unless it is
larger than `offsetStep` (100 ms, a new clock); a read behind the playhead holds (also in the C core's
`vg_playout_read`); a forward step fires skipped events in order, each once. Traces `clock-step-backwards`,
`clock-step-forward` (both now defined), `clock-step-backwards-at-once`, `clock-step-forward-at-once`. **B: allowed,
not specified, not implemented. C: deferred.**

## 6. Interpolation per channel

Today: every sample is linear (PROTOCOL 6); a step is two samples at one clock (PROTOCOL 4.2, trace `step-two-samples`).

| option | what | class |
| --- | --- | --- |
| A. keep as is | steps are encoded as two samples | doc (done) |
| B. MAP key | `channels[].interp: "linear" \| "hold"`; an old reader ignores it and interpolates | v1.x |

**Recommendation: B.** Gates on a samples stream, switch positions and stepped sequencer values want hold, and two
samples per step doubles their traffic. An old reader degrades to ramps, which is the current behaviour, not a break.

**Status. B: DONE.** PROTOCOL 4.3 key `channels[].interp` (a string; `"hold"` holds, anything else ramps), PROTOCOL 4.2 and
6; `src/playout.mjs` and `vg_playout.hold`, `vg_map_channel_t.interp_hold`. Traces `step-single-sample` (now
defined), `interp-hold`; vectors `map-interp-rest`, `map-interp-number`.

## 7. Sample period: MAP required or in the frame

Today: a regular frame takes its period from the MAP, or with map id 0 from two frames, so the first frame waits and a
swapped first pair waits longer (PROTOCOL 4.1, traces `no-map-period*`).

| option | what | class |
| --- | --- | --- |
| A. require MAP or I | a regular frame with k above 1 needs a MAP; a map id 0 sender sets I | doc for senders; a receiver may still hold |
| B. period extension | an extension type carrying the period as f64 | v1.x, 12 bytes a frame |
| C. reserved u16 | SAMPLES B+6 (reserved, readers ignore it) carries the period in microseconds, 0 meaning absent | v1.x, but integer microseconds cannot carry 44.1 kHz exactly |
| D. head field | a period in every SAMPLES frame | v2 |

**Recommendation: A.** A minimal sender without JSON already exists (map id 0 with I, timed from its first frame), and
a sender that wants regular frames writes a MAP. Inferring a period from two frames is the ambiguity the review points
at; deprecating it costs nothing on the wire.

**Status. A: DONE** (doc and sender MUST, PROTOCOL 4.1 and 7). The two frame period is deprecated and still accepted
for map id 0; no code changed. B, C, D: not taken.

## 8. Stream ids: u16 random or wider

The owner decided on 2026-12-06: u16, random at start, re-pick on a clash. What the review adds, checked: 7.3 % for
100 streams in one namespace, 0.75 % for 32, 0.07 % for 10. A receiver keys by source, so the namespace is one sender
machine, or everything behind one relay. Behind a relay a clash cannot be seen in band and two streams interleave.
Wider ids do not fix restart identity (item 4).

| option | what | class |
| --- | --- | --- |
| A. keep u16, relay detects | the relay sees source addresses, so it MUST detect two sources on one id and refuse or rename the later one (it may not rewrite frames, PROTOCOL 5.4, so refuse) | doc plus relay behaviour |
| B. u32 id | the head grows to 18 or 20 bytes, or seq or clock shrink | v2 |
| C. relay scoping | a relay prefixes its own source id outside the frame (as v2in's key prefix) | relay protocol, frames unchanged |

**Recommendation: keep u16 with A, unless the head changes for another reason.** At the scale of a studio or a
performance (under 32 streams per relay, under 1 %) and with the relay able to see every clash, u16 holds. If a v2
change to the head happens anyway (item 7 D, a sender epoch), widen the id in the same change: 32 bits brings 100
streams to 0.0001 %. The review does not show a case that reverses the decision on its own; it shows that "a relay can
see and report" has to become a MUST, because without it the 7 % is silent.

**Status. A: DONE in SPEC** (2 and 5.1): a relay MUST detect two sources on one id in one room, refuse the later
one's frames of that id and tell it with a HELLO of the new role 4, *clash* (`ROLE_CLASH`, `VG_ROLE_CLASH`, vector
`hello-clash`), which an old reader already accepts as an unknown role, so no new type was needed. **The relay code
is a follow-up** (not in this change's files). B and C: not taken.

## 9. MAP lifecycle

Today: the last MAP to arrive wins, a different id resets the playout (PROTOCOL 4.3, traces `map-reorder-rollback`,
`map-change-drops-buffered`).

| option | what | class |
| --- | --- | --- |
| A. order by clock | a receiver ignores a MAP whose clock is earlier than the current map's (MAP `clock` is its send time) | receiver |
| B. keep the buffer | a map change with the same n and format keeps buffered samples; a different shape drops them | receiver |
| C. immutable ids | a map id never changes meaning within a stream; a receiver that sees new JSON under a known id rejects it | doc for senders, receiver |
| D. new stream per change | a changed map means a new stream id | doc for senders |

**Recommendation: A and B now, C as a sender MUST.** A removes the rollback with one comparison (a restart is item 4).
B removes the drop on a deliberate change. D is simpler for receivers but breaks continuity for anything keyed by
stream id (OSC addresses, REPORT history), and A plus C give the same safety.

**Status. A, B and C: DONE.** PROTOCOL 4.3 lifecycle rules 1 to 4 and "Map ids are immutable" (a sender MUST); traces
`map-rollback-ignored`, `map-change-keeps-samples`, `map-change-new-shape`. D: not taken.

## 10. Critical extensions

Today: every unknown extension is skipped (PROTOCOL 2.1, trace `unknown-critical-extension`).

| option | what | class |
| --- | --- | --- |
| A. critical range | extension types 0x8000 to 0xFFFF are must-understand: a reader that does not know one rejects the frame | v2 for any deployed reader; free before the freeze |
| B. no critical extensions | anything must-understand is a new frame type (skipped by old readers, which is safe: they play nothing) | doc |

**Recommendation: B.** A skipped type fails safe (an old reader plays nothing), a skipped extension fails open (an old
reader plays everything). So anything whose meaning must not be lost, such as a MAC that must be checked, goes in a
new type or a transport layer. This needs no new mechanism and no flag. If A is wanted, it must be decided before v1 is
frozen, because after that it changes how existing readers treat existing bytes.

**Status. B: DONE** (doc, PROTOCOL 2.1). Trace `unknown-critical-extension` now defined: both frames play.

## 11. Authentication and replay

Today: none; trusted networks only (PROTOCOL 2.1).

| option | what | class |
| --- | --- | --- |
| A. transport security | WSS for WebSocket, DTLS for UDP, a keyed relay (as v2in) | none on the frame |
| B. MAC extension | define type 1 (key id, MAC, a counter for replay), and a receiver setting that refuses frames without a valid one | v1.x, but see item 10 |

**Recommendation: A for anything beyond a trusted LAN, and say so in PROTOCOL.md as a MUST before recommending internet
use.** Do not invent cryptography; a MAC extension, if ever, reuses an established construction and needs the
"receivers that require it refuse frames without it" rule, which by item 10 is really a new type.

**Status. A: DONE** (doc, PROTOCOL 2.1: transport security MUST beyond a trusted LAN; a hardware receiver MUST NOT take
frames from the internet without it; no home-made cryptography). B: not taken.

## 12. Minimal profiles

Proposed, for PROTOCOL.md:

- **Core sender**: SAMPLES with map id 0 and I set (or a MAP), stream id, seq, clock, f32 or i16. No JSON parser, no
  MIDI, no PING, no REPORT.
- **Core receiver**: decode every type's head and skip unknown types; SAMPLES; seq extension and repeats (6.2); held
  frames bounded (6.6); playout with D, hold on underrun and a local fallback (item 2); offset from the smallest
  transit when there is no CLOCK. Must pass the defined traces that use SAMPLES only.
- **Optional profiles**: MAP JSON, EVENTS (with item 1 A), MIDI, clock exchange, REPORT, redundancy, limits. A peer
  learns another's profiles from what it sends (a sender that sends MAP has the MAP profile); there is no negotiation,
  as now.

**Recommendation: write it as a SPEC section (doc), with a trace subset per profile.** The review's acceptance test
("implement a minimal sender and receiver from PROTOCOL.md alone") is cheapest to meet by naming the minimum.

**Status. DONE** (doc, PROTOCOL 8.2). Every trace carries `profile`: 28 `core`, 10 `events`. The core receiver
includes reading CLOCK (two f64) so that the core traces need no estimator.

## 13. Serial framing

Today: a u16 length prefix, no resynchronisation, no checksum (PROTOCOL 1.1, 7.1).

| option | what | class |
| --- | --- | --- |
| A. keep the prefix | reopen the port on any error; the Pico cable is USB CDC, which is already checked and reliable | none |
| B. COBS | each frame COBS encoded and ended by a zero byte: at most 1 byte per 254 of overhead, resynchronises at the next zero | serial profile change, frames unchanged |
| C. SLIP | END and ESC escaping: simple, overhead up to double in the worst case | serial profile change |
| D. CRC | a CRC-16 or CRC-32 after each frame, with either framing | serial profile change |

**Recommendation: A for USB CDC, B plus a CRC-16 for any raw UART.** USB already delivers bytes intact and in order,
so the prefix is enough there. A raw UART (MIDI-style DIN, RS-485) can corrupt bytes, and only B resynchronises with a
bounded overhead. Choose one default per link type, by configuration, never by guessing.

**Status. A and B plus D: DONE.** PROTOCOL 1.1 and 7.1: the prefix stays on USB CDC and TCP; a raw UART MAY use COBS
with CRC-16/CCITT-FALSE, chosen by configuration. `src/stream.mjs` (`encodeCobs`, `cobsReader`, `crc16`) and
`c/voltergeist.h` (`vg_cobs_wrap`, `vg_cobs_init`, `vg_cobs_feed`, `vg_crc16`, `VG_COBS_MAX`), tested for any
split, damage and oversize, and the C writer checked byte for byte against the JS one.

## 14. Not decisions, noted

- **RTP gate**: the review recommends a measured comparison before any migration (code size, RAM, bytes per sample,
  timing under loss, browser and embedded effort). That is its own piece of work and nothing above depends on it.
- **Pico firmware**: `firmware/pico/vgrx.c:38-44` extends a stream's first seq into cycle 0, the shape fixed in
  `src/stats.mjs` today. Placing the first seq in cycle 1 (`return seq + 4294967296LL`) fixes it; the firmware was not
  in this change's files. **DONE** (it was already in `st_extend`; a host test check now pins it). The VCV RX had the
  same shape in its `Stats::extend` and is fixed too.
- **Pending traces**: done; `lost-note-off`, `clock-step-*`, `step-single-sample` and `unknown-critical-extension`
  are defined, and no trace is pending.

## 15. Follow-ups in the Pico firmware and the VCV RX

The decisions above were made in `src/receiver.mjs` and `c/trace-rx.h`. The two C receivers outside Linux followed on
2026-12-07, porting `c/trace-rx.h`'s logic (neither includes it: its state is one static).

| follow-up | Pico (`firmware/pico/vgrx.c`) | VCV RX (`plugins/vcv/src/core/core.cpp`) |
| --- | --- | --- |
| fallback per channel after a timeout: hold, a value, the map's `rest` (item 2 A) | DONE, `vgrx_config.fallback[]` | DONE, right-click "Fallback after silence" |
| stale timeout 3 s: close open gates and notes, start the stream afresh (item 2 C) | DONE | DONE |
| forget timeout 60 s (item 2 C) | DONE | DONE, the outputs hold |
| start value per channel, the first sample slews from it (item 3 A) | DONE, `vgrx_config.limit[]` (and limits, which the Pico lacked) | DONE, `=start` in the limits field |
| `interp: "hold"` (item 6 B) | DONE | DONE |
| MAP rules: an older MAP ignored, same shape keeps the buffer, a MAP over 1 s behind restarts (items 4, 9) | DONE | DONE |
| CLOCK offset slew 1 ms per second, step over 100 ms (item 5 A) | DONE | DONE |
| close on loss for gates and notes (item 1 A) | DONE | DONE, right-click "Close gates when state is lost" |
| first seq in cycle 1 (6.2) | was done | DONE |

Each is pinned by a check in `firmware/pico/host-test.c` or `plugins/vcv/test/test_core.cpp`. Sabotage cases break
them one at a time and every one is caught (`firmware/pico/build-inside.sh`, `plugins/vcv/test/sabotage.sh`). The VCV
RX 2.2.0 ran 40 s in headless Rack for Linux, TX into RX, lost 0. Neither has run on hardware since.

