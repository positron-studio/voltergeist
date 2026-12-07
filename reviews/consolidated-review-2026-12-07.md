# Voltergeist — consolidated technical and product review

## Current decision brief (7 December 2026)

This document supersedes the earlier separate reviews. The detailed findings below preserve the original audit as a verification backlog, not a list of confirmed current defects. The latest review encountered inconsistent deployed and GitHub revisions (457 versus 827 lines); pin a commit and verify every finding before changing code. No independent physical hardware validation was performed.

### Product definition

**Control voltage over digital links.** Voltergeist transports timestamped control samples and events to receivers that reconstruct signals for CV-capable hardware. The portable C99 core is central; JavaScript, browser tools, VCV Rack, MIDI and OSC are companion integrations, development tools and test rigs. Do not reposition the project as a universal patchbay.

### Architectural decision

Retain the independent wire protocol. Evaluate RTP only against measurable embedded, serial/USB, timing and implementation-cost requirements; do not migrate by default. SLIP and COBS are optional serial framing mechanisms, not alternatives to the signal protocol. Reuse established clock, recovery and security techniques where appropriate. Avoid feature accumulation.

### Latest review: reconcile before implementation

| Earlier issue | Reported newer revision | Next action |
|---|---|---|
| Interpolation ambiguity | Hold and linear modes added | Verify step and equal-time behavior |
| Stream lifecycle | Stale handling added | Test disconnect, restart and reconnect |
| Initial output and safety | Starting values and local limits added | Measure actual DAC behavior |
| MAP ordering | Immutable IDs and update rules added | Test reordering and wrap |
| Duplicate JSON keys | Last-value-wins defined | Verify both implementations |
| Stream collisions | Relay collision signaling added | Test identity and restart semantics |
| Clock correction | Explicit correction rules added | Test monotonic playback and drift |
| Persistent events | Failure mode addressed | Verify actual recovery, not just documentation |
| Behavioral conformance | 38 traces reported | Run cross-language traces and inspect coverage |
| Navigation and notebook | Improved subpages reported | Verify deployment consistency |
| Public source | GitHub public; stale source-on-request wording reported | Remove stale wording |
| Physical CV proof | Pico USB measured; DAC and Pi wiring not physically validated in reviewed docs | Highest priority: complete actual hardware experiment |

Unlisted historical findings are unverified, not automatically unresolved. Do not add a new mechanism when existing behavior already meets the requirement.

### Homepage: final direction overrides earlier mockups

One compact, diagram-led page. No generic connection map, no separate packet hero, no decorative jumping packets, no arbitrary use-case grid. Lead with the physical CV proposition and C99 portability. The interactive timing diagram **is** the hero.

```text
Control voltage over digital links.
Portable C99 core · Open protocol · JavaScript companion

Try it: jitter versus playback delay
                         shared time axis →
Source waveform       ~~~~~~~~ ~~~~~~~~ ~~~~~~~~
Transmitted batches   [123]    [456]    [789]
Received batches       [123]       [456] [789]
Scheduled output           ~~~~~~~~ ~~~~~~~~ ~~~~~~~~
                     |< delay >|
Jitter [slider]   Playback delay [slider]   Late packets [count]

Software → digital link → C99 receiver + DAC → CV hardware

When to use Voltergeist / existing alternatives
Portable core / tested hardware / tools / specification / GitHub
```

Diagram implementation: one SVG with a common horizontal time scale, sample groups drawn as packet blocks on the transmission and arrival lanes. Jitter changes x positions only; playback delay shifts deadlines and output horizontally. Mark late packets at their deadlines; show gaps or explicitly modeled hold/interpolation rather than inventing perfect reconstruction. Use deterministic seeded jitter for comparison. Label the simulation as such. Include a static SVG fallback and test JavaScript in a real browser, including repeated preview injection and mobile layout. Do not claim actual network traffic.

Hardware diagram: distinguish digital transmission from analog output; the DAC is a hardware component, not part of C99. Show actual supported transports and voltage ranges only when verified.

### Explain alternatives without straw men

