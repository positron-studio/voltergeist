#!/bin/sh
# Proves the tests can fail: each case breaks one thing in a COPY of src/ under /tmp, runs the test that should catch
# it, and reports whether it failed. The repository is never touched. Runs INSIDE vgr-build.
set -u
case_() {  # name, file under src/core, from, to, sanitizer flags
  rm -rf /tmp/sab && mkdir -p /tmp/sab && cp -r /repo/plugins/vcv/src /repo/plugins/vcv/test /tmp/sab/
  F=/tmp/sab/src/core/$2
  FROM="$3" TO="$4" perl -0777 -pi -e '$n += s/\Q$ENV{FROM}\E/$ENV{TO}/; END { exit($n ? 0 : 3) }' $F || { echo "$1: PATTERN NOT FOUND"; return; }
  cd /tmp/sab/test
  clang -std=c99 -g -O1 $5 -I/repo/c -c ../src/core/vg.c -o /tmp/sab/vg.o
  clang++ -std=c++17 -g -O1 $5 -I../src/core -I/repo/c test_core.cpp ../src/core/core.cpp /tmp/sab/vg.o -o /tmp/sab/u -lpthread 2>/dev/null
  timeout 300 /tmp/sab/u > /tmp/sab/out.txt 2>&1
  code=$?
  echo "== $1: exit $code ($( [ $code -ne 0 ] && echo CAUGHT || echo NOT CAUGHT ))"
  grep -E "^FAIL|checks,|WARNING: ThreadSanitizer: data race|SUMMARY" /tmp/sab/out.txt | head -4
}
export TSAN_OPTIONS=halt_on_error=1
if [ "${1:-}" != tx ]; then  # sabotage.sh [rx|tx]: only the receiver or only the sender
case_ "ring never full (overwrites unread slots)" ring.hpp "if (h - tail_.load(std::memory_order_acquire) >= N) return nullptr;" "(void)tail_.load(std::memory_order_acquire);" ""
case_ "playout ignores the delay knob" core.cpp "vg_playout_read(&s->play, now - off - delay_, tmp)" "vg_playout_read(&s->play, now - off, tmp)" ""
case_ "PONG answers with the wrong seq" core.cpp "h.stream = f.stream; h.seq = f.seq; h.clock = nowUs();" "h.stream = f.stream; h.seq = f.seq + 1; h.clock = nowUs();" ""
case_ "receiver limits lose to the map" core.cpp "if (u.on.load(std::memory_order_relaxed)) {" "if (false) {" ""
case_ "ring publishes without release (TSan)" ring.hpp "void commit() { head_.store(head_.load(std::memory_order_relaxed) + 1, std::memory_order_release); }" "void commit() { head_.store(head_.load(std::memory_order_relaxed) + 1, std::memory_order_relaxed); }" "-fsanitize=thread"
case_ "fallback never applies" core.cpp "if (silent > 0 && silent >= (after > 0 ? after : stale_)) {" "if (false) {" ""
case_ "rest ignored, the fallback holds" core.cpp "if (kind == FALLBACK_REST && s->ch[c].hasRest) v = s->ch[c].rest;" "if (false) v = 0;" ""
case_ "stale does not start the stream afresh" core.cpp "else if (p.arrival - st->last >= stale_) restart(*st);" "else if (false) restart(*st);" ""
case_ "stale closes nothing" core.cpp "if (now - st.last >= stale_ && !st.wentStale) {" "if (false) {" ""
case_ "a stream is never forgotten" core.cpp "if (now - st.last >= forget_) {" "if (false) {" ""
case_ "start value ignored" core.cpp "if (u.hasStart.load(std::memory_order_relaxed) && !hadValue_[c]) {" "if (false) {" ""
case_ "interp hold ignored" core.cpp "st.hold[c] = (unsigned char)(mc.interp_hold ? 1 : 0);" "st.hold[c] = 0;" ""
case_ "an older MAP is taken" core.cpp "} else if (f.clock < st.mapClock) {" "} else if (false) {" ""
case_ "a new map id drops the buffer" core.cpp "bool reshape = st.mapId < 0 || st.kind" "bool reshape = true || st.kind" ""
case_ "a much older MAP is no restart" core.cpp "if (st.latest > kNever && f.clock < st.latest - restartBack_) {" "if (false) {" ""
case_ "CLOCK corrections apply at once" core.cpp "offsetSlew_ <= 0 ||" "true ||" ""
case_ "a large CLOCK correction slews" core.cpp "std::fabs(d) > offsetStep_" "std::fabs(d) > 1e12" ""
case_ "a seq gap closes nothing" core.cpp "if (had && e > before + 1) gap(st, before + 1, e - 1, t);" "if (false) gap(st, before + 1, e - 1, t);" ""
case_ "a repaired gap still closes" core.cpp "else if (had && e < before) filled(st, e);" "else if (false) filled(st, e);" ""
case_ "a gate dropped late closes nothing" core.cpp "if (closeOnLoss_ && (x.kind == VG_GATE || x.kind == VG_NOTE_ON || x.kind == VG_NOTE_OFF)) pushMark(st, t);" "(void)0;" ""
case_ "the first seq in cycle 0" core.cpp "if (!any) return 4294967296LL + seq;" "if (!any) return seq;" ""
fi

