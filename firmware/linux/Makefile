# vgrx: the Linux receiver for an MCP4728, or GP8413 boards, on /dev/i2c-N. make: the strict build. make asan: ASan and UBSan (not on a
# Pi 4 kernel, whose 39 bit address space ASan cannot map: use make ubsan there). make sabotage: dac_code truncates; make sabotage-gp:
# a GP8413 build with the code not shifted, and one with the two channels swapped. make sabotage-fb: a fallback-ch @<ms>
# ignored, and a fallback value off by 0.1. test.mjs must catch all five. make test: build, then node test.mjs (needs node; run in a container, never on the Mac).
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

vgrx-sabotage-shift: $(SRC)
	$(CC) $(CFLAGS) -DVGRX_SABOTAGE_GP_SHIFT -o $@ vgrx.c

vgrx-sabotage-swap: $(SRC)
	$(CC) $(CFLAGS) -DVGRX_SABOTAGE_GP_SWAP -o $@ vgrx.c

vgrx-sabotage-fb-after: $(SRC)
	$(CC) $(CFLAGS) -DVGRX_SABOTAGE_FB_AFTER -o $@ vgrx.c

vgrx-sabotage-fb-value: $(SRC)
	$(CC) $(CFLAGS) -DVGRX_SABOTAGE_FB_VALUE -o $@ vgrx.c

asan: vgrx-asan
ubsan: vgrx-ubsan
sabotage: vgrx-sabotage
sabotage-gp: vgrx-sabotage-shift vgrx-sabotage-swap
sabotage-fb: vgrx-sabotage-fb-after vgrx-sabotage-fb-value

test: vgrx
	node test.mjs ./vgrx

clean:
	rm -f vgrx vgrx-asan vgrx-ubsan vgrx-sabotage vgrx-sabotage-shift vgrx-sabotage-swap vgrx-sabotage-fb-after vgrx-sabotage-fb-value

.PHONY: asan ubsan sabotage sabotage-gp sabotage-fb test clean
