#!/bin/sh
# Runs inside build.sh's container (chroot on a RAM disk), with the repository at /repo. Not for the Mac.
set -e
cd /repo/firmware/pico
W="-std=c99 -Wall -Wextra -Wpedantic -Werror -O2"

host() {
  echo "== host test: $(gcc --version | head -1), $(uname -m)"
  gcc $W -o /tmp/host-test host-test.c vgrx.c
  /tmp/host-test
}

# Each sabotage breaks one thing in a copy of vgrx.c; the host test must fail on it.
sabotage() {
  n=0
  for s in 's/0x40 | (c << 1)/0x48 | (c << 1)/' \
           's/T = now - off - r->cfg.delay_us;/T = now - off - r->cfg.delay_us \/ 2;/' \
           's/f->clock, arrival));/arrival, f->clock));/' \
           's/if (arrival - (t + off) > r->cfg.delay_us) s->stats.late++;//' \
           's/ \&\& now - (double)s->last_seen < VGRX_DAC_QUIET_US//' \
           's/ s->play.hold = s->hold;//' \
           's/if (own->on \&\& own->has_start)/if (0)/' \
           's/s->map_clamp\[c\] = ch.has_clamp;/s->map_clamp[c] = 0;/' \
           's/else if (fb->kind == VGRX_FB_VALUE) x = fb->value;//' \
           's/s->has_rest\[c\] = ch.has_rest;/s->has_rest[c] = 0;/' \
           's/{ go_stale(r, s); restart(r, s); }/{ go_stale(r, s); }/' \
           's/now - (double)s->last_seen >= r->cfg.forget_us/0/' \
           's/if (s->latest > NEG \&\& f->clock < s->latest - r->cfg.restart_back_us)/if (0)/' \
           's/else if (f->clock < s->map_clock) { r->c.maps_ignored++; return; }//' \
           's/if (!same) {/if (!same || 1) {/' \
           's/r->cfg.offset_slew <= 0 ||/1 ||/' \
           's/if (!r->cfg.close_on_loss || hi < lo) return;/if (r || hi < lo) return;/' \
           's/  mark_loss(r, s, (double)s->last_seen + r->cfg.stale_us);/  (void)r;/' \
           's/ push_mark(s, t);/ (void)0;/' \
           's/return 4294967296LL + seq;/return (int64_t)seq;/'; do
    n=$((n + 1))
    mkdir -p /tmp/sab && cp vgrx.h vector.h host-test.c /tmp/sab/ && sed "$s" vgrx.c > /tmp/sab/vgrx.c
    cmp -s vgrx.c /tmp/sab/vgrx.c && { echo "sabotage $n: the sed matched nothing, so it proves nothing"; exit 1; }
    sed -i 's#"../../c/voltergeist.h"#"/repo/c/voltergeist.h"#' /tmp/sab/vgrx.h
    gcc $W -o /tmp/sab/t /tmp/sab/host-test.c /tmp/sab/vgrx.c
    echo "== sabotage $n: $s"
    if /tmp/sab/t > /tmp/sab/out; then echo "sabotage $n: the host test still PASSED"; exit 1; fi
    grep FAIL /tmp/sab/out | sed 's/^/   /'
    tail -1 /tmp/sab/out | sed 's/^/   /'
  done
  echo "== every sabotage was caught"
}

pico() {
  export PICO_SDK_PATH=/repo/firmware/.cache/pico-sdk
  export CMAKE_POLICY_VERSION_MINIMUM=3.5 # cmake 4 refuses projects that ask for a minimum under 3.5
  echo "== pico build: $(arm-none-eabi-gcc --version | head -1), $(cmake --version | head -1), sdk $(cat $PICO_SDK_PATH/pico_sdk_version.cmake | sed -n 's/.*PICO_SDK_VERSION_\(MAJOR\|MINOR\|REVISION\) \([0-9]*\).*/\2/p' | tr '\n' . )"
  rm -rf /tmp/build && mkdir -p /tmp/build && cd /tmp/build
  cmake -DPICO_BOARD=pico2_w -DPICOTOOL_FETCH_FROM_GIT_PATH=/repo/firmware/.cache/picotool /repo/firmware/pico > cmake.log 2>&1 || { tail -40 cmake.log; exit 1; }
  grep -iE -A2 "warning" cmake.log | head -30 || true
  make -j"$(nproc)" > make.log 2>&1 || { grep -iE "error|warning" make.log | head -40; tail -20 make.log; exit 1; }
  echo "compiler warnings: $(grep -c 'warning:' make.log) in all, $(grep 'warning:' make.log | grep -cE '/firmware/pico/|voltergeist\.h') in firmware/pico and voltergeist.h"
  grep 'warning:' make.log | grep -E '/firmware/pico/|voltergeist\.h' || true
  arm-none-eabi-size voltergeist-rx.elf
  cp voltergeist-rx.uf2 voltergeist-rx.elf /repo/firmware/pico/build/
  ls -l /repo/firmware/pico/build/voltergeist-rx.uf2
}

case $WHAT in
  host) host ;;
  sabotage) sabotage ;;
  pico) pico ;;
  all) host && sabotage && pico ;;
esac
