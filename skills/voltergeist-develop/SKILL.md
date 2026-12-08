---
name: voltergeist-develop
description: 'Load before changing anything in the voltergeist repository (src/, tools/, web/, c/, plugins/vcv/, firmware/, the website, any README or doc), before building or testing native code, before a site build, check or deploy, and before a commit or push.'
metadata:
  internal: true
---

# Developing voltergeist

Repository `~/personal/voltergeist`, public at https://github.com/positron-studio/voltergeist, website
https://voltergeist.positron.studio/. Marked RUN: run on 2026-12-07. Everything else is read from the scripts.

## Native C compiles only in containers

The author's Mac is managed (endpoint security kills locally compiled binaries). **Never run `cc`, `make`, `clang` or
a built binary on the host.** Node, and `.wasm` under Node, are fine.

Docker is up and these images exist locally (built 2026-12-06):

- `vgr-build`: clang 19, gcc, mingw, make. No node.
- `vgr-lin`: old glibc gcc
- `vgr-rack`: VCV Rack Free 2.6.6 for Linux
- `vgr-tools`: node 24, panel tools

Mount the repository read-only and work in a copy unless the job is to write build output.

**C core** (RUN 2026-12-08: `9201 passed, 0 failed`, then `39 of 39 ... 373 steps, 0 failed`):

```sh
docker run --rm -v "$PWD":/repo:ro vgr-build sh -c 'cp -rp /repo/c /tmp/c && cp -rp /repo/vectors /tmp/vectors \
  && cd /tmp/c && touch vectors.h traces.h && make test CC=clang && make asan CC=clang && make cpp && make example CC=clang'
```

`touch` is needed because make otherwise regenerates `vectors.h` and `traces.h` with node, which `vgr-build` lacks
(`make: node: No such file or directory`). After changing `vectors/` or `PROTOCOL.md`'s traces, regenerate on the
host first: `node c/gen-vectors.mjs && node c/gen-traces.mjs` (idempotent).

Sabotage builds (RUN, both exit 1): `clang -std=c99 -O2 -DTR_SABOTAGE -o ts trace.c && ./ts`, and the same with
`-DTR_SABOTAGE_LOSS`.

Makefile targets: `test`, `example`, `trace`, `asan`, `ubsan` (where ASan cannot run, e.g. a Pi 4 kernel), `cpp`,
`wasm`, `wasm-test`, `clean`. Test matrix, trace internals and the wasm numbers: `c-tests.md` in this folder.

**WebAssembly** (experimental; not on the site): `sh c/wasm/docker.sh` builds in `alpine:3.20` and runs under host
Node. `test/wasm.test.mjs` skips when `c/wasm/out/` is not built.

**VCV Rack plugin** (RUN 2026-12-07, 2.2.0: `run.sh unit` printed `1484 checks, 0 failed` three times, plain, ASan
plus UBSan, TSan; `sabotage.sh` 21 of 21 rx and 6 of 6 tx CAUGHT; `rack-headless.sh 40` exit 0, lost 0; all three
builds below):

```sh
docker run --rm -v "$PWD":/repo:ro vgr-build sh /repo/plugins/vcv/test/run.sh unit     # or sender, stress-asan [s], stress-tsan [s], stress-tx-asan [s], stress-tx-tsan [s], e2e-send host port s
docker run --rm -v "$PWD":/repo:ro vgr-build sh /repo/plugins/vcv/test/sabotage.sh rx   # or tx; each case must print CAUGHT
docker run --rm -v "$PWD":/repo:ro vgr-rack sh /repo/plugins/vcv/test/rack-headless.sh 40  # needs dist/*-lin-x64.vcvplugin and .sdk/rack
docker run --rm -v "$PWD":/repo -v /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk:/macsdk:ro vgr-build \
  sh /repo/plugins/vcv/build.sh mac-arm64 win-x64                              # writes plugins/vcv/dist/
docker run --rm -v "$PWD":/repo vgr-lin sh /repo/plugins/vcv/build.sh lin-x64    # glibc 2.31, or Rack refuses it (vcv.md)
```

The Rack SDKs are unpacked in `plugins/vcv/.sdk/<target>/Rack-SDK` (git-ignored, present). `docker/lin.Dockerfile`
says lin-x64 should build against glibc 2.31 (`vgr-lin`) so it loads wherever Rack does. The 2.2.0
lin-x64 file was built there (GLIBC 2.14 at most).

Rebuilding an image: `docker build -t vgr-build -f plugins/vcv/docker/build.Dockerfile
plugins/vcv/docker` (inferred from the file names; not run). `node plugins/vcv/test/decode-frames.mjs` checks TX's frames
with the JS library. Panels: `tools/panel.mjs` in `vgr-tools`. Internals, the full test record and why the threading
rules exist: `vcv.md` in this folder.

**Pi receiver** (`firmware/linux/`): `vgrx.c` over `c/voltergeist.h` and `c/trace-rx.h`. Build and test in a
container; the e2e test needs node, so mount one in (RUN: all checks pass plain and under ASan plus UBSan; the
sabotage build fails the known-values check):

