#!/bin/sh
# Builds the wasm targets where clang, lld and wasi-libc are installed (Alpine: apk add clang lld wasi-libc
# wasi-compiler-rt). On a machine that must not compile, run wasm/docker.sh instead, which runs this in a container.
# out/test.wasm, out/trace.wasm, out/trace-sabotage*.wasm: wasm32-wasi, run by node c/wasm/run.mjs.
# voltergeist.wasm: freestanding wasm32, no imports, loaded by src/wasm.mjs.
set -e
cd "$(dirname "$0")/.."
CLANG=${CLANG:-clang}
W="-std=c99 -Wall -Wextra -Wpedantic -Werror -O2"
WASI="--target=wasm32-wasi --sysroot=${WASI_SYSROOT:-/usr/share/wasi-sysroot}"
mkdir -p wasm/out
$CLANG $W $WASI -o wasm/out/test.wasm test.c
$CLANG $W $WASI -o wasm/out/trace.wasm trace.c
$CLANG $W $WASI -DTR_SABOTAGE -o wasm/out/trace-sabotage.wasm trace.c
$CLANG $W $WASI -DTR_SABOTAGE_LOSS -o wasm/out/trace-sabotage-loss.wasm trace.c
$CLANG $W --target=wasm32 -mbulk-memory -nostdlib -Iwasm/include -Wl,--no-entry -Wl,--strip-all \
  -o wasm/voltergeist.wasm wasm/vg-wasm.c
ls -l wasm/out/*.wasm wasm/voltergeist.wasm