| Alternative | When it is sufficient | Why Voltergeist may be useful |
|---|---|---|
| MIDI 1/2 | Musical events and controller interoperability | Explicit sampled-stream reconstruction and playout semantics |
| OSC | Addressed control, including timed bundles | Standardized sample batching, sequence and receiver behavior |
| USB Audio with DC-coupled interface | Direct multichannel CV from a computer | Small custom endpoints and other transports |
| RTP/RTCP | Established timestamped media transport | Domain-specific CV semantics and non-IP embedded links; credible alternative |
| Network audio | Continuous signals with established clocking | Potentially smaller control-specific implementation |
| DMX/Art-Net/sACN | Lighting control | Different channel and timing requirements for CV |
| Ableton Link | Shared tempo and phase | Arbitrary sampled signals, not merely musical synchronization |

Do not claim these standards cannot carry control signals. Show MIDI/OSC interoperability through verified bridges. Explain when users should simply use an existing solution instead.

### Immediate development order

1. Pin repository revision and reconcile deployed documentation; verify current API and test status.
2. Complete laptop → USB → Pico → DAC → CV instrument experiment. Measure actual voltage accuracy, timing, jitter, resolution and disconnect behavior. Publish wiring, firmware, minimal sender, measured results and limitations.
3. Ship a concise reproducible quickstart and the single-page homepage described above. Make C99 prominent: single-header, caller-owned buffers, no dynamic allocation and zero-copy decoding where verified.
4. Close remaining verified semantic gaps and run behavioral conformance tests. Separate normative specification from rationale and engineering history.
5. Package tools and integrations after the core physical workflow works. Avoid speculative features and unverified installation claims.

## Detailed historical technical review (verification backlog)


## Historical protocol review

Earlier proposals below are subordinate to the current decision brief above. Verify before implementation.

## Voltergeist: constructive protocol specification review

### Verdict

The architecture is defensible as an experimental realtime control-signal protocol, but the draft is not yet ready to freeze as an interoperable v1 standard. Preserve the binary format and shared time model. Focus on state, timing, identity, lifecycle and failure recovery rather than adding features.

Scope: based on the preceding review of the draft dated 6 December 2026. Findings should be checked against the current SPEC.md before implementation. This is not a source-code audit or benchmark verification.

### Architectural decision: retain Voltergeist, reuse standards selectively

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

#### Where SLIP or COBS fits

```mermaid
flowchart TD
 A[Control samples and events] --> B[Voltergeist frame]
 B --> C[UDP datagram]
 B --> D[WebSocket message]
 B --> E[Serial framing: existing length prefix or SLIP/COBS]
 E --> F[Serial byte stream]
```

Diagram description: one common Voltergeist frame is carried by alternative transport adapters. SLIP/COBS only delimits serial packets; it does not supply timestamps, clock synchronisation, integrity checking, authentication or event recovery. Consider a CRC separately if corruption detection is needed. Do not add serial framing to transports that already preserve message boundaries. If the current serial link is reliable and reconnect recovery is sufficient, retain the length prefix. Otherwise prototype COBS (bounded overhead) and SLIP (simple escaping), test corruption and recovery, and select at most one default serial profile. Avoid incompatible framing changes without versioning or explicit configuration.

#### RTP decision gate

Before considering migration, implement the same minimal sampled-control workload using existing Voltergeist framing and a candidate RTP payload. Compare code size, RAM, bytes per sample, timing under jitter/loss, browser integration, serial framing needs and implementation effort. Include an embedded endpoint. RTP does not automatically solve application-level state recovery or physical output policy. Retain the current format unless the alternative demonstrably reduces total complexity while preserving required semantics. An RTP gateway can be considered independently of a core migration.

#### Instructions to the coding agent

- Do not interpret this review as a mandate to rewrite the protocol or implement every optional feature.
- Prefer clarified semantics and receiver-local policies over new frame types.
- Separate normative interoperability requirements from reference implementation algorithms.
- Record each proposed change as documentation-only, compatible extension, or breaking wire change; require explicit approval for breaking changes.
- Keep website and distribution improvements independent of protocol redesign. See the companion `voltergeist-website-review.md`.

### What works

- Transport-independent framing across UDP, WebSocket, USB and serial.
- Timestamped sample batches and a shared timeline for continuous signals and discrete events.
- Sample sequence numbers, fixed-delay playout and redundancy.
- Explicit field sizes, byte order and strict length validation.
- Skippable optional extensions and cross-language test vectors.

The central proposition is to trade controlled latency for predictable signal timing. This is not novel networking theory, but it is a useful domain-specific application to control signals and embedded devices.

### P0: resolve before freezing v1