```sh
docker run --rm vg-e2e cat /usr/local/bin/node > /tmp/node && chmod +x /tmp/node
docker run --rm -v "$PWD":/repo:ro -v /tmp/node:/nb/node:ro vgr-build sh -c 'cp -rp /repo /tmp/r; cd /tmp/r/firmware/linux \
  && make && make asan CC=clang && make sabotage sabotage-gp sabotage-fb && /nb/node test.mjs ./vgrx && /nb/node test.mjs ./vgrx-asan; \
  for s in sabotage sabotage-shift sabotage-swap sabotage-fb-after sabotage-fb-value; do /nb/node test.mjs ./vgrx-$s; done'   # each sabotage must exit 1
```

On the Pi: `make && make ubsan` (ASan cannot run there). Detail and the Pi numbers: `hardware.md` here.

**Pico firmware** (experimental; not on the site): `sh firmware/pico/build.sh [host|sabotage|pico|all]` (a throwaway
alpine container, toolchain on a 6 GB RAM disk; not run today). `node firmware/pico/make-vector.mjs --check` (RUN:
`vector.h is current`), `node firmware/pico/check-page.mjs [--sabotage]` (headless Chrome). Everything else:
`pico.md`, `pico-recipe.md` and `hardware.md` in this folder.

## JS, pages and the site

Moved verbatim from `docs/js.md` ("Tests") on 2026-12-07:

