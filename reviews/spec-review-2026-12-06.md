# Voltergeist: constructive protocol specification review

## Verdict

The architecture is defensible as an experimental realtime control-signal protocol, but the draft is not yet ready to freeze as an interoperable v1 standard. Preserve the binary format and shared time model. Focus on state, timing, identity, lifecycle and failure recovery rather than adding features.

Scope: based on the preceding review of the draft dated 6 December 2026. Findings should be checked against the current SPEC.md before implementation. This is not a source-code audit or benchmark verification.

## Architectural decision: retain Voltergeist, reuse standards selectively

**Recommendation: keep the existing wire protocol. Do not migrate to RTP or replace the specification as part of this review.** This is a provisional engineering decision based on the stated embedded, browser and non-IP transport requirements, not a measured comparison of implementations.

| Standard | Role | Decision |
|---|---|---|
| RTP / RTCP (RFC 3550) | Timestamped streaming and feedback | Evaluate as an alternative payload architecture; no migration without evidence |
| RTP-MIDI (RFC 6295) | Musical event recovery | Study recovery semantics; avoid importing the entire mechanism unnecessarily |
| NTP (RFC 5905) | Clock estimation | Reuse established equations and document uncertainty; full NTP implementation not required |
| OSC / MIDI | Existing application interfaces | Bridge at endpoints; do not replace the sampled-signal core |
| SLIP (RFC 1055) / COBS | Serial packet delimiting and resynchronisation | Evaluate only for byte-stream transport; neither replaces Voltergeist |
| TLS / DTLS | Secure transport | Use established implementations where appropriate; do not invent cryptography |
| SRTP | RTP-specific security | Relevant only if an RTP profile is adopted |

### Where SLIP or COBS fits

```mermaid
flowchart TD
 A[Control samples and events] --> B[Voltergeist frame]
 B --> C[UDP datagram]
 B --> D[WebSocket message]
 B --> E[Serial framing: existing length prefix or SLIP/COBS]
 E --> F[Serial byte stream]
```

Diagram description: one common Voltergeist frame is carried by alternative transport adapters. SLIP/COBS only delimits serial packets; it does not supply timestamps, clock synchronisation, integrity checking, authentication or event recovery. Consider a CRC separately if corruption detection is needed. Do not add serial framing to transports that already preserve message boundaries. If the current serial link is reliable and reconnect recovery is sufficient, retain the length prefix. Otherwise prototype COBS (bounded overhead) and SLIP (simple escaping), test corruption and recovery, and select at most one default serial profile. Avoid incompatible framing changes without versioning or explicit configuration.

### RTP decision gate

Before considering migration, implement the same minimal sampled-control workload using existing Voltergeist framing and a candidate RTP payload. Compare code size, RAM, bytes per sample, timing under jitter/loss, browser integration, serial framing needs and implementation effort. Include an embedded endpoint. RTP does not automatically solve application-level state recovery or physical output policy. Retain the current format unless the alternative demonstrably reduces total complexity while preserving required semantics. An RTP gateway can be considered independently of a core migration.

### Instructions to the coding agent

- Do not interpret this review as a mandate to rewrite the protocol or implement every optional feature.
- Prefer clarified semantics and receiver-local policies over new frame types.
- Separate normative interoperability requirements from reference implementation algorithms.
- Record each proposed change as documentation-only, compatible extension, or breaking wire change; require explicit approval for breaking changes.
- Keep website and distribution improvements independent of protocol redesign. See the companion `voltergeist-website-review.md`.

## What works

- Transport-independent framing across UDP, WebSocket, USB and serial.
- Timestamped sample batches and a shared timeline for continuous signals and discrete events.
- Sample sequence numbers, fixed-delay playout and redundancy.
- Explicit field sizes, byte order and strict length validation.
- Skippable optional extensions and cross-language test vectors.

The central proposition is to trade controlled latency for predictable signal timing. This is not novel networking theory, but it is a useful domain-specific application to control signals and embedded devices.

## P0: resolve before freezing v1

### 1. Redundant MIDI header inconsistency

The reviewed draft's section 2 permits the R flag on SAMPLES and EVENTS, while section 4.4 defines MIDI redundancy. Reconcile these rules and add positive and negative conformance vectors.

### 2. Persistent event recovery

