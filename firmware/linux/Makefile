# vgrx: the Linux receiver for an MCP4728 on /dev/i2c-N. make: the strict build. make asan: ASan and UBSan (not on a
# Pi 4 kernel, whose 39 bit address space ASan cannot map: use make ubsan there). make sabotage: dac_code truncates,
# which test.mjs must catch. make test: build, then node test.mjs (needs node; run in a container, never on the Mac).
CC ?= cc
CFLAGS = -std=c99 -Wall -Wextra -Wpedantic -Werror -O2
SAN = -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer -g -O1
SRC = vgrx.c ../../c/voltergeist.h ../../c/trace-rx.h

vgrx: $(SRC)
	$(CC) $(CFLAGS) -o $@ vgrx.c

vgrx-asan: $(SRC)
	$(CC) -std=c99 -Wall -Wextra -Wpedantic -Werror $(SAN) -o $@ vgrx.c

vgrx-ubsan: $(SRC)
	$(CC) -std=c99 -Wall -Wextra -Wpedantic -Werror -fsanitize=undefined -fno-sanitize-recover=all -g -O1 -o $@ vgrx.c

vgrx-sabotage: $(SRC)
	$(CC) $(CFLAGS) -DVGRX_SABOTAGE_ROUND -o $@ vgrx.c

asan: vgrx-asan
ubsan: vgrx-ubsan
sabotage: vgrx-sabotage

test: vgrx
	node test.mjs ./vgrx

clean:
	rm -f vgrx vgrx-asan vgrx-ubsan vgrx-sabotage

.PHONY: asan ubsan sabotage test clean