#### 1. Redundant MIDI header inconsistency

The reviewed draft's section 2 permits the R flag on SAMPLES and EVENTS, while section 4.4 defines MIDI redundancy. Reconcile these rules and add positive and negative conformance vectors.

#### 2. Persistent event recovery

Duplicate transmission reduces loss probability but cannot guarantee recovery. Losing a note-off or gate-off can leave persistent state active indefinitely. Late-event dropping can have the same effect.

Distinguish transient triggers from persistent gates and notes. Define state reconciliation, potentially through periodic snapshots, and a reset/panic mechanism. Consider RTP-MIDI recovery journals as prior art. A receiver must have a defined response to loss of a state-changing event.

#### 3. Stream lifecycle

Define startup, active, stale, disconnected and restarted stream behaviour. Specify inactivity handling, receiver joins, sender restart and identifier reuse. Holding the last value indefinitely should be an explicit receiver policy, not an accidental default. Receiver-local fallback must be configurable for physical outputs.

#### 4. Output constraints are not safety guarantees

Optional sender-provided clamps and slew limits cannot guarantee physical safety. Older receivers may ignore them; initial output, events and changing limits may bypass intended restrictions. Separate sender metadata, receiver-local constraints and hardware protection. Specify precedence, initial output and conflicting clamp/slew behaviour. Avoid implying safety certification.

### P1: clarify core semantics

#### 5. Clock model and corrections

An offset-only model is t_receiver = t_sender + b. Independent clock rates require accounting for drift, potentially using t_receiver = a * t_sender + b. At 50 ppm, uncompensated drift reaches 30 ms in ten minutes. Periodic offset updates help, but their effect on queued samples must be defined.

Require monotonic clocks, define discontinuity and restart handling, and specify whether queued samples are rescheduled. Avoid backwards playheads and duplicate event execution. Smooth correction is preferable where practical; a full rate estimator can remain optional.

#### 6. Network asymmetry

Four-timestamp clock exchanges cannot distinguish persistent path asymmetry from clock offset. The bias is half the difference between forward and reverse delays, with sign depending on convention. Low-RTT filtering cannot eliminate this fundamental limitation.

Distinguish timestamp resolution, clock estimation accuracy, output scheduling accuracy and end-to-end latency. Do not equate microsecond timestamps with microsecond synchronisation.

#### 7. Multiple receivers

Independent receivers choosing different playout delays will not reproduce the same event simultaneously even with perfect clock estimates. Define a shared presentation timeline or common delay configuration. Specify whether the protocol promises local timing fidelity or cross-receiver synchronisation.

#### 8. Self-contained sample timing

Inferring regular sample rate from two frames introduces startup, reordering and restart ambiguity. Either require a MAP for regular batches or include an explicit sample period in the frame. The latter is a proposed wire-format change, not a requirement if an equally unambiguous alternative exists. Define rounding and timestamp precision.

#### 9. Interpolation and steps

A single irregular sample does not necessarily encode a precisely timed step when linear interpolation is mandatory. Define linear versus zero-order-hold semantics, ideally per channel. Clarify whether irregular samples represent observations or scheduled value changes. Specify equal-timestamp behaviour.

#### 10. Stream identity

A 16-bit random identifier has roughly a 7.3% collision probability among 100 streams in a shared namespace. Consider 32-bit IDs or explicitly scope identifiers to source/session identity and preserve that scope through relays. Wider IDs alone do not solve restart identity.

#### 11. MAP lifecycle

Reordered MAP frames must not roll back configuration or reinterpret old samples. Define immutable map identities, activation boundaries and handling of unknown maps. A simpler v1 alternative is requiring a new stream identity when channel configuration changes.

### Transport profiles

Keep the common frame format, but recognise different transport behaviour.

- UDP: datagram size guidance, pacing, congestion response, loss and reordering.
- WebSocket/TCP: bounded queues, stale-data dropping, backpressure and head-of-line blocking limitations.
- Serial: length-prefix corruption recovery; consider COBS or SLIP where appropriate.

Do not assume reliable transport implies realtime delivery. A 65,535-byte frame cannot fit in an ordinary IPv4 UDP payload; practical datagram limits should also avoid fragmentation where possible.

### Extensions and security

