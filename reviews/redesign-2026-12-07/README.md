# Voltergeist website redesign
## Implementation brief

**Decision:** remove Start as an independent onboarding page. Merge its useful entry points into the homepage. Preserve implementation references and redirect old URLs. The project is an open protocol for control voltage over digital links, not a general-purpose networking toolkit.

This brief supersedes conflicting homepage/navigation suggestions in earlier reviews. It is based on the preceding site review, not a fresh commit-pinned audit. Verify routes, APIs, hardware status and current content before editing. The images are original conceptual diagrams, not screenshots or evidence of working hardware.

## 1. Information architecture

![Proposed sitemap](sitemap.png)

Primary navigation: logo/home, C, JS, CLI, VCV, Protocol, GitHub. Keep Why, Status and Notebook discoverable via contextual links and footer. If hardware examples grow beyond the C page, add a Hardware destination only when it has distinct useful content. Do not create empty categories. Keep deep links stable and redirect `/start/` to `/#start` (verify hosting support). Preserve existing anchors where practical.

The homepage is the introduction and onboarding experience. Implementation pages are reference material. The protocol is normative; the notebook is research history. Do not mix these layers.

## 2. Homepage layout

![Annotated homepage wireframe](homepage.png)

Use a single-column editorial layout, with diagrams occupying the full content width. Avoid generic marketing cards, decorative packet animations, duplicate hero graphics and large feature grids. Keep typography compact, with clear section anchors. The wireframe is a content hierarchy, not a pixel-perfect mandate.

### Hero

Suggested copy:

> Control voltage over digital links.
>
> Voltergeist is an open protocol for transmitting sampled control signals and timed events to hardware over USB, serial or a network. Its portable C99 core is designed for embedded receivers.

Primary links: Try it, C99 / hardware. Secondary: GitHub, protocol specification. Do not imply that every transport or physical output has been validated. Verify exact transport support against the repository.

### Physical connection

![Hardware signal path](hardware.png)

Explain source, digital connection, receiver, DAC and physical CV/gate output. A DAC and appropriate output circuitry are needed for analog voltage; a microcontroller alone does not necessarily provide safe modular-level output. Show one real reference build once validated. Until then label it experimental, with a link to current validation status. Do not present an untested wiring diagram as a proven recipe.

### Try it (#start)

Put the easiest no-install experiment directly on the homepage. A user should be able to move a control and see a received signal, then open a sender or receiver independently on another device. Use the existing implementation if it supports this; verify the actual URLs and room setup. Hide relay configuration behind advanced settings. Show connection state, received samples and a clear reset/disconnect action. If the relay is unavailable, explain the failure and offer a local simulation, clearly labelled. Never silently substitute simulation for live transmission. Do not encourage connecting unauthenticated public relay traffic to physical outputs.

### How timing works

![Shared timing axis](timing.png)

Keep one interactive timing diagram as the explanation of protocol behaviour. Four aligned tracks: source waveform, transmitted packets, received packets, reconstructed output. Horizontal axis is time; vertical position only distinguishes tracks or signal amplitude. Packet IDs match across tracks. Packet width must be defined (e.g. sample coverage, not wire duration); if it is merely a glyph, say so. Jitter changes arrival x coordinates only. Playback delay moves the scheduled output relative to the source. A late packet is one that misses its applicable playback deadline, not merely one with a large delay. The static illustration shows an ideal output for comparison; actual simulated output must reflect late/missing samples according to the current specification. Avoid jumping packets and unrelated decorative animation.

Controls: waveform or manual input, jitter, playback delay, pause/reset. Optional packet loss only if the model correctly handles it. Use a deterministic seed or resettable sequence for comparisons. Show units and baseline latency. Distinguish packet arrival, sample timestamps and playback deadlines. If packets contain batches, use actual batch duration and per-sample timing rather than treating each packet as one value. Verify interpolation, stale behaviour and event recovery against current spec. Include a short explanation of the latency versus robustness tradeoff. Provide static fallback, keyboard controls, reduced motion and responsive axes. The demo must not claim to measure real network performance.

### C99 core

