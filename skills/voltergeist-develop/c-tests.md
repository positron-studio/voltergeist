# C core: tests, traces and WebAssembly

Moved verbatim from `c/README.md` on 2026-12-07 (sections "Build and test" and "WebAssembly"). Paths without a
directory are relative to `c/`. On this Mac, run every native build in a container: `SKILL.md`, "Native C".

## Build and test

```sh
node c/gen-vectors.mjs     # vectors/*.json and the JS clock and playout answers into c/vectors.h (idempotent)
node c/gen-traces.mjs      # vectors/traces.json into c/traces.h, with the JS output of any pending trace
cd c && make test          # -std=c99 -Wall -Wextra -Wpedantic -Werror, then run test.c and trace.c
make example               # example.c, the smallest encode and decode
make trace                 # the behavioural traces alone
make asan                  # the same under AddressSanitizer and UBSan
make ubsan                 # UBSan alone, where ASan cannot run (the Raspberry Pi 4 kernel)
make cpp                   # compile the header as C++
sh build.sh                # test and asan without make
```

The test decodes every valid vector and checks every field, encodes each from its fields and compares the bytes,
rejects every reject with the JS reader's reason, skips every skip, feeds the byte stream reader the whole vector set
split at every point, runs 500 random round trips and 40,000 mutated or cut vectors, and checks 39 MAP JSON cases, 26
UTF-8 cases, the clock estimator, both playouts, the safety limit and the COBS writer (byte for byte) against answers
computed by the JS reference. 8892 checks pass in an arm64 container and as wasm32 (2026-12-06; 8314 before the v1
freeze decisions).

`trace.c` runs the behavioural traces of PROTOCOL.md 8.1 through a small receiver (`trace-rx.h`) written from PROTOCOL.md on
top of this header (streams, held frames, seq extension, map id 0, the MAP lifecycle, offsets and their slew, the late event rule,
lost state, stale and forget timeouts, fallbacks, restart, receiver limits). That receiver is test code, not part of
the header. On 2026-12-07 all 39 traces pass (36 defined, 3 limitation, 373 steps; 28 of them are core profile
traces). Built with `-DTR_SABOTAGE` (the first seq in cycle 0) it fails `sequence-wrap-reordered-first`, and with
`-DTR_SABOTAGE_LOSS` (never close lost state) it fails `lost-note-off`, `lost-gap-next-event`,
`gate-closed-on-silence` and `lost-mark-after-clock-step`, so the run can fail. A MAP's JSON is taken from the vector's bytes, so a
`decodeOnly` vector (a key given twice) is checked as written. A MAP key given twice keeps its last value and a leading
BOM gets no special treatment (a MAP starting with one is not JSON, a HELLO name keeps it), as PROTOCOL.md 4.3 and 5.1 say.

## WebAssembly

The same C runs as WebAssembly. Its job is a third check of the C, on a 32 bit target with no libc. `src/wasm.mjs` loads it in Node or a page but is experimental: one receiver per instance, 8 channels, smaller buffers than the JS receiver, and its receiver is the trace receiver. The pages use the JS library.

```sh
sh c/wasm/docker.sh        # builds in a throwaway alpine:3.20 container (clang 17, lld, wasi-libc), then runs under Node
cd c && make wasm          # the build alone, where clang and wasi-libc are installed (CC, WASI_SYSROOT)
make wasm-test             # node wasm/run.mjs: out/test.wasm and out/trace.wasm under node:wasi
node c/wasm/run.mjs c/wasm/out/trace-sabotage.wasm   # exits 1: sequence-wrap-reordered-first fails
```

- `wasm/out/*.wasm` (not committed): `test.c` and `trace.c` as wasm32-wasi, plus the two sabotage builds. Under Node
  25 all 8892 checks and all 39 traces pass (2026-12-07); `trace-sabotage.wasm` fails `sequence-wrap-reordered-first` and
  `trace-sabotage-loss.wasm` fails the four lost state traces, as the native builds do.
- `wasm/voltergeist.wasm`: `wasm/vg-wasm.c`, freestanding wasm32 with no imports and no libc (`wasm/include/string.h`
  and seven small functions stand in). It exports decode, encode for SAMPLES and EVENTS, `to_unit` and the trace
  receiver of `trace-rx.h`. `src/wasm.mjs` loads it in Node or a browser (`await loadWasm(urlOrBytes)`) and returns
  `decode` (the shape of `src/frame.mjs`), `encodeSamples`, `encodeEvents` and `createReceiver` (the options of
  `src/receiver.mjs`). `test/wasm.test.mjs` runs the 39 traces, four sabotaged receivers and the frame vectors
  through it, and skips when the file is not built. Limits: one receiver and one decoded frame per instance, at most
  8 channels, `cap` up to 2048 and `eventCap` up to 512, held frames up to 2048 bytes; it reserves 3.9 MB of memory.

Measured 2026-12-06 on an Apple M2, Node 25.9, clang 17 `-O2`, with a scratch script that is not in the repository:

| file | raw | gzip -9 |
| --- | --- | --- |
| `voltergeist.wasm` (with `-Oz`: 23,165 and 11,052) | 33,522 B | 13,363 B |
| `out/trace.wasm` | 97,042 B | 26,633 B |
| `out/test.wasm` | 288,959 B | 66,377 B |

| mean after warm up | JS | wasm |
| --- | --- | --- |
| the 38 traces through `test/trace-run.mjs`, per run of all 38 (200 runs) | 1.21 ms | 2.20 ms |
| decode SAMPLES, 8 ch x 32 f32 (1048 B), to the JS frame shape | 436,000 frames/s | 960,000 frames/s |
| decode EVENTS, 8 events (116 B), to the JS frame shape | 5,130,000 frames/s | 3,470,000 frames/s |
| decode only (copy in and validate, no JS objects), SAMPLES and EVENTS | | 9,160,000 and 43,600,000 frames/s |

The wasm trace run is slower because every `createReceiver` clears the receiver's 3.5 MB of fixed buffers (31 us,
38 times). Decoding a large SAMPLES frame is faster in wasm; a small EVENTS frame is slower, because building the JS
objects across the boundary costs more than the decode.
