# Response to the protocol review of 2026-12-06

The review is `reviews/spec-review-2026-12-06.md`. Every finding below was checked against SPEC.md as it stood at
commit `cae9c9d1` (cited as `SPEC@HEAD:<line>`) and against the code (`src/`, `c/voltergeist.h`, and where it matters
the Pico receiver `firmware/pico/vgrx.c`). Where SPEC.md was changed in answer, the new section is named.

**Classes.** *Contradiction*: two normative texts, or text and both implementations, disagree. *Ambiguity*: the spec
does not say, so two implementers could do different things. *Limitation*: the behaviour is defined (or the code does
one thing) and can leave an instrument in a wrong state or fall short of what a user would assume. *Proposal*: a new
mechanism the review suggests.

**Change classes** (SPEC 2.3): *doc* changes no byte and no reader's verdict on any byte; *v1.x* is an addition an old
reader skips or ignores; *v2* changes the meaning of bytes v1 already defines. *Receiver* marks a change in what a
receiver does with frames it already accepts: no byte changes, but two receivers that differ are observably different,
so it belongs in the spec and in the traces.

**What "verified" means here.** A finding marked *reproduced* was run: it has a trace in `vectors/traces.json` that the
JavaScript receiver and the C trace runner both execute, with the outcome stated. *Read* means checked by reading the
spec and code only. The C trace runner (`c/trace.c`) is a receiver I wrote for this from SPEC.md on top of the C core;
I wrote it after reading `src/receiver.mjs` closely, so it is a second implementation of the same reading, not an
independent one. The only receiver written by somebody else in C is the Pico firmware (`firmware/pico/vgrx.c`), which
I read but did not run.

## Counts

| class | count |
| --- | --- |
| contradiction | 6 |
| ambiguity | 21 |
| limitation | 14 |
| proposal | 2 |
| already defined before this review | 3 |

Counted over the 46 entries below: P0 (4), P1 (7), transports (4), extensions and security (3), the 15 behavioural
rows, the cleanup list (11 rows, 4.2 split in two), profiles and the RTP gate. An entry with two classes (ambiguity
and limitation, say) is counted under its first. Ten entries also carry a proposal part (items 2, 3, 5, 8, 9, 10, 11,
T3, E1, E2); every one is in `plans/plan-v1-freeze.md`. One of the six contradictions is between the spec and the code
rather than within the spec: the reordered wrap, where SPEC said a receiver extends seq past the wrap and the
JavaScript receiver did not in one case.

## P0

| # | finding | class | evidence | resolution | change |
| --- | --- | --- | --- | --- | --- |
| 1 | R flag on MIDI frames | **contradiction**, reproduced by vectors | `SPEC@HEAD:73` "`R` only on SAMPLES and EVENTS. Either flag on another known type is a reject." against `SPEC@HEAD:271` "r, repeats \| as for EVENTS: 0 unless R". Both readers accept R on MIDI: `src/frame.mjs:206` `flagsFor(false, true)`, `c/voltergeist.h:620-625`; both writers set it (`src/frame.mjs:61`, `c/voltergeist.h:852`). | SPEC 2 now says R is allowed on SAMPLES, EVENTS and MIDI, and R's meaning names MIDI messages. Vectors added: `midi-flag-without-r`, `midi-r-without-flag`, `events-flag-without-r`, `events-r-without-flag`, `map-redundant-flag`, `clock-redundant-flag` (rejects); `midi-redundant` (valid) and `midi-r-too-many` already existed. JS and C agree on all. | doc |
| 2 | Persistent event recovery | **limitation** (and ambiguity: nothing said what a receiver does) | `SPEC@HEAD:211` "a receiver cannot see a lost last event until the next one"; `SPEC@HEAD:400-404` drops events more than 10 ms late, including a gate off. Nothing reconciles state. Reproduced: trace `lost-note-off` (pending) fires the note on and nothing else, ever. | SPEC 6.4 states it plainly: a lost or too-late gate off or note off leaves the gate open or the note sounding until the next event on that channel, possibly forever. States today's behaviour (count only) and what a receiver MAY do without a wire change (close what it holds on a seq gap or silence). Snapshot, all-off and journal options are in `plans/plan-v1-freeze.md`. | doc now; the fix is v1.x or receiver |
| 3 | Stream lifecycle | **ambiguity** and **limitation** | `SPEC@HEAD:397` "Underrun ... hold the last value" with no end; nothing on joins, restart or id reuse. JS never forgets a stream (`src/receiver.mjs:22-30`); the Pico reuses a slot after 5 s and stops writing its DAC after 0.5 s (`firmware/pico/vgrx.h:12-15`), which leaves the DAC at its last code. Reproduced: `sender-disconnect` (hold, ten seconds on), `receiver-joins-late` (held frames played from the MAP), `sender-restart-same-id` (new samples dropped as repeats, output glides from the old value). | SPEC 6.3: start, late join (state of gates unknown until the next event), silence (holds indefinitely, stated as a limitation with its consequence, receivers driving hardware SHOULD have a local fallback), restart (new id normally; same id is a limitation, quantified). | doc now; fallback is receiver or v1.x |
| 4 | Output constraints are not safety guarantees | **ambiguity** and **limitation** | `SPEC@HEAD:410-426` already had precedence (receiver's limit replaces the map's) and order (slew then clamp), but called them "safety limits" with no caveat. Unstated: an old reader ignores them; the first output is not slewed (`src/limit.mjs:14`, `y !== null`; `c/voltergeist.h:1049`, `l->started`); events are never limited; a held value under underrun stays. | SPEC 6.1 "Limits are not a safety guarantee": sender metadata, receiver-local limits and hardware protection separated; where limits do not reach listed; no certification implied. | doc |

