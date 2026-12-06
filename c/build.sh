#!/bin/sh
# The Makefile's test and asan targets for a machine without make. sh build.sh
set -e
cd "$(dirname "$0")"
W="-std=c99 -Wall -Wextra -Wpedantic -Werror"
${CC:-cc} $W -O2 -o test-vg test.c && ./test-vg
${CC:-cc} $W -O2 -o trace-vg trace.c && ./trace-vg
${CC:-cc} $W -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -g -O1 -o test-vg-asan test.c && ./test-vg-asan
