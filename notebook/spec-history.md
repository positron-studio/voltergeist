# How PROTOCOL.md was decided

Sections 10 to 13 of `PROTOCOL.md` as they stood at commit 5a33ade, moved here verbatim on 2026-12-07 so that PROTOCOL.md
holds the rules and this page holds how they were decided, as the consolidated review of 2026-12-07 asked. Section
numbers inside are PROTOCOL.md's. The change classes are restated in PROTOCOL.md section 10; the clarifications of 2026-12-07
are listed in `reviews/consolidated-review-response-2026-12-07.md`.

## 10. Decided (2026-12-06)

The thirteen questions this draft left open, as the owner answered them, each with its reason.

1. **Stream id stays u16**, picked at random by the sender at start and picked again on a clash (section 2). The head
   stays 16 bytes, and a clash only matters where sources merge, which a relay can see and report.
2. **n and format stay in every SAMPLES frame.** Two bytes buy a frame that parses with no map and a stale map caught
   even when a map id was reused.
3. **Map id 0 means no map, raw values** (section 4.1), no longer a reject; EVENTS too, the channel being an index. A
   quick sender or a sensor can stream without writing a map; a MAP still cannot use id 0.
4. **Integer scaling is by the map's min and max, and to -1..1 without them or without a map.** Symmetric and
   already implemented; an explicit scale and offset would be a second way to say the same thing.
5. **Exact length stays strict for datagrams and WebSocket messages; byte streams get a u16 length prefix** (section
   1.1). Padding hides bugs, and TCP or serial needs framing that the datagram does not.
6. **Event redundancy is sending each EVENTS frame twice**, now the recommended practice (section 4.2); r for events is
   unchanged. A copy costs one small frame and needs no new rule.
7. **No fifth event kind, note stays u16.** A value step at an exact time is an irregular SAMPLES frame of one sample.
8. **Late events fire if at most 10 ms late and are dropped if later**, both counted in REPORT (`late fired` in the
   reserved bytes, `late` for drops; section 6), the threshold a receiver setting. A slightly late gate off must
   still close the gate; a trigger far too late is a wrong beat.
9. **Clock through a relay is two legs, and the relay never rewrites frames** (section 5.4). Frames stay the same
   bytes end to end, which a MAC will need.
10. **Versions** (section 2.3): what an old reader can skip is v1.x, any change to the meaning of existing bytes is v2,
    and a reader rejects an unknown version.
11. **Seq wraps at 2^32**, extended by the receiver. 49.7 days at 1 kHz is longer than a session, and REPORT's highest
    seq mod 2^32 is RTCP's choice too.
12. **Extension type 1 is reserved for authentication** (a key id and a MAC, layout not defined; section 2.1). Until
    it is defined, run on trusted networks or behind a relay with keys; a reader that does not implement it skips it.
13. **Steady OSC is an option**: `receive --osc host:port --osc-steady <Hz>` sends every channel's current value every
    period; changes only stays the default. Some hosts want a steady stream, most want less traffic.

## 11. Stated for the C core (2026-12-06)

Writing `c/voltergeist.h` from this document found six places where only the JavaScript said what happens. Each is now
a rule; where the JavaScript was not clearly wrong, its behaviour became the rule.

1. **An unknown type's flags** (section 2): the head is checked (size, version, reserved bit 3, finite clock, the
   extension's length with X); `I`, `R` and the body are not. This is what the JavaScript did.