Duplicate transmission reduces loss probability but cannot guarantee recovery. Losing a note-off or gate-off can leave persistent state active indefinitely. Late-event dropping can have the same effect.

Distinguish transient triggers from persistent gates and notes. Define state reconciliation, potentially through periodic snapshots, and a reset/panic mechanism. Consider RTP-MIDI recovery journals as prior art. A receiver must have a defined response to loss of a state-changing event.

### 3. Stream lifecycle

Define startup, active, stale, disconnected and restarted stream behaviour. Specify inactivity handling, receiver joins, sender restart and identifier reuse. Holding the last value indefinitely should be an explicit receiver policy, not an accidental default. Receiver-local fallback must be configurable for physical outputs.

### 4. Output constraints are not safety guarantees

Optional sender-provided clamps and slew limits cannot guarantee physical safety. Older receivers may ignore them; initial output, events and changing limits may bypass intended restrictions. Separate sender metadata, receiver-local constraints and hardware protection. Specify precedence, initial output and conflicting clamp/slew behaviour. Avoid implying safety certification.

## P1: clarify core semantics

### 5. Clock model and corrections

An offset-only model is t_receiver = t_sender + b. Independent clock rates require accounting for drift, potentially using t_receiver = a * t_sender + b. At 50 ppm, uncompensated drift reaches 30 ms in ten minutes. Periodic offset updates help, but their effect on queued samples must be defined.

Require monotonic clocks, define discontinuity and restart handling, and specify whether queued samples are rescheduled. Avoid backwards playheads and duplicate event execution. Smooth correction is preferable where practical; a full rate estimator can remain optional.

### 6. Network asymmetry

Four-timestamp clock exchanges cannot distinguish persistent path asymmetry from clock offset. The bias is half the difference between forward and reverse delays, with sign depending on convention. Low-RTT filtering cannot eliminate this fundamental limitation.

Distinguish timestamp resolution, clock estimation accuracy, output scheduling accuracy and end-to-end latency. Do not equate microsecond timestamps with microsecond synchronisation.

### 7. Multiple receivers

Independent receivers choosing different playout delays will not reproduce the same event simultaneously even with perfect clock estimates. Define a shared presentation timeline or common delay configuration. Specify whether the protocol promises local timing fidelity or cross-receiver synchronisation.

### 8. Self-contained sample timing

Inferring regular sample rate from two frames introduces startup, reordering and restart ambiguity. Either require a MAP for regular batches or include an explicit sample period in the frame. The latter is a proposed wire-format change, not a requirement if an equally unambiguous alternative exists. Define rounding and timestamp precision.

### 9. Interpolation and steps

A single irregular sample does not necessarily encode a precisely timed step when linear interpolation is mandatory. Define linear versus zero-order-hold semantics, ideally per channel. Clarify whether irregular samples represent observations or scheduled value changes. Specify equal-timestamp behaviour.

### 10. Stream identity

A 16-bit random identifier has roughly a 7.3% collision probability among 100 streams in a shared namespace. Consider 32-bit IDs or explicitly scope identifiers to source/session identity and preserve that scope through relays. Wider IDs alone do not solve restart identity.

### 11. MAP lifecycle

Reordered MAP frames must not roll back configuration or reinterpret old samples. Define immutable map identities, activation boundaries and handling of unknown maps. A simpler v1 alternative is requiring a new stream identity when channel configuration changes.

## Transport profiles

Keep the common frame format, but recognise different transport behaviour.

- UDP: datagram size guidance, pacing, congestion response, loss and reordering.
- WebSocket/TCP: bounded queues, stale-data dropping, backpressure and head-of-line blocking limitations.
- Serial: length-prefix corruption recovery; consider COBS or SLIP where appropriate.

Do not assume reliable transport implies realtime delivery. A 65,535-byte frame cannot fit in an ordinary IPv4 UDP payload; practical datagram limits should also avoid fragmentation where possible.

## Extensions and security

Distinguish optional extensions from mandatory-to-understand semantics. An unsupported critical extension must not silently degrade into an unsafe or unauthenticated operation. Define authentication requirements, replay protection and trust boundaries at the appropriate transport/session layer before recommending internet-facing physical control. Receiver-local output policies must not be remotely bypassable.

## Behavioural conformance

Binary encoding vectors are necessary but insufficient. Use a deterministic virtual clock and identical packet traces across JavaScript and C implementations. Compare observable output timelines.