## P1

| # | finding | class | evidence | resolution | change |
| --- | --- | --- | --- | --- | --- |
| 5 | Clock model, drift, corrections | **limitation** (offset only) and **ambiguity** (effect of a new offset on queued data undefined) | `SPEC@HEAD:359` `receiver time = sender clock + offset`; no rate; no monotonic requirement; a new CLOCK replaces the offset at once (`src/receiver.mjs:112-114`). Reproduced (pending traces): `clock-step-backwards` gives an empty read for the 3 ms the playhead is behind; `clock-step-forward` fires six events in one call. No event fired twice, no sample played twice, in either. | SPEC 6.5: monotonic MUST for sender clocks within a stream and for the receiver's clock; offset only stated with the 50 ppm arithmetic (3 ms a minute, 30 ms in ten); what a new offset does today, both directions. Smoothing and a rate estimate are open. | doc now; smoothing is receiver |
| 6 | Network asymmetry | **limitation** | `SPEC@HEAD:344-349` assumes symmetric halves silently. | SPEC 6.5 "Asymmetry": error is half the difference, invisible to filtering. "Resolution is not accuracy" separates timestamp resolution, clock estimation, output scheduling and end to end latency. | doc |
| 7 | Multiple receivers | **ambiguity** | Nothing said. | SPEC 6.5 "Several receivers": v1 promises per-receiver timing fidelity, not simultaneity; same D plus good offsets agree within the sum of offset errors; no shared presentation clock. A stated non-goal. | doc |
| 8 | Self-contained sample timing | **ambiguity** (startup and reordering with map id 0); explicit period is a **proposal** | `SPEC@HEAD:158-161`: period from two frames. Reproduced: `no-map-period` (second frame starts it) and `no-map-period-reordered` (a swapped first pair gives nothing, playing starts at the third frame). Rounding was unstated. | SPEC 4.1 states which pair gives the period, what reordering does, that clocks are computed in f64 without rounding, and resolution versus accuracy. Options for an explicit period in the plan. | doc now; a period field is v1.x (extension or the reserved u16) or v2 |
| 9 | Interpolation and steps | **contradiction** | `SPEC@HEAD:202-203` "A value that steps at an exact time ... is a SAMPLES frame with I set and k 1" against `SPEC@HEAD:393` "Between consecutive samples the value is interpolated linearly": one sample ramps from the previous one, starting early. Reproduced: `step-single-sample` (pending) reads 2.5 halfway before a step from 0 to 5. Equal-timestamp behaviour was unstated. | SPEC 4.2: a step is two samples at one clock (old value, new value), which both playouts already treat as an exact step (`step-two-samples`, defined). SPEC 6.2 defines equal clocks for samples and events. Per-channel hold is a proposal in the plan. | doc now; per-channel interpolation is v1.x (a MAP key) |
| 10 | Stream identity | **limitation**, arithmetic confirmed | `SPEC@HEAD:59-62`. Birthday bound for n streams on 65,535 ids: 0.07 % at 10, 0.75 % at 32, 7.3 % at 100 (computed). Source keying (`src/receiver.mjs:16-21`) limits this to merged namespaces, but every receiver behind a relay is one. A clash there is not detectable in band. Restart identity is a separate failure (item 3). | SPEC 2 states the numbers, the relay case and the seeding caveat. Recommendation in the plan (it changes the owner's 2026-12-06 decision only if a v2 head change happens anyway). | doc now; u32 is v2 |
| 11 | MAP lifecycle | **limitation**, reproduced | `SPEC@HEAD:216` "re-sent periodically"; nothing on order. `src/receiver.mjs:125-136`: the MAP that arrives last wins; a different id or kind resets the playout. Reproduced: `map-reorder-rollback` (a delayed old MAP becomes current, new frames held until the next re-send, output empty) and `map-change-drops-buffered` (a deliberate change drops the old map's buffered samples). | SPEC 4.3 "Lifecycle" states today's behaviour and both limitations. Options (ignore a MAP older than the current one by its clock; keep the buffer across a same-shape change; immutable ids; new stream id per change) in the plan. | doc now; the fixes are receiver |

## Transport profiles

| # | finding | class | evidence | resolution | change |
| --- | --- | --- | --- | --- | --- |
| T1 | UDP: size, pacing, congestion, loss, reordering | **ambiguity** | `SPEC@HEAD:46-47` advice on size only; `SPEC@HEAD:437`. | SPEC 7.1 UDP: no congestion control in v1 (a stream's rate is its source's), REPORT trades redundancy and batching for latency, pace as produced. | doc |
| T2 | WebSocket and TCP: queues, stale data, head of line | **ambiguity** | Nothing said. | SPEC 7.1: reliable is not realtime; late samples are not played however reliably they arrive; a sender SHOULD bound its queue and drop the oldest. I did not check whether the reference tools' WebSocket send path is bounded. | doc |
| T3 | Serial: corruption recovery | **limitation** | `SPEC@HEAD:35-37` covers a length under 16 only. A corrupted length of 16 or more misframes everything after it (`src/stream.mjs:26-31` keeps reading). | SPEC 7.1 states it, and that recovery is reopening the connection. COBS, SLIP and CRC options in the plan. | doc now; new framing is a serial profile change (incompatible on that link, frames unchanged) |
| T4 | 65,535 byte frame cannot fit IPv4 UDP | **ambiguity** | `SPEC@HEAD:41` "at most 65535 bytes, on every transport". | SPEC 1.2: 65,507 (IPv4) and 65,527 (IPv6) payload limits; a UDP sender MUST NOT produce a larger frame. | doc |

## Extensions and security

| # | finding | class | evidence | resolution | change |
| --- | --- | --- | --- | --- | --- |
| E1 | Critical extensions | **limitation** | `SPEC@HEAD:89-90` every unknown extension is skipped. Reproduced: `unknown-critical-extension` (pending) plays frames carrying type 1 and type 0x8000 alike. | SPEC 2.1 "No extension is critical in v1", with the consequence for type 1. Options in the plan. | doc now; a critical range is v2 for any reader already deployed, cheap only before freeze |
| E2 | Authentication, replay, trust boundaries | **limitation** | `SPEC@HEAD:99-102` already says v1 has none and runs on trusted networks. | SPEC 2.1 adds that v1 is not fit to expose a physical instrument to the internet. Transport-layer options (DTLS, WSS, a keyed relay) in the plan. | doc |
| E3 | Receiver-local policies not remotely bypassable | **ambiguity** | `SPEC@HEAD:422-424` said the receiver's limit replaces the map's, not that nothing remote can switch it off. | SPEC 6.1 item 2: nothing on the wire can change or disable receiver-local limits. Both implementations hold them outside any frame (`src/receiver.mjs:163`, `c/voltergeist.h` `vg_limit` is caller-owned). | doc |

## Behavioural conformance table

All 24 traces run in `node --test` (JavaScript) and `c/trace.c` (C, arm64 container). Status: **defined** (expected
output hand-written from SPEC.md), **limitation** (defined, and stated as a limitation), **pending** (no expectation;
the C runner compares itself with the JavaScript output).

| scenario | class | trace(s) | outcome |
| --- | --- | --- | --- |
| Reordered samples | ambiguity, now defined | `reordered-samples`, `redundant-samples-recover` | defined; JS and C pass |
| Duplicate trigger | already defined (`SPEC@HEAD:164`) | `duplicate-trigger` | defined; fires once across a duplicate datagram and an R repeat |
| Lost note-off | limitation | `lost-note-off` | pending: the note stays on; C equals JS |
| Sender disconnect | limitation | `sender-disconnect` | limitation: hold, still holding ten seconds later; configured fallback is open |
| Clock correction | ambiguity | `clock-step-backwards`, `clock-step-forward` | pending: backwards gives empty reads for the step, forwards bunches events; no duplicates; C equals JS |
| MAP reordering | limitation | `map-reorder-rollback`, `map-change-drops-buffered` | limitation: rollback and drop reproduced in both |
| Equal timestamps | ambiguity, now defined | `equal-timestamps-events`, `step-two-samples` | defined: events by clock then seq; equal-clock samples step |
| Sequence wrap | contradiction (spec against code), fixed | `sequence-wrap`, `sequence-wrap-reordered-first` | defined; the second **failed** in JavaScript before this change (first seq extended into cycle 0, so a frame from before the wrap arriving second sorted 2^32 later and the stream stalled). Fixed in `src/stats.mjs`; the C runner extends into cycle 1. `firmware/pico/vgrx.c:38-44` has the same cycle 0 start and is not fixed (not in this agent's files). |
| Sender restart | limitation | `sender-restart-same-id` | limitation: with the same id, new seqs are dropped as repeats until they pass the old highest |
| Receiver joins late | ambiguity, now defined | `receiver-joins-late` | defined for samples; gate and note state on join is a stated limitation (SPEC 6.3), no trace |
| Excessive future timestamp | limitation, and a code defect fixed | `future-timestamp-bounded`, `future-timestamp-stall` | JavaScript playouts were unbounded (`src/playout.mjs` before this change); now capped with the C core's rules. The stall (output creeps toward a far sample, later ones wait) is reproduced in both and stated in SPEC 6.6 |
| Network congestion | ambiguity, partly covered | `held-bounded` | defined: 64 held, 6 stale; playout caps covered above. No trace exercises a transport queue |
| Step-valued channel | contradiction, fixed by doc | `step-two-samples`, `step-single-sample` | defined with two samples; single sample pending (ramps) |
| Unknown critical extension | limitation | `unknown-critical-extension` | pending: played, no notion of critical |
| Invalid numeric values | already defined (`SPEC@HEAD:165`), now traced | `invalid-numeric` | defined: NaN value and NaN clock frames rejected whole and played as loss; i16 extremes scale by min and max |

The harness can fail: `test/traces.test.mjs` runs a receiver that fires equal-clock events newest first (fails
`equal-timestamps-events` only) and one that interpolates over loss (fails `invalid-numeric`); `c/trace.c` built with
`-DTR_SABOTAGE` fails `sequence-wrap-reordered-first` on 3 steps. Restoring the old `src/stats.mjs` fails the same
trace in JavaScript.

## Section-specific cleanup

| item | class | evidence | resolution | change |
| --- | --- | --- | --- | --- |
| 1.2 frame size versus UDP | ambiguity | see T4 | SPEC 1.2 | doc |
| 4.1 finite, inverted, incomplete ranges | ambiguity | `SPEC@HEAD:246` said "numbers"; both readers already reject a non-finite min, max or voct (`src/map.mjs:15`, `c/voltergeist.h:471-472`). One-sided and inverted ranges unstated. | Table says finite numbers (new reject vector `map-min-infinite`); SPEC 4.1 states one-sided as none, inverted and equal by the formula | doc |
| 4.2 first event offset, header clock | **contradiction** | `SPEC@HEAD:57` "the clock of the first sample or event" against `SPEC@HEAD:193` offsets "0 or more". Readers accept a first offset above 0 (`src/frame.mjs:202`, `c/voltergeist.h:614`); writers emit 0 (`src/batcher.mjs:43-45`). | SPEC 2 and 4.2: the clock is what offsets count from; writers put the first event's clock there; readers time all by clock + offset. Requiring 0 would turn valid frames into rejects, so it was not done | doc |
| 4.2 equal-time ordering | ambiguity | unstated; JS sorts by clock then seq (`src/playout.mjs` `due`), C inserts by clock then seq (`c/voltergeist.h:1070`) | SPEC 6.2 | doc |
| 4.3 duplicate keys, metadata validation | **already defined** | `SPEC@HEAD:251-258` already states last value wins and that a MAP breaking the table is a reject; vectors `map-duplicate-keys`, `map-clamp-*`, `map-slew-*` exist | none | none |
| 4.4 SysEx limit against "any MIDI message" | **contradiction** (minor) | `SPEC@HEAD:265` "Any MIDI 1.0 message" against `SPEC@HEAD:293` "at most 1024 bytes" | SPEC 4.4 first line now excepts longer SysEx | doc |
| 5.1 unknown HELLO roles | ambiguity | `SPEC@HEAD:322` lists 0 to 3; both readers accept 4 to 255 (`src/frame.mjs:243`, `c/voltergeist.h:659`) | SPEC 5.1: 4 to 255 valid, a role the reader does not know | doc |
| 5.2 to 5.4 clock field validation, freshness | ambiguity and limitation | both readers reject non-finite PONG and CLOCK values (`src/frame.mjs:254`, `c/voltergeist.h:672`), unstated; the last CLOCK wins with no seq check or expiry | SPEC 5.3 and 5.4 state finiteness and freshness as it is | doc |
| 5.5 loss accounting for duplicates and late packets | ambiguity | `src/stats.mjs` `add` counts a seq once; `src/receiver.mjs:69-71,90-91` | SPEC 5.5 counting paragraph | doc |
| 6 equal-time interpolation, output constraints | ambiguity | see item 9 and item 4 | SPEC 6.2, 6.1 | doc |
| 7 pacing and congestion | ambiguity | see T1, T2 | SPEC 7.1 | doc |

## Minimal profiles and the RTP gate

| item | class | resolution | change |
| --- | --- | --- | --- |
| Minimal implementation profiles | **proposal** | Not written into SPEC.md: what is mandatory for a receiver is an owner decision. Today a sender with no JSON, no MIDI and no clock exchange already exists: map id 0 with I set (SPEC 4.1), timed from its first frame. A draft core profile and the receiver behaviours it would make mandatory are in the plan. | doc (profiles add no bytes) |
| RTP decision gate | **proposal** | No action: the review itself says do not migrate without the comparison. Noted in the plan as a separate, measured piece of work. | none |

## Defects found in the code while checking

1. `src/stats.mjs`: a stream's first seq was extended into cycle 0, so an earlier seq from before a wrap could not
   extend below it. Fixed (first seq in cycle 1). The Pico firmware (`firmware/pico/vgrx.c:38-44`) has the same shape
   and is not fixed here.
2. `src/playout.mjs`: both playouts were unbounded in JavaScript; a stream of far-future samples grew memory without
   limit and one far sample stalled the stream for good. Now capped (16,384 samples, 4,096 events, `createReceiver`
   options `cap` and `eventCap`), with the C core's rules for a full buffer.

Neither changes a byte on the wire. Both are covered by traces that failed before the fix.

## Not done, and why

- No breaking wire change was made. Explicit sample period, u32 stream ids, a critical extension range and new serial
  framing are listed for the owner in `plans/plan-v1-freeze.md`.
- No receiver behaviour was changed beyond the two defects above: the map rollback, the buffer drop on a map change,
  restart detection, a disconnect fallback and clock smoothing are each a change in what receivers do, and each is in
  the plan with a recommendation.
- The Pico receiver was not run against the traces. It takes serial bytes and writes DAC codes, so it needs an adapter
  from the trace format; that would be the first genuinely independent C receiver to run them.