2. **A byte order mark** (sections 4.3 and 5.1) has no special meaning: a MAP starting with one is not JSON, a HELLO
   name keeps it. The JavaScript used to drop it (`TextDecoder`'s default) and now does not; this is the choice that
   needs no code in C.
3. **A JSON key given twice** keeps its last value (section 4.3), as `JSON.parse` and the C scanner already did;
   forbidding duplicates would make a C reader remember every key.
4. **rate** is a finite number above 0 (section 4.3), as both implementations already checked.
5. **A frame is at most 65535 bytes** (section 1.2), so every frame fits the byte stream prefix; new in both. UDP's
   1,200 bytes stays advice.
6. **The order of reject checks is not normative** (section 8); a frame with several faults may report any of them.

## 12. Added in v1.x (2026-12-06)

Both are additions an old v1 reader skips or ignores (section 2.3).

1. **MIDI frames** (type 4, section 4.4). voltergeist can carry any MIDI 1.0 message timed on the shared clock, so a
   remote player's controller or sequencer reaches an instrument with its timing intact. Every message carries its
   status byte, SysEx is off by default in every receiver and at most 1024 bytes, and real-time bytes are allowed.
2. **Safety limits** (`clamp` and `slew` in a MAP channel, section 6.1), enforced by the receiver before every output,
   with the receiver's own limits winning. Historic instruments need a bound on what a remote sender can do to a
   voltage. Patchwerk (MIT, 2012) set each patch's voltage ranges in a configuration file on the instrument's side, and
   the 20N02 (NIME 2019) named a security layer as future work (`research/prior-art-2026-12-06.md`).

## 13. Made explicit after the protocol review (2026-12-06)

An outside review (`reviews/spec-review-2026-12-06.md`; the answer, finding by finding, is
`reviews/spec-review-response-2026-12-06.md`) asked what happens under loss, reordering, clock changes, restart and
disconnection. Nothing here changes a byte on the wire. Where the reference already behaved one way, that is now
written down; where the behaviour can leave an instrument in a wrong state, it is written down as a limitation, with
the decision listed in `plans/plan-v1-freeze.md`.

1. **R on MIDI frames** (section 2): the flag table said R was allowed on SAMPLES and EVENTS only while section 4.4 used
   it on MIDI and both implementations accepted it. The flag text now says SAMPLES, EVENTS and MIDI.
2. **EVENTS clock** (sections 2, 4.2): the head said the clock is the first event's while the event table allowed a
   first offset above 0. The clock is what the offsets count from; writers put the first event's clock there.
3. **Steps** (section 4.2): one irregular sample does not step under linear interpolation; two samples at one clock do.
4. **SysEx** (section 4.4): "any MIDI 1.0 message" now says except SysEx over 1024 bytes.
5. **Frame size against UDP** (section 1.2), **min and max** (4.1), **HELLO roles 4 to 255** (5.1), **PONG and CLOCK
   values finite** (5.3, 5.4), **REPORT counting** (5.5).
6. **Map lifecycle** (section 4.3), with two limitations: a delayed old MAP rolls back, a map change drops buffered
   samples. Both were removed by 13.1, items 4 and 9.
7. **Limits are not a safety guarantee** (section 6.1): sender metadata, receiver-local limits and hardware protection
   are separate, and the first output is not slewed (a start value since 13.1, item 3).
8. **Order, repeats, seq extension** (6.2), **stream lifecycle** (6.3), **state lost with an event** (6.4), **clocks**
   (6.5), **bounds** (6.6), **transports** (7.1), **behavioural traces** (8.1).

Two reference fixes came with them, neither on the wire: the JavaScript receiver placed a stream's first seq in cycle
0, so a frame from before a wrap that arrived second sorted 2^32 after it and the stream stalled (trace
`sequence-wrap-reordered-first`); and its playouts were unbounded, now 16,384 samples and 4,096 events per stream,
with the C core's full-buffer rules.

### 13.1 The v1 freeze decisions (2026-12-06)

The owner accepted every recommendation of `plans/plan-v1-freeze.md`. Classes as in that plan: **doc** changes no
byte and no reader's verdict; **receiver** changes what receivers do with frames they already accept (no byte changes,
observable, so it is in the traces); **v1.x** is an addition an old reader skips or ignores; **sender** is a new MUST on
senders that changes no reader. No change is v2. Both references (`src/receiver.mjs` and the C trace receiver
`c/trace.c` over `c/voltergeist.h`) implement every receiver change, and the five traces that were pending are defined.

1. **Lost state** (section 6.4), *receiver*: closing on loss, on by default. A seq gap that repeats did not repair by
   the time the playhead reaches it, a gate or note event dropped for lateness, silence past the stale timeout, or a
   detected restart fires a gate off and a note off for everything held open. Traces `lost-note-off` (was pending),
   `lost-note-off-policy-off`, `lost-gap-repaired`, `lost-gap-next-event`, `gate-closed-on-silence`. A periodic state
   snapshot is proposed for v1.x in the plan, not specified.
