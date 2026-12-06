# Voltergeist: website, tooling and developer experience review

## Scope and decision

This brief consolidates the earlier reviews of https://voltergeist.positron.studio/ and https://github.com/positron-studio/voltergeist. It is intended for a developer or coding agent. It is not a fresh crawl, code audit or hardware test. Verify current routes, APIs and capabilities before editing. The companion specification review addresses protocol correctness separately.

**Keep the independent Voltergeist protocol for now. Do not replace it with RTP as part of this redesign.** The goal is to make the existing project understandable, useful and hackable, not to create another architecture or accumulate features.

## 1. Diagnosis

The website follows the history of building Voltergeist rather than the journey of using it. It exposes binary formats, clock statistics, hardware research and engineering workarounds before establishing what a visitor can make. It mixes a protocol, libraries, tools, reference hardware and development notes into one documentation surface.

The repository is public; remove stale source-on-request language if still present. Earlier inspection indicated a private npm manifest and no unified CLI entry point; verify before acting. Source availability is not the same as hackability.

A successful site answers three questions immediately:

- What can I connect or build?
- How do I get a working result in five minutes?
- How do I modify or implement it myself?

## 2. Protocol decision: RTP, OSC, MIDI and serial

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

### Architecture decision gate

Before freezing v1, optionally implement a tiny RTP control-payload prototype and compare it with the current protocol on the same workload: implementation size, RAM, bytes per sample, timing under jitter/loss, browser integration, serial integration, interoperability and debugging effort. Migrate only if it demonstrably reduces total complexity. Do not maintain two competing core protocols indefinitely.

Reuse proven ideas from RTP/RTCP, NTP, RTP-MIDI recovery journals and existing transport libraries. Do not treat reuse of ideas as a requirement to adopt the entire stack.

References for investigation (not independently audited in this review): RFC 3550 (RTP), RFC 6295 (RTP-MIDI), RFC 5905 (NTP), RFC 1055 (SLIP), RFC 3711 (SRTP).

## 3. Positioning

Suggested technical description: **An open protocol and toolkit for streaming timestamped control signals and musical events between software, instruments and electronics.**

Suggested creative headline: **Patch across machines.**

The distinctive abstraction is values, channels and time. The promise is scheduled reconstruction of control signals, not universal connectivity or zero latency. Avoid claims of guaranteed synchronization, production readiness or safety unless supported by evidence.

## 4. Audience journeys

| Audience | First task | Success |
|---|---|---|
| Curious artist | Try a browser signal | Immediate observable response |
| Musician | Connect MIDI or VCV | A controllable instrument |
| Hardware hacker | Build a CV endpoint | Tested wiring and firmware |
| Developer | Send and receive samples | Minimal runnable code |
| Protocol implementer | Implement frames | Normative spec and conformance traces |

Do not force all audiences through the same tutorial.

## 5. Information architecture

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

### Diagram A: site hierarchy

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

## 6. Homepage

Order: concise proposition; live demo; verified connection recipes; installation and integration links; why timing matters; status and limitations.

Suggested copy:

> # Patch across machines.
> Stream timestamped control signals and musical events between software, instruments and electronics.
>
> Try a connection · Read the protocol · View source

### Diagram B: hero signal path

```mermaid
flowchart LR
 A[Signal source] --> B[Timestamped samples]
 B --> C[Transport]
 C --> D[Scheduled output]
```

Rendering brief: left waveform, middle packet blocks, right reconstructed waveform. Show output shifted in time. Label only supported transports. Thin SVG lines, readable labels, one accent color. No stock imagery.

### Diagram C: homepage wireframe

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

## 7. Live tools

The waveform/relay statistics demo is valuable for engineering validation but weak as a creative entry point. Build the smallest real end-to-end demo: a source control and receiver visualization, with a second-device link if supported. Clearly distinguish local simulation from actual transmission.

Expose relay URL, room ID, clock settings, mapping, buffer size and diagnostics progressively. Provide sensible defaults, copyable connection links and clear errors. Do not imply multi-receiver support until validated.

### Diagram D: tool workflow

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

## 8. Reproducible examples

| Recipe | Required evidence |
|---|---|
| Phone to browser | Working connection and receiver |
| Browser to VCV Rack | Installable compatible plugin and patch |
| MIDI bridge | Supported platform, permissions, tested routing |
| Pico CV receiver | Tested schematic, firmware, voltage range and fallback |
| Sensor to software | Minimal sender and receiver code |
| One source to sound and visuals | Validated fan-out and timing; otherwise planned |

Each recipe states outcome, prerequisites, setup, expected result, troubleshooting, tested versions, limitations and source links. Show actual screenshots or recordings, not speculative product imagery.

### Diagram E: recipe connection

