# plan-homepage: voltergeist.positron.studio

Status (2026-12-06): plan, nothing built. Asked: *"Plan for the Voltergeist homepage. It should be subdomain under
Positron Studio."* Written from reading eccm's setup (`~/personal/eccm/wrangler.jsonc`, its `plans/plan-eccm-setup.md`
section 2) and positron's `/eccm/` redirect (`workers/view/src/index.js:166-169`), the precedent for a project that
lives in its own repository and is served under positron.studio.

## 0. The verdict

**A static site in this repository, deployed as its own Cloudflare Worker with static assets on the custom domain
`voltergeist.positron.studio`, built by one dependency-free script from the files that already exist (PROTOCOL.md, WHY.md,
README.md, hardware/README.md, firmware and plugin READMEs, web/ pages).** positron keeps only a front page card that links to the subdomain. **No redirects** (the owner, 2026-12-06: *"There is
no redirects. It will likely move to somewhere else"*): the site will probably move again, and positron's own copy goes
away. Nothing on the site needs a server:
the live demo runs in the visitor's browser and meets the relay positron already runs.

## 1. Hostname and deploy (copied from eccm, READ)

- `wrangler.jsonc` at the repository root: `"name": "voltergeist"`, positron's Cloudflare account, `workers_dev: false`,
  `assets.directory: "./site"` (the build output, git-ignored), `html_handling: "auto-trailing-slash"`,
  `routes: [{ "pattern": "voltergeist.positron.studio", "custom_domain": true }]`. With `custom_domain` Cloudflare writes
  the DNS record and issues the certificate (eccm's plan section 2). No Worker script at first: assets only, as eccm's
  session 0 was.
- Deploy: `node build.mjs && npx wrangler deploy`, wrangler 4.107.0, the version the build machine allows (eccm's
  config says so), with the `.env` caution from positron (`env -u CF_API_TOKEN -u CLOUDFLARE_API_TOKEN`).
- positron: **no redirect.** The `proto/voltergeist/` snapshot, `voltergeistFiles()` in `workers/view/build.mjs` and the
  landing page `demo/voltergeist/` are removed, so `/voltergeist/` on positron.studio is a 404 after that. The front page
  card stays and links straight to `https://voltergeist.positron.studio/`: a manifest row may carry an `href` (two lines:
  `targetOf()` in `demo/manifest.mjs` returns it, and the front page keeps a row with an `href` although nothing of it is
  deployed in positron, `built: false`).
- The pages' relay default stays `wss://ws.positron.studio` (a parameter, so another studio points them elsewhere).

## 2. What the site holds

| page | from | what a visitor gets |
| --- | --- | --- |
| `/` home | new, short | what it is in two sentences; **a live demo in the page** (a test signal sent and received in the visitor's own browser through the relay, bars moving, loss and delay shown, nothing to install); the three ways to use it (browser, a Pi, a Pico); links below |
| `/spec/` | PROTOCOL.md | the specification, rendered, with its byte tables and a table of contents |
| `/why/` | WHY.md | why not RTP, OSC or MIDI, and the prior art |
| `/start/` | README.md | the three stages (one machine, a Pi on the network, across the internet), the tools and their flags |
| `/hardware/` | hardware/README.md | the reference boards, the MCP4728 board, the wiring, the Polivoks note |
| `/pico/` | firmware/pico/README.md | the cable receiver: what it does, flashing, wiring, the measured numbers; **the .uf2 to download** |
| `/vcv/` | plugins/vcv/README.md | the Rack module: panel picture, install steps; **the .vcvplugin to download** (once built) |
| `/c/` | c/README.md | the C99 core: how to include it, the example; **voltergeist.h to download** |
| `/tools/serial`, `/tools/send`, `/tools/receive` | web/ | the browser pages as they are now |
| `/vectors/` | vectors/*.json | the golden vectors as files, for anybody writing an implementation |

Downloads are files in the build output, copied from the repository at build time, so a page and its file never drift.

## 3. The build

- `build.mjs`, no dependencies, Node 22: reads the Markdown files, converts them with a small converter written for what
  these files use (headings, paragraphs, lists, tables, code blocks, inline code, links, emphasis, images), wraps each in
  one HTML template (header with the name and the six sections, footer with the licence and the source link), copies
  web/, src/ (the browser-safe modules), vectors/, c/voltergeist.h, the .uf2 and .vcvplugin when present, and the panel
  and hardware pictures. Relative links between the Markdown files are rewritten to the site's paths.
- A check after the build: every internal link resolves, every page parses, no page is over 100 KB, the downloads exist.
- The converter is about 150 lines; a dependency (`marked`) would be 40 KB and one more thing to trust. Written once,
  tested on these files.

## 4. Look

voltergeist is meant to be taken by other studios, so the site stands on its own: one small stylesheet in the build, no
positron shell, no web fonts fetched from elsewhere. It borrows positron's plainness (dark ground, one accent, monospace
for code and numbers) without its kit, so it reads as a sibling, not a section. The VCV panel picture and the live demo
carry the identity. Light and dark follow the visitor's system.

## 5. Order

1. `build.mjs`, the template and the converter; the site built locally and checked (links, parse, sizes). No deploy.
2. `wrangler.jsonc` and the first deploy to `voltergeist.positron.studio`; check the certificate and every page answers.
3. positron, only after the subdomain answers: the card's `href`, the snapshot and the landing page removed; build and
   deploy positron; check the card opens the subdomain and `/voltergeist/` on positron.studio is gone.
4. The live demo on `/`, then the downloads as the .vcvplugin lands.

Steps 1 and 2 are about two hours; step 3 under one; step 4 another hour or two. The serial page keeps working at
its positron address until step 3, so the M1 testing is not interrupted.

## 6. Open for the owner

- **The source link.** The repository is local only. The site can say "source on request" until a public repository
  exists (for example `github.com/positron-studio/voltergeist`), or the site waits for it. Recommended: launch without
  the link, add it when the repository is public.
- **A domain of its own later** (voltergeist.org or similar): the custom domain line changes; no redirect from the old address, as decided above.
  Not needed now.
- **Analytics:** none by default, as positron; eccm uses Analytics Engine if counts are wanted.
- **Who it speaks to first:** studios like ECCM and makers like Asep, so the home page leads with the cable
  receiver and the hardware, not the protocol.