| Scenario | Expected behaviour to specify and test |
|---|---|
| Reordered samples | Correct temporal order |
| Duplicate trigger | Executes once |
| Lost note-off | Defined state recovery |
| Sender disconnect | Configured fallback |
| Clock correction | No backwards playhead or duplicate events |
| MAP reordering | No unintended rollback |
| Equal timestamps | Deterministic ordering |
| Sequence wrap | Correct modular comparison |
| Sender restart | Old state cannot contaminate new stream |
| Receiver joins late | Defined initial state |
| Excessive future timestamp | Bounded memory |
| Network congestion | Bounded queues |
| Step-valued channel | No premature interpolation |
| Unknown critical extension | Reject rather than silently ignore |
| Invalid numeric values | Defined rejection or handling |

## Additional specification cleanup

Verify these section-specific observations against the current draft:

- §1.2: distinguish maximum frame size from UDP payload limits.
- §4.1: finite ranges, inverted or incomplete metadata ranges.
- §4.2: first event offset and header timestamp semantics; equal-time ordering.
- §4.3: duplicate JSON keys and metadata validation.
- §4.4: SysEx size limit versus claims of unrestricted MIDI support.
- §5.1: unknown HELLO roles.
- §5.2–5.4: clock field validation and freshness.
- §5.5: loss/recovery accounting for duplicate and late packets.
- §6: equal-time interpolation and output constraints.
- §7: transport pacing and congestion guidance.

## Minimal implementation profiles

Proposed mandatory core: timestamped multichannel floating-point samples, sequence numbers, stream identity, explicit sample timing and frame validation. Define which receiver behaviours are mandatory even for this core.

Optional profiles may cover metadata, events, clock exchange, MIDI, compact encodings, redundancy and advanced output policy. Specify dependencies and how peers know which profiles are supported. Avoid making optionality itself a source of incompatibility.

A minimal embedded sender should not require JSON parsing, MIDI, clock exchanges or receiver reports merely to transmit samples. Document a minimal sender and receiver from scratch.

## Prior art and architectural rationale

- OSC: addressed messages; Voltergeist adds a sampled-stream model and defined playout semantics.
- RTP/RTCP: timestamped media transport, sequencing and feedback; the strongest alternative is a control-signal RTP payload format.
- RTP-MIDI: relevant state-recovery techniques.
- Ableton Link: shared tempo and phase rather than arbitrary control streams.
- MQTT: general messaging rather than scheduled signal playback.
- Networked audio: related timing and buffering techniques, typically with audio-oriented semantics.

A separate wire format is defensible if small embedded implementations, browser use and non-IP transports are central requirements. Evaluate whether an RTP payload format meets those goals using the decision gate above; do not assume it fails. Do not claim novelty for established timing techniques.

## Recommended development sequence

1. Verify each finding against the latest specification and implementation. Classify as confirmed contradiction, ambiguity, limitation or design proposal.
2. Resolve persistent state, lifecycle and local output policy.
3. Clarify timing, interpolation, identity and map semantics.
4. Define minimal interoperable profiles and transport-specific requirements.
5. Add behavioural conformance traces and test independent implementations.
6. Freeze v1 only after the observable semantics are stable.

Do not automatically implement every proposed mechanism. Prefer the smallest change that makes behaviour unambiguous. Document deliberate limitations rather than expanding the protocol to cover every possible use case.

## Acceptance criterion

An independent developer should be able to implement a minimal sender and receiver from SPEC.md alone, reproduce the conformance traces, and understand what happens under loss, reordering, clock changes, restart and disconnection without consulting the reference implementation.

The core abstraction is values, channels and time. Everything else should support those three things.

## References for verification

- https://github.com/positron-studio/voltergeist
- https://github.com/positron-studio/voltergeist/blob/main/SPEC.md
- https://www.rfc-editor.org/rfc/rfc3550 (RTP)
- https://www.rfc-editor.org/rfc/rfc6295 (RTP-MIDI)
- https://www.rfc-editor.org/rfc/rfc5905 (NTP)

The prior-art references are suggested reading, not independently audited sources for this review.

- https://www.rfc-editor.org/rfc/rfc1055 (SLIP)
- https://www.rfc-editor.org/rfc/rfc8446 (TLS 1.3)
- https://www.rfc-editor.org/rfc/rfc9147 (DTLS 1.3)