Distinguish optional extensions from mandatory-to-understand semantics. An unsupported critical extension must not silently degrade into an unsafe or unauthenticated operation. Define authentication requirements, replay protection and trust boundaries at the appropriate transport/session layer before recommending internet-facing physical control. Receiver-local output policies must not be remotely bypassable.

### Behavioural conformance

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

### Additional specification cleanup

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

### Minimal implementation profiles

Proposed mandatory core: timestamped multichannel floating-point samples, sequence numbers, stream identity, explicit sample timing and frame validation. Define which receiver behaviours are mandatory even for this core.

Optional profiles may cover metadata, events, clock exchange, MIDI, compact encodings, redundancy and advanced output policy. Specify dependencies and how peers know which profiles are supported. Avoid making optionality itself a source of incompatibility.

A minimal embedded sender should not require JSON parsing, MIDI, clock exchanges or receiver reports merely to transmit samples. Document a minimal sender and receiver from scratch.

### Prior art and architectural rationale

- OSC: addressed messages; Voltergeist adds a sampled-stream model and defined playout semantics.
- RTP/RTCP: timestamped media transport, sequencing and feedback; the strongest alternative is a control-signal RTP payload format.
- RTP-MIDI: relevant state-recovery techniques.
- Ableton Link: shared tempo and phase rather than arbitrary control streams.
- MQTT: general messaging rather than scheduled signal playback.
- Networked audio: related timing and buffering techniques, typically with audio-oriented semantics.

A separate wire format is defensible if small embedded implementations, browser use and non-IP transports are central requirements. Evaluate whether an RTP payload format meets those goals using the decision gate above; do not assume it fails. Do not claim novelty for established timing techniques.

### Recommended development sequence

1. Verify each finding against the latest specification and implementation. Classify as confirmed contradiction, ambiguity, limitation or design proposal.
2. Resolve persistent state, lifecycle and local output policy.
3. Clarify timing, interpolation, identity and map semantics.
4. Define minimal interoperable profiles and transport-specific requirements.
5. Add behavioural conformance traces and test independent implementations.
6. Freeze v1 only after the observable semantics are stable.

Do not automatically implement every proposed mechanism. Prefer the smallest change that makes behaviour unambiguous. Document deliberate limitations rather than expanding the protocol to cover every possible use case.

### Acceptance criterion

An independent developer should be able to implement a minimal sender and receiver from SPEC.md alone, reproduce the conformance traces, and understand what happens under loss, reordering, clock changes, restart and disconnection without consulting the reference implementation.

The core abstraction is values, channels and time. Everything else should support those three things.

### References for verification

- https://github.com/positron-studio/voltergeist
- https://github.com/positron-studio/voltergeist/blob/main/SPEC.md
- https://www.rfc-editor.org/rfc/rfc3550 (RTP)
- https://www.rfc-editor.org/rfc/rfc6295 (RTP-MIDI)
- https://www.rfc-editor.org/rfc/rfc5905 (NTP)

The prior-art references are suggested reading, not independently audited sources for this review.

- https://www.rfc-editor.org/rfc/rfc1055 (SLIP)
- https://www.rfc-editor.org/rfc/rfc8446 (TLS 1.3)
- https://www.rfc-editor.org/rfc/rfc9147 (DTLS 1.3)

## Historical website and tooling review

Earlier proposals below are subordinate to the current decision brief above. Verify before implementation.

## Voltergeist: website, tooling and developer experience review

### Scope and decision

This brief consolidates the earlier reviews of https://voltergeist.positron.studio/ and https://github.com/positron-studio/voltergeist. It is intended for a developer or coding agent. It is not a fresh crawl, code audit or hardware test. Verify current routes, APIs and capabilities before editing. The companion specification review addresses protocol correctness separately.

**Keep the independent Voltergeist protocol for now. Do not replace it with RTP as part of this redesign.** The goal is to make the existing project understandable, useful and hackable, not to create another architecture or accumulate features.

### 1. Diagnosis

The website follows the history of building Voltergeist rather than the journey of using it. It exposes binary formats, clock statistics, hardware research and engineering workarounds before establishing what a visitor can make. It mixes a protocol, libraries, tools, reference hardware and development notes into one documentation surface.

The repository is public; remove stale source-on-request language if still present. Earlier inspection indicated a private npm manifest and no unified CLI entry point; verify before acting. Source availability is not the same as hackability.

A successful site answers three questions immediately:

- What can I connect or build?
- How do I get a working result in five minutes?
- How do I modify or implement it myself?