# The sender: the same, with test_sender.cpp, core.cpp and sender.cpp.
case_tx() {  # name, file under src/core, from, to, sanitizer flags
  rm -rf /tmp/sab && mkdir -p /tmp/sab && cp -r /repo/plugins/vcv/src /repo/plugins/vcv/test /tmp/sab/
  F=/tmp/sab/src/core/$2
  FROM="$3" TO="$4" perl -0777 -pi -e '$n += s/\Q$ENV{FROM}\E/$ENV{TO}/; END { exit($n ? 0 : 3) }' $F || { echo "$1: PATTERN NOT FOUND"; return; }
  cd /tmp/sab/test
  clang -std=c99 -g -O1 $5 -I/repo/c -c ../src/core/vg.c -o /tmp/sab/vg.o
  clang++ -std=c++17 -g -O1 $5 -I../src/core -I/repo/c test_sender.cpp ../src/core/core.cpp ../src/core/sender.cpp /tmp/sab/vg.o -o /tmp/sab/u -lpthread 2>/dev/null
  timeout 300 /tmp/sab/u > /tmp/sab/out.txt 2>&1
  code=$?
  echo "== tx $1: exit $code ($( [ $code -ne 0 ] && echo CAUGHT || echo NOT CAUGHT ))"
  grep -E "^FAIL|checks,|WARNING: ThreadSanitizer: data race|SUMMARY" /tmp/sab/out.txt | head -4
}
[ "${1:-}" = rx ] && exit 0
case_tx "MAP seq counts held samples as sent" sender.cpp "h.seq = heldN_ ? heldSeq_ : seq_;" "h.seq = seq_;" ""
case_tx "EVENTS sent once, the copy never leaves" sender.cpp "if (copies_[i].due <= now) out(copies_[i].data, copies_[i].len, now);" "if (copies_[i].due <= now) {}" ""
case_tx "a PONG that answers no ping is believed" sender.cpp "if (pg.seq != f.seq || !(pg.t0 == f.u.pong.t0)) continue;" "if (false) continue;" ""
case_tx "redundant frame keeps the new samples' seq" sender.cpp "h.seq = heldSeq_ - r;" "h.seq = heldSeq_;" ""
case_tx "gate on above 1 V instead of at 1 V" sender.cpp "bool hi = c < ng && g[c] >= 1.f;" "bool hi = c < ng && g[c] > 1.f;" ""
case_tx "settings handed over without the lock (TSan)" sender.cpp "  std::lock_guard<std::mutex> g(cfgMu_);
  cfg_ = c;" "  cfg_ = c;" "-fsanitize=thread"
