# Plan: publishing voltergeist on npm

Written 2026-12-07. Asked: *"plan npm release"*. Nothing is published yet. Every fact below was checked that day.

## What was checked

- **The name is free.** `npm view voltergeist` and `npm view @positron-studio/voltergeist` both answer 404.
- **This machine is not logged in to npm.** `npm whoami` answers E401.
- **`package.json` is close to ready:**
  - name `voltergeist`, version `0.1.0`, MIT, Node 22 or newer;
  - one export, `.` (`src/index.mjs`, the browser-safe part);
  - a `bin`, `voltergeist`, which runs the tools.
- **`npm pack --dry-run`:** 39 files, 114 KB packed, 561 KB unpacked.

## Decisions to make

| decision | recommendation | why |
| --- | --- | --- |
| name | `voltergeist`, unscoped | free, short, and `npx voltergeist` reads well; a scope needs an npm organisation |
| first version | `0.1.0` | the protocol is a draft; under 1.0 a minor version may break |
| publish from | GitHub Actions with provenance, on a `v*` tag | the package shows where it was built; no token on a laptop |
| npm account | yours, with two-factor on | the package belongs to a person, as the repository does |

## Changes before the first publish

1. **Leave `src/wasm.mjs` out of the package.** It is experimental, and its `.wasm` is already left out, so importing it from the package would fail.
2. **Add subpath exports for the Node-only modules**, so code can use them without reaching into the folder:
   - `voltergeist/midi` for `src/midi.mjs`;
   - `voltergeist/mcp4728` for `src/mcp4728.mjs`.
3. **Keep the browser pages in the package.** `voltergeist bridge` serves `web/` and `src/` at `http://127.0.0.1:8090/`, so the pages work offline from an install.
4. **Keep `c/voltergeist.h`, `vectors/*.json` and `PROTOCOL.md`**, so an implementer has the header, the test files and the protocol in one install.
5. **Change the "nothing is published on npm" lines** in README.md, the home page integrations table, docs/cli.md, docs/js.md and the skills. They become `npm install voltergeist` and `npx voltergeist <tool>`.
6. **Add a CHANGELOG.md** with 0.1.0 as its first entry.

## Done 2026-12-07

- **package.json:** description, keywords, homepage, bugs; exports `.`, `./midi`, `./mcp4728`; `src/wasm.mjs` left out of `files`; CHANGELOG.md in.
- **CHANGELOG.md** with 0.1.0.
- **`scripts/release-check.mjs`** (`npm run release-check`, and npm runs it before every publish): the check below, run on this Mac: 39 files, 109 KB; installed from the tarball; `--help` lists the tools; send into receive 5,003 received, 0 lost; 91 exports, `voltergeist/midi` and `voltergeist/mcp4728` load; 13 modules from `src/index.mjs` with no `node:` or package import. The browser check is an import walk, not a bundler (a native bundler may not run on every machine), and it is pointed once at `src/midi.mjs` to prove it can fail.
- **`.github/workflows/publish.yml`**: on a tag `v*`, the tag must match the version, then `npm test`, the pack check, `npm publish --provenance --access public`.
- **LICENSE and the site footer:** "Copyright (c) 2026 voltergeist authors".

Held until the package is on npm, because they would be false before: the "nothing on npm" lines in README.md line 17, docs/cli.md lines 3 and 6, docs/js.md lines 3 and 4, site-src/home.html (the CLI row), and `.claude/skills/voltergeist-use/SKILL.md` line 8. They become `npm install voltergeist` and `npx voltergeist <tool>`.

## The check before each publish

Automated in the workflow, and run once by hand before the first tag:

1. `npm test` passes.
2. `npm pack`, then install the tarball in an empty folder.
3. `npx voltergeist --help` lists the tools.
4. `npx voltergeist send` into `npx voltergeist receive` on 127.0.0.1 for 5 s: 0 lost.
5. `import('voltergeist')` in Node gives the exports.
6. The same import bundled for a browser (esbuild, `--platform=browser`) builds with no Node module in it.
7. The packed file list holds nothing outside the `files` list.

## The workflow

`.github/workflows/publish.yml`, on a pushed tag `v*`:

1. checkout, Node 22, `npm ci`;
2. the check above;
3. `npm publish --provenance --access public`, with npm's trusted publishing for this repository, so no token is stored.

## What you would do

1. Create or log in to your npm account, and turn on two-factor.
2. On npmjs.com, add this repository as a trusted publisher for `voltergeist`. The first publish may need to be done by hand to create the package; trusted publishing then takes over.
3. Say go for the changes above. I make them, run the check, and tag `v0.1.0`.

## Not in this plan

- **TypeScript types.** There are none, so TypeScript users get `any`. Types generated from JSDoc could come in 0.2.
- **The C header as a PlatformIO or Arduino library.**
- **The VCV plugin in the VCV Library.**
- **GitHub releases** for the plugin builds and the Pico firmware.
