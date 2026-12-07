# make test: strict C99 build and run. make asan: the same under AddressSanitizer and UBSan, where the compiler has them.
# make ubsan: UBSan alone, for a kernel whose address space ASan cannot map (the Pi 4 kernel, 39 bit VA).
# make cpp: the header compiled as C++ too, for hosts (Rack, CLAP, JUCE) that include it from C++.
# make example: example.c, the smallest encode and decode, built and run.
# make trace: the behavioural traces (PROTOCOL.md 8.1) through trace.c; make test runs them too.
# make wasm: test.c, trace.c (and its two sabotage builds) as wasm32-wasi, plus wasm/voltergeist.wasm for src/wasm.mjs;
# needs clang, lld and wasi-libc (wasm/docker.sh runs it in a container). make wasm-test: the WASI builds under Node.
CC ?= cc
CFLAGS = -std=c99 -Wall -Wextra -Wpedantic -Werror -O2
SAN = -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -g -O1

all: test

vectors.h: gen-vectors.mjs ../vectors/valid.json ../vectors/skip.json ../vectors/reject.json
	node gen-vectors.mjs

traces.h: gen-traces.mjs ../vectors/traces.json
	node gen-traces.mjs

example-vg: example.c voltergeist.h
	$(CC) $(CFLAGS) -o $@ example.c

example: example-vg
	./example-vg

trace-vg: trace.c trace-rx.h voltergeist.h traces.h
	$(CC) $(CFLAGS) -o $@ trace.c

trace: trace-vg
	./trace-vg

test-vg: test.c voltergeist.h vectors.h
	$(CC) $(CFLAGS) -o $@ test.c

test-vg-asan: test.c voltergeist.h vectors.h
	$(CC) -std=c99 -Wall -Wextra -Wpedantic -Werror $(SAN) -o $@ test.c

test: test-vg trace-vg
	./test-vg
	./trace-vg

asan: test-vg-asan
	./test-vg-asan

test-vg-ubsan: test.c voltergeist.h vectors.h
	$(CC) -std=c99 -Wall -Wextra -Wpedantic -Werror -fsanitize=undefined -fno-sanitize-recover=all -g -O1 -o $@ test.c

ubsan: test-vg-ubsan
	./test-vg-ubsan

cpp:
	printf '#define VOLTERGEIST_IMPLEMENTATION\n#include "voltergeist.h"\nint main(void){vg_frame f; return vg_decode(0,0,&f)==VG_E_SHORT?0:1;}\n' > cpp-check.cpp
	c++ -std=c++11 -Wall -Wextra -Werror -o cpp-check cpp-check.cpp && ./cpp-check && rm -f cpp-check cpp-check.cpp

wasm:
	CLANG=$(CC) sh wasm/build.sh

wasm-test:
	node wasm/run.mjs

clean:
	rm -f example-vg test-vg test-vg-asan test-vg-ubsan trace-vg cpp-check cpp-check.cpp
	rm -rf wasm/out

.PHONY: all example test trace asan ubsan cpp wasm wasm-test clean