Place immediately after the timing explanation, with C99 also mentioned in the hero. Explain why caller-owned memory, no dynamic allocation and a single header matter for embedded targets, subject to repository verification. Show the real include name and smallest compiling sender/receiver example, not invented API calls. Link to C documentation, firmware and a tested hardware recipe when available. Clearly separate codec responsibilities from transport, clock, DAC and electrical safety responsibilities.

### Integrations and rationale

JS, CLI and VCV are entry points for building, testing or connecting systems, not competing product propositions. MIDI and OSC interoperability should be described with concrete supported mappings and limitations. Do not promise bridges that do not exist.

Homepage rationale: sampled signals and timed events on a common timeline, transport independence, portable embedded core. Link to the Why page for deeper comparison. Avoid the eleven-protocol table on the homepage.

## 3. Content migration

| Existing Start content | Destination | Treatment |
|---|---|---|
| Browser sender/receiver | Homepage #start | Direct experiment, no infrastructure preamble |
| Two-terminal smoke test | CLI | Label developer test; explain expected output |
| Raspberry Pi / Pico recipes | C or hardware examples | Requirements, wiring, validation status |
| VCV recipes | VCV | Concrete patch and steps |
| Ableton/MIDI recipe | Integration reference | Verify bridge and mappings |
| Browser URL parameters | JS/browser reference | Advanced settings |
| Diagnostics and commands | CLI | Reference and troubleshooting |
| Test counts and hardware status | Status | Dated evidence and limitations |
| Repository layout and build | GitHub README / contributor guide | Avoid duplicating |
| Relay implementation details | Transport reference / notebook | Link from advanced settings |

## 4. Protocol comparison: detailed Why page

Compare actual capabilities, not caricatures. MIDI 1/2 support expressive control; OSC supports timetags and bundles; RTP supports timestamped media and has established timing machinery; USB Audio with DC-coupled hardware can already carry CV; network audio can carry sampled signals; DMX, Art-Net and sACN address lighting/control distribution. Consider raw serial or custom UDP as the simplest baseline. For each, explain when it is sufficient, what additional conventions or hardware are needed for the intended CV workflow, and whether interoperability exists today. Do not claim Voltergeist is universally superior. RTP and DC-coupled audio are credible alternatives. Verify protocol-specific statements against primary specifications before publication.

## 5. Implementation order

1. Inventory current routes and links; pin the repository revision and identify generated pages.
2. Merge Start content and add redirects; remove duplicate introductory material.
3. Integrate the live experiment and distinguish it from the timing simulation.
4. Correct timing diagram semantics and add regression tests for controls and fallback.
5. Promote C99 and publish one reproducible hardware workflow. Measure actual voltage, timing, disconnect and stale behaviour before marking it validated.
6. Consolidate Why, Status and implementation references; verify all links and status claims.
7. Test desktop/mobile, keyboard operation, reduced motion, relay failure, JS disabled, direct URL and repeated preview initialization. Avoid global redeclaration errors; isolate initialization and clean up listeners/timers.

## 6. Acceptance criteria

- A first-time visitor can explain what Voltergeist connects, why it exists, and what is needed for physical CV output without reading the spec.
- No installation is required for the first browser experiment; it is reachable directly from the homepage.
- Real network traffic and simulated timing are unmistakably distinguished.
- Packet positions encode time, and changing delay/jitter has a coherent visible effect.
- C99 is visible above the fold in the introductory copy and has a concrete implementation path.
- Start no longer duplicates CLI/JS/VCV/C reference content; old links remain usable.
- Protocol alternatives are fairly described; supported integrations and future work are distinguished.
- Hardware claims match dated validation evidence; untested analog output is not presented as working.
- Public relay limitations are visible where relevant; hardware receivers enforce local safety policies.
- No dead links, console errors, clipping or horizontal overflow in tested viewport sizes.

## 7. Non-goals and open decisions

Do not redesign the wire protocol merely to simplify the website. Do not build new relay infrastructure just to support the homepage. Do not introduce additional frameworks or dependencies without need. Exact visual styling, live demo integration mechanism, redirect implementation and whether a dedicated Hardware page eventually becomes necessary are implementation decisions to confirm against the current site. The proposed navigation and section ordering are recommendations, not verified existing routes. No browser, firmware or hardware testing was performed for this brief.
