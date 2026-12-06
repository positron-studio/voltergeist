#!/bin/sh
# wasm/build.sh in a throwaway Alpine container (--rm), for a host that must not compile, then the WASI runs on the
# host's Node, which runs .wasm and no native binary. sh c/wasm/docker.sh
set -e
c="$(cd "$(dirname "$0")/.." && pwd)"
docker run --rm -v "$c":/c -w /c alpine:3.20 sh -c 'apk add --no-cache -q clang lld wasi-libc wasi-compiler-rt && sh wasm/build.sh'
node "$c/wasm/run.mjs"