2. **Silence and disconnect** (section 6.3), *receiver*: a fallback per output channel (hold, a value, or the map's
   rest value) after a timeout, the stale timeout, and the forget timeout. *v1.x*: the MAP channel key `rest` (section
   4.3). Traces `sender-disconnect` (was a limitation, now defined: hold, then `stale`), `disconnect-fallback-value`,
   `disconnect-fallback-rest`, `stream-forgotten`.
3. **Limits** (section 6.1), *receiver*: a start value per channel, from which the first output slews. *doc*: a
   receiver that drives hardware MUST apply limits of its own; the map's `clamp` and `slew` are advisory. Trace
   `slew-from-start`.
4. **Same id restart** (sections 4.3, 6.3), *receiver*: the stale timeout starts a stream afresh, and so does a MAP
   whose clock is more than R (1 second) behind the stream's newest clock. Traces `sender-restart-same-id` (was a
   limitation, now defined after five seconds of silence), `sender-restart-boot-clock`; `sender-restart-quick` keeps
   the one case left as a limitation (a restart within the stale timeout with a clock that kept counting).
5. **Clock corrections** (section 6.5), *receiver*: a correction slews at 1 ms per second (configurable, 0 for at
   once) unless it is larger than 100 ms; a read behind the playhead holds instead of reading empty; events skipped
   by a forward step fire in order, each once. A rate estimate is allowed and not specified. Traces
   `clock-step-backwards` and `clock-step-forward` (both were pending), `clock-step-backwards-at-once`,
   `clock-step-forward-at-once`.
6. **Interpolation per channel** (sections 4.2, 4.3, 6), *v1.x*: the MAP channel key `interp`, `"linear"` by default,
   `"hold"` for a zero order hold. An old reader ramps. Traces `step-single-sample` (was pending, now defined as the
   linear ramp), `interp-hold`. Vectors `map-interp-rest`, `map-interp-number`, `map-rest-string`.
7. **Sample period** (section 4.1), *sender*: regular frames of more than one sample need a MAP with a rate, or the I
   flag. *doc*: learning the period from two frames with map id 0 is deprecated, and still accepted.
8. **Stream ids** (sections 2, 5.1): u16 stays. *doc*: a relay MUST detect two sources on one id in one room, refuse
   the later one's frames of that id and tell it. *v1.x*: HELLO role 4, clash, which needs no new type. Vector
   `hello-clash`. The relay code is not part of this change.
9. **MAP lifecycle** (section 4.3), *receiver*: a MAP older (by clock) than the current one is ignored; a change that
   keeps the shape (kind, channel count, format) keeps the buffered samples. *sender*: map ids are immutable within a
   stream. Traces `map-rollback-ignored` and `map-change-keeps-samples` (were the limitations `map-reorder-rollback`
   and `map-change-drops-buffered`), `map-change-new-shape`.
10. **Critical extensions** (section 2.1), *doc*: none, ever; anything a reader must understand is a new frame type.
    Trace `unknown-critical-extension` (was pending, now defined: both frames play).
11. **Authentication** (section 2.1), *doc*: transport security (WSS, DTLS, a keyed relay on a protected link) MUST be
    used beyond a trusted local network, and a hardware receiver MUST NOT take frames from the internet without it; no
    home-made cryptography.
12. **Profiles** (section 8.2), *doc*: a core sender, a core receiver and optional profiles, each trace marked `core` or
    `events`.
13. **Serial framing** (sections 1.1, 7.1), *v1.x per link*: the u16 prefix stays on USB CDC and TCP; a raw UART MAY use
    COBS with a CRC-16/CCITT-FALSE, chosen by configuration. Frames are unchanged. Implemented in `src/stream.mjs`
    (`encodeCobs`, `cobsReader`, `crc16`) and `c/voltergeist.h` (`vg_cobs_wrap`, `vg_cobs_reader`, `vg_crc16`), the
    C writer checked byte for byte against the JS one.

New in the C core for these, all allocation free: `vg_limit_start`, `vg_playout.hold` (per channel interp hold) and a
read behind the playhead that holds, `vg_map_channel_t.interp_hold`, `.has_rest` and `.rest`, `VG_ROLE_CLASH`, and
the COBS and CRC-16 functions. The receiver behaviours of items 1, 2, 4 and 5 live in the receiver, which the C core
does not have; `c/trace.c` shows them on top of it.