### 2. Protocol decision: RTP, OSC, MIDI and serial

RTP means Real-time Transport Protocol (RFC 3550). It provides timestamps, sequence numbers and media stream identity, with RTCP providing associated reporting and timing information. It does not by itself define Voltergeist's control-channel payload, interpolation, event recovery or receiver playout policy.

| Option | Benefits | Costs | Recommendation |
|---|---|---|---|
| Existing Voltergeist framing | Small, transport-independent, suited to embedded endpoints | Own interoperability and failure semantics | Retain now |
| RTP with custom control payload | Established media ecosystem and timing conventions | Payload design, session conventions, embedded and serial adaptation | Evaluate experimentally only |
| OSC | Existing creative software compatibility | No common sampled-stream reconstruction contract | Provide bridge |
| MIDI / RTP-MIDI | Existing musical ecosystem | Not a general continuous multichannel signal model | Provide bridge |
| SLIP or COBS | Byte-stream framing and resynchronization | Not a timing or control protocol | Consider for unreliable serial links |
| TLS / DTLS / SRTP | Established security mechanisms for appropriate transports | Deployment and key management | Reuse where applicable; do not invent cryptography |

If the remembered term was SLIP rather than RTP: SLIP is a framing technique, not a replacement for Voltergeist. COBS is another framing option. Neither supplies timestamps or signal semantics.

#### Architecture decision gate

Before freezing v1, optionally implement a tiny RTP control-payload prototype and compare it with the current protocol on the same workload: implementation size, RAM, bytes per sample, timing under jitter/loss, browser integration, serial integration, interoperability and debugging effort. Migrate only if it demonstrably reduces total complexity. Do not maintain two competing core protocols indefinitely.

Reuse proven ideas from RTP/RTCP, NTP, RTP-MIDI recovery journals and existing transport libraries. Do not treat reuse of ideas as a requirement to adopt the entire stack.

References for investigation (not independently audited in this review): RFC 3550 (RTP), RFC 6295 (RTP-MIDI), RFC 5905 (NTP), RFC 1055 (SLIP), RFC 3711 (SRTP).

### 3. Positioning

Suggested technical description: **An open protocol and toolkit for streaming timestamped control signals and musical events between software, instruments and electronics.**

Suggested creative headline: **Patch across machines.**

The distinctive abstraction is values, channels and time. The promise is scheduled reconstruction of control signals, not universal connectivity or zero latency. Avoid claims of guaranteed synchronization, production readiness or safety unless supported by evidence.

### 4. Audience journeys

| Audience | First task | Success |
|---|---|---|
| Curious artist | Try a browser signal | Immediate observable response |
| Musician | Connect MIDI or VCV | A controllable instrument |
| Hardware hacker | Build a CV endpoint | Tested wiring and firmware |
| Developer | Send and receive samples | Minimal runnable code |
| Protocol implementer | Implement frames | Normative spec and conformance traces |

Do not force all audiences through the same tutorial.

### 5. Information architecture

Primary navigation: Tools / Examples / Develop / Protocol / GitHub. Home provides orientation. Preserve redirects and useful engineering notes.

| Existing section (verify route) | Proposed treatment |
|---|---|
| Home | Outcome, live demo, practical entry points |
| Start | Tested quickstarts by task |
| Why | Concise decision guide and prior art |
| Spec | Canonical normative specification |
| Hardware | Tested builds separated from research |
| Pico | Firmware, wiring, flashing, troubleshooting |
| C | Minimal buildable integration |
| Tools | Launchable utilities |
| Vectors | Conformance reference |

Move machine-specific workarounds, shopping research, test histories and development diaries into an engineering notebook. Do not silently delete them.

#### Diagram A: site hierarchy

```mermaid
flowchart TD
 H[Home] --> T[Tools]
 H --> E[Examples]
 H --> D[Develop]
 H --> P[Protocol]
 H --> G[GitHub]
 T --> S[Send and monitor]
 E --> V[VCV and hardware recipes]
 D --> L[Libraries and CLI]
 P --> C[Specification and conformance]
```

Rendering brief: simple tree, equal-weight primary destinations, no decorative network mesh. GitHub is a visible external link.

### 6. Homepage

Order: concise proposition; live demo; verified connection recipes; installation and integration links; why timing matters; status and limitations.

Suggested copy:

> # Patch across machines.
> Stream timestamped control signals and musical events between software, instruments and electronics.
>
> Try a connection · Read the protocol · View source

#### Diagram B: hero signal path

```mermaid
flowchart LR
 A[Signal source] --> B[Timestamped samples]
 B --> C[Transport]
 C --> D[Scheduled output]
```

Rendering brief: left waveform, middle packet blocks, right reconstructed waveform. Show output shifted in time. Label only supported transports. Thin SVG lines, readable labels, one accent color. No stock imagery.

#### Diagram C: homepage wireframe

```text
voltergeist                   Tools Examples Develop Protocol GitHub

Patch across machines.
Timestamped control signals between software and electronics.
[Try it] [Read the spec]

SOURCE              CONNECTION             OUTPUT
[XY pad / LFO] ---- [status, latency] ---- [scope / visual response]

Make something
[Phone → browser] [Browser → VCV] [Code → hardware]

Install / Integrate / Understand
[JS] [C] [CLI] [Firmware] [Protocol]

Project status · Known limitations · MIT · GitHub
```

Rendering brief: compact instrument-panel aesthetic, not a SaaS marketing page. Keep demo above the fold where feasible. On mobile stack source, connection and output.

### 7. Live tools

The waveform/relay statistics demo is valuable for engineering validation but weak as a creative entry point. Build the smallest real end-to-end demo: a source control and receiver visualization, with a second-device link if supported. Clearly distinguish local simulation from actual transmission.

Expose relay URL, room ID, clock settings, mapping, buffer size and diagnostics progressively. Provide sensible defaults, copyable connection links and clear errors. Do not imply multi-receiver support until validated.

#### Diagram D: tool workflow

```mermaid
flowchart LR
 A[Choose source] --> B[Connect]
 B --> C[Choose destination]
 C --> D[Observe signal]
 D --> E[Inspect diagnostics]
 B --> F[Connection error]
 F --> B
```

Rendering brief: compact routing panel rather than a giant node editor. Source and destination selectors, channel names and units, live scope, connection state. Advanced diagnostics collapsible.

Tool requirements:

- Sender: XY pad, faders, oscillator, MIDI input where supported.
- Receiver: scope, channel values, supported output adapters.
- Connection: copy link, optional QR, explicit disconnect.
- Diagnostics: loss, late packets, estimated clock offset, playout delay, queue state where measurable.
- Errors: permission denied, unavailable transport, disconnected peer, incompatible version, stale stream.
- Accessibility: keyboard controls, visible focus, text status in addition to color, reduced motion.

### 8. Reproducible examples

| Recipe | Required evidence |
|---|---|
| Phone to browser | Working connection and receiver |
| Browser to VCV Rack | Installable compatible plugin and patch |
| MIDI bridge | Supported platform, permissions, tested routing |
| Pico CV receiver | Tested schematic, firmware, voltage range and fallback |
| Sensor to software | Minimal sender and receiver code |
| One source to sound and visuals | Validated fan-out and timing; otherwise planned |

Each recipe states outcome, prerequisites, setup, expected result, troubleshooting, tested versions, limitations and source links. Show actual screenshots or recordings, not speculative product imagery.

#### Diagram E: recipe connection

```mermaid
flowchart LR
 A[Phone browser] --> B[Supported transport]
 B --> C[Receiver]
 C --> D[Instrument or visualization]
```

Rendering brief: label each arrow with actual transport and endpoints with requirements. Physical hardware requires a separate verified electrical schematic with pins, grounding and voltage ranges. Conceptual diagrams are not wiring instructions.

### 9. Distribution and developer experience

| Component | Desired distribution |
|---|---|
| JavaScript | Installable package with stable exports |
| C99 | Drop-in source/header and buildable example |
| CLI | Discoverable command with help and defaults |
| VCV Rack | Versioned installable plugin |
| Pico | Versioned firmware artifact and flashing guide |
| Browser | Direct tool URLs |
| Protocol | Versioned spec and conformance suite |

Do not advertise packages or commands until they exist. A hypothetical `send()` / `receive()` API is a design sketch, not current documentation. Verify examples against actual exports. Provide a two-terminal sender/receiver example and expected output. A benchmark alone is not a useful quickstart.

#### Diagram F: architecture layers