> ```sh
> $ npm test             # the library and the tools, about 12 s, no network
> $ node web/check.mjs   # the browser pages in headless Chrome: locally, through the bridge, through the relay
> ```
>
> The C core and the VCV modules are built and tested in containers: [C](../c/README.md#build-and-test) and
> [VCV](../plugins/vcv/README.md#build). The website: `node build.mjs && node site-src/check.mjs`.

(The two links above now land on `c/README.md`'s short build section and on `vcv.md` in this folder.)

- `npm test`: **379 pass** (RUN, 12 s). Must stay green; update the count in `README.md` when it moves.
- `node web/check.mjs [--only local|bridge|relay]`: headless Chrome, muted, temp profile removed; `relay` uses the
  public relay, so prefer `--only local` and `--only bridge` while iterating.
- `node test/e2e/osc.mjs [--receiver oscdump|pd] [--sabotage all]`: `receive --osc` into liblo `oscdump` 0.31 and
  headless Pure Data 0.53.1 in the `vg-e2e` image (`docker build -t vg-e2e test/e2e`; node 24 bookworm, apt
  `liblo-tools puredata-core`). Checks addresses, type tags, ranges, the channel mapping, rate per address and gates
  (RUN 2026-12-07: 4 runs ok; 12 sabotage cases, 6 per receiver, all CAUGHT). Not part of `npm test`. Pd 0.53
  `oscparse` drops a `,d` argument, so Pd shows no type tags and a double arrives as no argument.
- `node test/e2e/midi.mjs [--dev /dev/snd/midiC0D3] [--sabotage]`: `receive --midi` into a virtual ALSA port read
  back with `aseqdump`, on a Linux box with `snd-virmidi` loaded (the Pi 4 has it). It refuses a card that is not
  VirMIDI. Checks CC pairs, values, rate and the gate notes. RUN 2026-12-07 on the Pi: 6 of 9 runs pass; 3 saw one
  ramp step back (about 500 to 1,500 of 16,383), not explained. `--sabotage` swaps two channels: CAUGHT.
- Vectors: `node vectors/make.mjs` (writes `valid.json`, `skip.json`, `reject.json`; RUN, idempotent: `39 valid, 3 skip,
  92 reject`), traces from `vectors/traces.mjs`.

**Site**: `build.mjs` renders `site-src/*.html` and the Markdown listed in its `DOCS` (`docs/cli.md`, `docs/js.md`,
`c/README.md`, `plugins/vcv/README.md`, `PROTOCOL.md`, `WHY.md`) into `site/` (git-ignored).

```sh
node build.mjs && node site-src/check.mjs; echo $?    # must print ok and 0; never pipe it, the pipe hides the exit code
```

`check.mjs` fails on any of:

- a broken internal link or anchor
- an unbalanced tag
- a page or script over 100 KB
- a missing download
- an em dash or middot in `site-src/` or `build.mjs`

Links in rendered Markdown, resolved by `resolver()` in `build.mjs`:

- A link to a repository file with no page (the notebook, plans, research, firmware, hardware, `.claude/`) is
  rewritten to its GitHub `blob` or `tree` URL.
- A path in `SITE` maps to its site page instead.
- Paths under `IGNORED` stay as written.

**Deploy** (only when the owner asks; build and check first, from the repository root, no `.env` there):

```sh
node build.mjs && node site-src/check.mjs && env -u CF_API_TOKEN -u CLOUDFLARE_API_TOKEN npx wrangler deploy --config wrangler.jsonc
```

`npx wrangler` resolves to `/opt/homebrew/bin/wrangler` 4.75.0 here (RUN `--dry-run`: `Total Upload: 0.33 KiB`, no
bindings). Assets only, custom domain `voltergeist.positron.studio`. Then open the changed page's URL and say what to
look at.

## Release

1. Bump `version` in `package.json` and add its `## <version>` section to `CHANGELOG.md` (the release notes come from it).
2. Commit, push, then `git tag v<version> && git push origin v<version>`.
3. `.github/workflows/publish.yml` runs the tests and the release check, then `npm stage publish` (the npm trusted
   publisher may only stage), then makes the GitHub release with `c/voltergeist.h` attached.
4. **The owner approves the staged version** with 2FA: npmjs.com, Settings, Staged Packages, Approve (or
   `npm stage approve <id>`, npm 11.15 or newer). Until then npm still serves the previous version.

A version already on npm is skipped, so a tag for a version published by hand only makes the GitHub release (v0.1.0).

## Git

- **Never `git add -A`** or `git add .`: other agents share this checkout. Commit path-limited:
  `git commit -F msg.txt -- path/one path/two`. Background agents do not commit; the session does.
- No Claude attribution lines in commits or PR bodies.
- On a machine with two GitHub accounts, push from the one with rights to the repo (`Repository not found` is the auth failure, not a wrong URL):

```sh
gh auth switch --user <an account with push rights> && git push origin main; gh auth switch --user <the account you started on>
```

  Always switch back.

## Writing rules (site, READMEs, skills, comments)

- No em dashes and no middots, anywhere. Use a full stop, or a colon when the second half names the first.
- **Casing:** the name is always lowercase, `voltergeist`, even at the start of a sentence. The modules are
  voltergeist RX and voltergeist TX. Capitals belong only on the Rack panels and in C identifiers
  (`VOLTERGEIST_IMPLEMENTATION`).
- **Short paragraphs** (asked 2026-12-07: *"really long paragaphs. avoid. review all text"*):
  - A paragraph is at most about 3 sentences and about 60 words. A sentence carries one fact.
  - A run of parallel facts (parameters, return values, refusal cases, flags, steps, conditions) is a bullet list or
    a small table, one item per line, under a short lead sentence. Model: the `vg_samples_in` fields and the encoder
    refusals in `c/README.md` ("Encode SAMPLES").
  - A parenthetical that holds a fact becomes its own sentence or list item.
  - No semicolon gluing two facts: split them.
  - When splitting, keep every fact, number, reference and link, add no claim and do not change the meaning.
  - `PROTOCOL.md` may be split and listed freely, but every MUST, SHOULD and MAY, every number, the section numbers
    and headings (cited elsewhere as "PROTOCOL.md 6.1") and the existing tables stay as they are.
  - Measure: split on blank lines, skip headings, tables, lists, code and HTML, count words. Nothing over 70.
- **"protocol"** is the one word for the format (not "spec", not "wire format"); the file is `PROTOCOL.md`.
- **"C"**, not "C99", in prose (the compiler flag `-std=c99` stays).
- The headline is **"Control voltage over the network."**
- Every claim of "works" carries what was run, where and when, and the untested parts are named (Live, VCV on
  Windows, MIDI out into a hardware device or a DAW, the DAC).
- Maintainer detail (test matrices, sanitizer runs, measurements of internals) goes in this folder, not in a page a
  visitor reads.

## One home per topic

| topic | the one file |
| --- | --- |
| the protocol, conformance, profiles | `PROTOCOL.md` (normative, whole; never trimmed) |
| why a new protocol, prior art comparison | `WHY.md` |
| tools, their output, Pi recipe | `docs/cli.md` (flags: each tool's `--help`) |
| JS library, browser pages, Live recipe | `docs/js.md` |
| C header API | `c/README.md`; its tests: `c-tests.md` here |
| VCV modules, install, patches | `plugins/vcv/README.md`; internals and tests: `vcv.md` here |
| Pico firmware, recipe, DAC wiring | `pico.md`, `pico-recipe.md`, `hardware.md` here (the repo files are stubs) |
| measurements, studio setup, research, decision history | `notebook/` (in the repository, not on the site) |
| plans and research | `plans/`, `research/` (not on the site) |
| outside reviews | `reviews/` |
| status of every part | `README.md` table, and each page says its own status (hardware, VCV, the home integrations table) |
| using it in a studio | `skills/voltergeist-use/SKILL.md` |
| writing an implementation | `skills/voltergeist-implement/SKILL.md` |

## Off the website on purpose

The Pico firmware, the hardware notes, the WebAssembly build, `web/serial.html` and the notebook stay in the
repository and are not rendered. They are experimental (or engineering notes); do not add them to `DOCS` or the nav
without the owner asking.

## Do not touch without being asked

`PROTOCOL.md` changes are protocol changes (section 10 says how they are classed); the vectors and traces follow from
it. The C header and `src/` must keep passing the same vectors and traces; a change to one is checked against the
other.
