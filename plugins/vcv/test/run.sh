#!/bin/sh
# Runs INSIDE the vgr-build container with the repository at /repo:  sh /repo/plugins/vcv/test/run.sh <what> [seconds]
#   unit             the receiver's unit test, plain, then under ASan+UBSan and TSan
#   sender           the sender's unit test, the same three ways; frames for the JS check go to /out if mounted
#   stress-asan      the receiver stress test under ASan+UBSan for <seconds>
#   stress-tsan      the receiver stress test under TSan for <seconds>
#   stress-tx-asan   the sender stress test under ASan+UBSan for <seconds>
#   stress-tx-tsan   the sender stress test under TSan for <seconds>
#   e2e-send         builds e2e_send; the rest of the arguments go to it (host port seconds ...)
set -eu
cd /repo/plugins/vcv/test
B=/tmp/vgr-test; mkdir -p $B
INC="-I../src/core -I/repo/c"
W="-Wall -Wextra -Wno-unused-parameter"
ASAN="-fsanitize=address,undefined,float-cast-overflow -fno-sanitize-recover=all -fno-omit-frame-pointer"
TSAN="-fsanitize=thread -fno-omit-frame-pointer"
export ASAN_OPTIONS=detect_leaks=1:abort_on_error=1 UBSAN_OPTIONS=print_stacktrace=1:halt_on_error=1
export TSAN_OPTIONS=halt_on_error=1:second_deadlock_stack=1
build() {  # name flags sources
  name=$1; flags=$2; shift 2
  clang -std=c99 -g -O1 $flags -I/repo/c -c ../src/core/vg.c -o $B/vg-$name.o
  clang++ -std=c++17 -g -O1 $W $flags $INC "$@" ../src/core/core.cpp ../src/core/sender.cpp $B/vg-$name.o -o $B/$name -lpthread
}
case "$1" in
  unit)
    build unit "" test_core.cpp && $B/unit
    build unit-asan "$ASAN" test_core.cpp && $B/unit-asan
    build unit-tsan "$TSAN" test_core.cpp && $B/unit-tsan ;;
  sender)
    O=/tmp/vgr-test; [ -d /out ] && O=/out
    build sender "" test_sender.cpp && $B/sender $O/frames.bin $O/pongs.json
    build sender-asan "$ASAN" test_sender.cpp && $B/sender-asan
    build sender-tsan "$TSAN" test_sender.cpp && $B/sender-tsan ;;
  stress-asan) build stress-asan "$ASAN" stress.cpp && $B/stress-asan "${2:-30}" 19200 ;;
  stress-tsan) build stress-tsan "$TSAN" stress.cpp && $B/stress-tsan "${2:-30}" 19300 ;;
  stress-tx-asan) build stress-tx-asan "$ASAN" stress_tx.cpp && $B/stress-tx-asan "${2:-30}" 19600 ;;
  stress-tx-tsan) build stress-tx-tsan "$TSAN" stress_tx.cpp && $B/stress-tx-tsan "${2:-30}" 19700 ;;
  e2e-send) shift; build e2e-send "-O2" e2e_send.cpp && $B/e2e-send "$@" ;;
  *) echo "unit | sender | stress-asan [s] | stress-tsan [s] | stress-tx-asan [s] | stress-tx-tsan [s] | e2e-send host port s ..."; exit 2 ;;
esac