```mermaid
flowchart TD
 A[Applications: browser, VCV, hardware] --> B[Toolkit: JS, C, CLI]
 B --> C[Protocol: frames, timing, semantics]
 C --> D[Transport profiles]
```

Rendering brief: four stacked bands. Explain that applications can implement the protocol directly. Keep internals out of the homepage hero.

### 10. Protocol documentation

Keep the normative spec canonical and versioned. Separate tutorials from normative requirements. Suggested order: mental model, minimal frame example, timing, channels and events, transport profiles, complete reference, conformance.

#### Diagram G: timing explanation

```text
Source time:       •----•----•----•----•
Packet arrivals:     ••-------•-•------•
Scheduled output:          •----•----•----•----•
```

Rendering brief: common time axis, capture timestamps, arrival times, scheduled presentation times and playout delay. Show a late packet separately. Buffering trades latency for jitter tolerance; it does not eliminate loss, drift or asymmetry.

Link the companion specification review for state recovery, stream lifecycle, clock correction, interpolation, map identity, transport behavior and conformance. Verify findings against the current draft. Do not expand the protocol merely to satisfy the website design.

### 11. Trust and status

Publish a capability matrix distinguishing implemented, tested, experimental and planned. Link evidence and release versions. Clarify hardware validation, browser permissions, supported transports, multi-receiver behavior, authentication and disconnect/fallback policies.

Distinguish timestamp resolution from synchronization accuracy. Benchmarks should report platform, transport, sample rate, buffer size, duration and timing-error distribution. Separate loopback from hardware measurements. Do not imply physical safety guarantees from optional output clamps.

### 12. Visual system

Understated technical instrument aesthetic: readable sans-serif prose, monospace for code and measurements, neutral surfaces, one functional accent. Responsive SVG diagrams with text alternatives. Avoid decorative badges, repetitive cards, marketing fluff and unnecessary animation. Support light/dark themes if feasible.

Load explanatory content without a live relay; lazy-load demos and hardware media. Provide fallback text when JavaScript, Web MIDI or transport access is unavailable. Ensure navigation, code copying and deep links work on mobile.

Design references: OSC for a simple mental model; Ableton Link for outcome-first explanation; Tailscale for hiding infrastructure; p5.js for immediate experimentation; Monome for practical creative hardware culture. References, not templates to copy wholesale.

### 13. Implementation priorities

#### P0: remove adoption blockers

- Audit routes, capabilities, repository links and current APIs.
- Rewrite homepage and README around one concrete use case.
- Ship one verified browser-to-browser or browser-to-VCV workflow.
- Make the quickstart reproducible on a clean environment.
- Publish accurate status and limitations.

#### P1: make it hackable

- Package libraries and release artifacts where feasible.
- Consolidate browser tools around source, connection, destination and monitor.
- Publish one tested hardware recipe.
- Separate development notes from public onboarding.
- Add diagrams A–G as appropriate; prefer SVG or accessible HTML over screenshots of text.

#### P2: validate and refine

- Observe an independent developer using the quickstart without assistance.
- Test mobile, keyboard navigation, disconnects and errors.
- Compare RTP only if a real architectural question remains.
- Improve protocol conformance separately; avoid speculative feature expansion.

### 14. Acceptance criteria

- A visitor can explain what Voltergeist does after reading the first screen.
- A new visitor can reach a working demo in one click and understand whether it is local or networked.
- A developer can run a verified sender/receiver example without reading the wire format.
- Every advertised installation artifact exists and matches the documented version.
- Experimental features are clearly labeled; no unverified hardware or security claims.
- Existing useful documentation remains reachable through stable links or redirects.
- Diagrams explain actual architecture, timing and connections rather than decorating pages.
- The redesign does not require replacing the protocol, changing the wire format or building a giant new application.

### 15. Instructions to the implementation agent

Inspect the current repository and website source first. Identify the actual build system, routes, APIs and deploy process. Produce a concise capability inventory and flag any stale assumptions in this brief. Reuse existing tools and components. Prefer deleting duplication and simplifying navigation to introducing abstractions. Implement in small reviewable changes. Run existing tests, build the site and manually exercise the advertised workflows where possible. Report untested hardware and unavailable dependencies explicitly. Do not invent benchmark results, releases or working integrations. Keep protocol changes in a separate reviewable workstream.

The desired outcome: visitors should feel they can build something with Voltergeist, not that they must study Voltergeist before beginning.