```mermaid
flowchart LR
 A[Phone browser] --> B[Supported transport]
 B --> C[Receiver]
 C --> D[Instrument or visualization]
```

Rendering brief: label each arrow with actual transport and endpoints with requirements. Physical hardware requires a separate verified electrical schematic with pins, grounding and voltage ranges. Conceptual diagrams are not wiring instructions.

## 9. Distribution and developer experience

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

### Diagram F: architecture layers

```mermaid
flowchart TD
 A[Applications: browser, VCV, hardware] --> B[Toolkit: JS, C, CLI]
 B --> C[Protocol: frames, timing, semantics]
 C --> D[Transport profiles]
```

Rendering brief: four stacked bands. Explain that applications can implement the protocol directly. Keep internals out of the homepage hero.

## 10. Protocol documentation

Keep the normative spec canonical and versioned. Separate tutorials from normative requirements. Suggested order: mental model, minimal frame example, timing, channels and events, transport profiles, complete reference, conformance.

### Diagram G: timing explanation

```text
Source time:       •----•----•----•----•
Packet arrivals:     ••-------•-•------•
Scheduled output:          •----•----•----•----•
```

Rendering brief: common time axis, capture timestamps, arrival times, scheduled presentation times and playout delay. Show a late packet separately. Buffering trades latency for jitter tolerance; it does not eliminate loss, drift or asymmetry.

Link the companion specification review for state recovery, stream lifecycle, clock correction, interpolation, map identity, transport behavior and conformance. Verify findings against the current draft. Do not expand the protocol merely to satisfy the website design.

## 11. Trust and status

Publish a capability matrix distinguishing implemented, tested, experimental and planned. Link evidence and release versions. Clarify hardware validation, browser permissions, supported transports, multi-receiver behavior, authentication and disconnect/fallback policies.

Distinguish timestamp resolution from synchronization accuracy. Benchmarks should report platform, transport, sample rate, buffer size, duration and timing-error distribution. Separate loopback from hardware measurements. Do not imply physical safety guarantees from optional output clamps.

## 12. Visual system

Understated technical instrument aesthetic: readable sans-serif prose, monospace for code and measurements, neutral surfaces, one functional accent. Responsive SVG diagrams with text alternatives. Avoid decorative badges, repetitive cards, marketing fluff and unnecessary animation. Support light/dark themes if feasible.

Load explanatory content without a live relay; lazy-load demos and hardware media. Provide fallback text when JavaScript, Web MIDI or transport access is unavailable. Ensure navigation, code copying and deep links work on mobile.

Design references: OSC for a simple mental model; Ableton Link for outcome-first explanation; Tailscale for hiding infrastructure; p5.js for immediate experimentation; Monome for practical creative hardware culture. References, not templates to copy wholesale.

## 13. Implementation priorities

### P0: remove adoption blockers

- Audit routes, capabilities, repository links and current APIs.
- Rewrite homepage and README around one concrete use case.
- Ship one verified browser-to-browser or browser-to-VCV workflow.
- Make the quickstart reproducible on a clean environment.
- Publish accurate status and limitations.

### P1: make it hackable

- Package libraries and release artifacts where feasible.
- Consolidate browser tools around source, connection, destination and monitor.
- Publish one tested hardware recipe.
- Separate development notes from public onboarding.
- Add diagrams A–G as appropriate; prefer SVG or accessible HTML over screenshots of text.

### P2: validate and refine

- Observe an independent developer using the quickstart without assistance.
- Test mobile, keyboard navigation, disconnects and errors.
- Compare RTP only if a real architectural question remains.
- Improve protocol conformance separately; avoid speculative feature expansion.

## 14. Acceptance criteria

- A visitor can explain what Voltergeist does after reading the first screen.
- A new visitor can reach a working demo in one click and understand whether it is local or networked.
- A developer can run a verified sender/receiver example without reading the wire format.
- Every advertised installation artifact exists and matches the documented version.
- Experimental features are clearly labeled; no unverified hardware or security claims.
- Existing useful documentation remains reachable through stable links or redirects.
- Diagrams explain actual architecture, timing and connections rather than decorating pages.
- The redesign does not require replacing the protocol, changing the wire format or building a giant new application.

## 15. Instructions to the implementation agent

Inspect the current repository and website source first. Identify the actual build system, routes, APIs and deploy process. Produce a concise capability inventory and flag any stale assumptions in this brief. Reuse existing tools and components. Prefer deleting duplication and simplifying navigation to introducing abstractions. Implement in small reviewable changes. Run existing tests, build the site and manually exercise the advertised workflows where possible. Report untested hardware and unavailable dependencies explicitly. Do not invent benchmark results, releases or working integrations. Keep protocol changes in a separate reviewable workstream.

The desired outcome: visitors should feel they can build something with Voltergeist, not that they must study Voltergeist before beginning.
