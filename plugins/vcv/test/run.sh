#!/bin/sh
# Runs INSIDE the vgr-build container with the repository at /repo:  sh /repo/plugins/vcv/test/run.sh <what> [seconds]
#   unit          the unit test, plain, then under ASan+UBSan and TSan
#   stress-asan   the stress test under ASan+UBSan for <seconds>
#   stress-tsan   the stress test under TSan for <seconds>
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
  clang++ -std=c++17 -g -O1 $W $flags $INC "$@" ../src/core/core.cpp $B/vg-$name.o -o $B/$name -lpthread
}
case "$1" in
  unit)
    build unit "" test_core.cpp && $B/unit
    build unit-asan "$ASAN" test_core.cpp && $B/unit-asan
    build unit-tsan "$TSAN" test_core.cpp && $B/unit-tsan ;;
  stress-asan) build stress-asan "$ASAN" stress.cpp && $B/stress-asan "${2:-30}" 19200 ;;
  stress-tsan) build stress-tsan "$TSAN" stress.cpp && $B/stress-tsan "${2:-30}" 19300 ;;
  *) echo "unit | stress-asan [s] | stress-tsan [s]"; exit 2 ;;
esac
