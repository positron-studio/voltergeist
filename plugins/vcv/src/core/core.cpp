#include "core.hpp"

#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
typedef SOCKET vg_sock;
#define VG_BADSOCK INVALID_SOCKET
#define vg_close closesocket
#else
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <unistd.h>
typedef int vg_sock;
#define VG_BADSOCK (-1)
#define vg_close ::close
#endif

namespace vgr {

double nowUs() {
  using namespace std::chrono;
  return (double)duration_cast<nanoseconds>(steady_clock::now().time_since_epoch()).count() / 1000.0;
}

double SampleClock::tick(double dtUs) {
  if (!init || (n++ & 63) == 0) {
    double w = nowUs();
    if (!init || std::fabs(w - t) > 20000) {
      t = w;
      init = true;
    } else {
      t += (w - t) * 0.02;
    }
  }
  t += dtUs;
  return t;
}

// ---------------------------------------------------------------- limits text

bool parseLimit(const char* s, int* hasClamp, float* lo, float* hi, float* slew) {
  int hs;
  float st;
  return parseLimit(s, hasClamp, lo, hi, slew, &hs, &st);
}

bool parseLimit(const char* s, int* hasClamp, float* lo, float* hi, float* slew, int* hasStart, float* start) {
  *hasClamp = 0;
  *lo = *hi = *slew = 0;
  *hasStart = 0;
  *start = 0;
  while (*s == ' ') s++;
  if (!*s || *s == '=') return false;
  char* e;
  if (*s != '@') {
    // strtod reads the "0." of "0..1" as a number, so the left side is cut at ".." first.
    const char* dots = std::strstr(s, "..");
    if (!dots || dots == s || dots - s > 31) return false;
    char left[32];
    std::memcpy(left, s, (size_t)(dots - s));
    left[dots - s] = 0;
    double a = std::strtod(left, &e);
    if (e == left || *e) return false;
    s = dots + 2;
    double b = std::strtod(s, &e);
    if (e == s || !std::isfinite(a) || !std::isfinite(b) || a > b) return false;
    *hasClamp = 1;
    *lo = (float)a;
    *hi = (float)b;
    s = e;
  }
  if (*s == '@') {
    double v = std::strtod(s + 1, &e);
    if (e == s + 1 || !std::isfinite(v) || v <= 0) return false;
    *slew = (float)v;
    s = e;
  }
  if (*s == '=') {
    double v = std::strtod(s + 1, &e);
    if (e == s + 1 || !std::isfinite(v)) return false;
    *hasStart = 1;
    *start = (float)v;
    s = e;
  }
  while (*s == ' ') s++;
  return *s == 0;
}

bool parseFallback(const char* s, int* kind, float* value, float* afterMs) {
  *kind = FALLBACK_HOLD;
  *value = 0;
  *afterMs = 0;
  while (*s == ' ') s++;
  if (!*s) return true;
  char* e;
  if (std::strncmp(s, "hold", 4) == 0) s += 4;
  else if (std::strncmp(s, "rest", 4) == 0) { *kind = FALLBACK_REST; s += 4; }
  else {
    double v = std::strtod(s, &e);
    if (e == s || !std::isfinite(v)) return false;
    *kind = FALLBACK_VALUE;
    *value = (float)v;
    s = e;
  }
  if (*s == '@') {
    double v = std::strtod(s + 1, &e);
    if (e == s + 1 || !std::isfinite(v) || v <= 0 || v > 3600) return false;
    *afterMs = (float)(v * 1000);
    s = e;
  }
  while (*s == ' ') s++;
  return *s == 0;
}

// ---------------------------------------------------------------- JSON lookups on a MAP that vg_map_info already checked

namespace json {
static const uint8_t* ws(const uint8_t* p, const uint8_t* e) {
  while (p < e && (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r')) p++;
  return p;
}
static const uint8_t* skipStr(const uint8_t* p, const uint8_t* e) {
  for (p++; p < e; p++) {
    if (*p == '\\') p++;
    else if (*p == '"') return p + 1;
  }
  return e;
}
static const uint8_t* skipVal(const uint8_t* p, const uint8_t* e) {
  if (p >= e) return e;
  if (*p == '"') return skipStr(p, e);
  if (*p == '{' || *p == '[') {
    int depth = 0;
    while (p < e) {
      if (*p == '"') { p = skipStr(p, e); continue; }
      if (*p == '{' || *p == '[') depth++;
      else if (*p == '}' || *p == ']') { if (--depth == 0) return p + 1; }
      p++;
    }
    return e;
  }
  while (p < e && *p != ',' && *p != '}' && *p != ']' && *p != ' ' && *p != '\n' && *p != '\r' && *p != '\t') p++;
  return p;
}
// The value of the LAST occurrence of key in the object at p (PROTOCOL 4.3), or null.
static const uint8_t* key(const uint8_t* p, const uint8_t* e, const char* k) {
  const uint8_t* found = nullptr;
  size_t kl = std::strlen(k);
  p = ws(p, e);
  if (p >= e || *p != '{') return nullptr;
  p = ws(p + 1, e);
  while (p < e && *p == '"') {
    const uint8_t* ks = p + 1;
    const uint8_t* ke = skipStr(p, e) - 1;
    p = ws(ke + 1, e);
    if (p >= e || *p != ':') return found;
    p = ws(p + 1, e);
    if ((size_t)(ke - ks) == kl && std::memcmp(ks, k, kl) == 0) found = p;
    p = ws(skipVal(p, e), e);
    if (p < e && *p == ',') p = ws(p + 1, e);
  }
  return found;
}
static const uint8_t* nth(const uint8_t* p, const uint8_t* e, unsigned n) {
  if (!p || p >= e || *p != '[') return nullptr;
  p = ws(p + 1, e);
  for (unsigned i = 0; p < e && *p != ']'; i++) {
    if (i == n) return p;
    p = ws(skipVal(p, e), e);
    if (p < e && *p == ',') p = ws(p + 1, e);
  }
  return nullptr;
}
// Copies a JSON string's characters (escapes reduced to the escaped byte) into out.
static void copyStr(const uint8_t* p, const uint8_t* e, char* out, size_t cap) {
  size_t n = 0;
  if (!p || p >= e || *p != '"') { out[0] = 0; return; }
  for (p++; p < e && *p != '"' && n + 1 < cap; p++) {
    if (*p == '\\' && p + 1 < e) p++;
    out[n++] = (char)*p;
  }
  out[n] = 0;
}
}  // namespace json

// ---------------------------------------------------------------- per stream counts, as src/stats.mjs

struct Stats {
  enum { WIN = 4096 };
  bool any = false;
  int64_t base = 0, highest = 0, expectedPrior = 0;
  uint64_t received = 0, receivedPrior = 0;
  uint32_t late = 0, lateFired = 0, recovered = 0;
  double jitter = 0, lastTransit = 0;
  bool haveTransit = false;
  uint64_t bits[WIN / 64] = {};

  void reset() { *this = Stats(); }
  bool has(int64_t e) const { return (bits[(e & (WIN - 1)) >> 6] >> (e & 63)) & 1; }
  void set(int64_t e) { bits[(e & (WIN - 1)) >> 6] |= (uint64_t)1 << (e & 63); }
  void clr(int64_t e) { bits[(e & (WIN - 1)) >> 6] &= ~((uint64_t)1 << (e & 63)); }
  void moveTo(int64_t e) {  // e > highest: forget the slots it reuses
    if (e - highest >= WIN) std::memset(bits, 0, sizeof bits);
    else for (int64_t s = highest + 1; s <= e; s++) clr(s);
    highest = e;
  }
  int64_t extend(uint32_t seq) const {  // the first seq goes in cycle 1, so one from before a wrap sorts below it (PROTOCOL 6.2)
    if (!any) return 4294967296LL + seq;
    int64_t cyc = highest >> 32, best = -1;
    for (int64_t c = cyc - 1; c <= cyc + 1; c++) {
      int64_t e = c * 4294967296LL + seq;
      if (e >= 0 && (best < 0 || std::llabs(e - highest) < std::llabs(best - highest))) best = e;
    }
    return best;
  }
  // The extended seq when new, -1 for a repeat or anything older than the window.
  int64_t add(uint32_t seq) {
    int64_t e = extend(seq);
    if (!any) {
      any = true;
      base = highest = e;
      std::memset(bits, 0, sizeof bits);
      set(e);
      received++;
      return e;
    }
    if (e <= highest - WIN) return -1;
    if (e <= highest && has(e)) return -1;
    if (e > highest) moveTo(e);
    set(e);
    received++;
    if (e < base) base = e;
    return e;
  }
  void advance(uint32_t nextSeq) {  // a MAP carries the next seq, so trailing loss counts
    if (!any) return;
    int64_t e = extend(nextSeq - 1u);
    if (e > highest && e - highest < WIN) moveTo(e);
  }
  void transit(double arrival, double clock) {
    double t = arrival - clock;
    if (haveTransit) jitter += (std::fabs(t - lastTransit) - jitter) / 16;
    lastTransit = t;
    haveTransit = true;
  }
  int64_t expected() const { return any ? highest - base + 1 : 0; }
  int64_t lost() const { return any ? expected() - (int64_t)received : 0; }
  vg_report report() {
    vg_report r;
    std::memset(&r, 0, sizeof r);
    int64_t ex = expected(), ei = ex - expectedPrior, ri = (int64_t)(received - receivedPrior), li = ei - ri;
    expectedPrior = ex;
    receivedPrior = received;
    r.fraction = (uint8_t)(ei == 0 || li <= 0 ? 0 : (li * 256 / ei > 255 ? 255 : li * 256 / ei));
    int64_t l = lost();
    r.lost = (int32_t)(l > 2147483647LL ? 2147483647LL : l < -2147483647LL - 1 ? -2147483647LL - 1 : l);
    r.highest = any ? (uint32_t)(highest & 0xffffffffLL) : 0;
    r.jitter = !(jitter >= 0) ? 0 : jitter > 4294967295.0 ? 0xffffffffu : (uint32_t)(jitter + 0.5);
    r.late = late;
    r.late_fired = (uint16_t)(lateFired & 0xffff);
    r.recovered = recovered;
    return r;
  }
};

// ---------------------------------------------------------------- the audio side

struct ChanInfo {
  char name[kNameLen];
  bool hasRange, unitV, hasClamp, hasRest;
  double min, max, lo, hi, slew, rest;
};

struct Gap { int64_t lo, hi; double at; };  // event seqs missing, shown by what has clock at (PROTOCOL 6.4)
struct Open { int channel, kind, note; };    // a gate or note fired on and not yet off
enum { kGaps = 64, kMarks = 64, kOpen = 64 };
enum { OFF_CLOCK = 1, OFF_TRANSIT = 2 };
static const double kNever = -1e300;

struct Held {
  double arrival;
  uint16_t len;
  uint8_t data[kPacketMax];
};

struct Source {
  bool used;
  uint32_t ip;
  uint16_t port;
  double lastHeard;
  bool hasOffset, hasFirst, hasLastTransit;
  double offset, first, lastTransit;
};

struct Stream {
  bool used;
  uint32_t ip;
  uint16_t port, id;
  double lastHeard;
  int kind;    // 0 unknown, VG_KIND_SAMPLES, VG_KIND_EVENTS
  int mapId;   // -1 none yet, 0 raw (PROTOCOL 4.1), else the map's id
  uint32_t mapHash;
  unsigned n;  // channels in the frames
  unsigned m;  // channels kept (at most kPoly)
  int format;
  double rate, period;
  bool haveRef;
  uint32_t refSeq;
  double refClock;
  char name[kNameLen];
  ChanInfo ch[kPoly];
  bool hasOffset, hasFirst, hasLastTransit;
  double offset, first, minTransit, lastTransit;
  Stats stats;
  uint32_t stale, reportSeq;
  int64_t lostSeen;
  uint32_t lateSeen;
  double lostAt, lateAt;
  vg_playout play;
  vg_slot* slots;
  float* values;
  vg_event_playout ev;
  vg_timed_event* evbuf;
  Held* held;
  unsigned heldHead, heldN;
  unsigned char hold[kPoly];   // interp "hold" per channel (PROTOCOL 4.3), play.hold points here
  bool hasLast, wentStale;     // silence is measured from the arrival of the last frame (PROTOCOL 6.3)
  double last, latest, mapClock;
  bool offSet;                 // the offset played by, slewed toward the newest CLOCK (PROTOCOL 6.5)
  int offHow;
  double offValue, offAt;
  Gap gaps[kGaps];
  unsigned nGaps;
  double marks[kMarks];        // sender clocks at which every open gate and note closes
  unsigned nMarks;
  Open open[kOpen];
  unsigned nOpen;
};

static uint32_t fnv(const uint8_t* p, size_t n) {
  uint32_t h = 2166136261u;
  for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 16777619u;
  return h;
}

class Receiver {
 public:
  Receiver(Settings& s, SpscRing<Packet, kRing>& in, SpscRing<Outgoing, 64>& out, SpscRing<Snapshot, 8>& ui)
      : set_(s), in_(in), out_(out), ui_(ui) {
    std::memset(src_, 0, sizeof src_);
    for (int i = 0; i < kStreams; i++) {
      Stream& st = st_[i];
      st.slots = new vg_slot[kSlots];
      st.values = new float[kSlots * kPoly];
      st.evbuf = new vg_timed_event[kEventSlots];
      st.held = new Held[kPending];
      clear(st);
    }
    for (int c = 0; c < kPoly; c++) {
      vg_limit_init(&lim_[c], 0, 0, 0, 0);
      last_[c] = 0;
      hadValue_[c] = false;
      heldPoly_[c] = 0;
      gateOn_[c] = false;
      trigUntil_[c] = 0;
    }
  }
  ~Receiver() {
    for (int i = 0; i < kStreams; i++) {
      delete[] st_[i].slots;
      delete[] st_[i].values;
      delete[] st_[i].evbuf;
      delete[] st_[i].held;
    }
  }

  uint64_t handled = 0, applied = 0;

  void process(double now, float delayMs, bool step, Outputs& o) {
    delay_ = (double)(delayMs < 1 ? 1 : delayMs) * 1000.0;
    eventLate_ = (double)set_.eventLateMs.load(std::memory_order_relaxed) * 1000.0;
    closeOnLoss_ = set_.closeOnLoss.load(std::memory_order_relaxed) != 0;
    stale_ = (double)set_.staleMs.load(std::memory_order_relaxed) * 1000.0;
    forget_ = (double)set_.forgetMs.load(std::memory_order_relaxed) * 1000.0;
    restartBack_ = (double)set_.restartBackMs.load(std::memory_order_relaxed) * 1000.0;
    offsetSlew_ = (double)set_.offsetSlew.load(std::memory_order_relaxed);
    offsetStep_ = (double)set_.offsetStepMs.load(std::memory_order_relaxed) * 1000.0;
    int mode = set_.mode.load(std::memory_order_relaxed);
    if (mode != mode_) {
      mode_ = mode;
      for (int i = 0; i < kStreams; i++) st_[i].play.mode = mode;
    }
    for (int k = 0; k < 8; k++) {  // bounded work per sample
      Packet* p = in_.front();
      if (!p) break;
      onPacket(*p, now);
      in_.release();
    }
    for (int i = 0; i < kStreams; i++) alive(st_[i], now);
    if (step) nextStream(now);
    if (sel_ < 0 || !st_[sel_].used || st_[sel_].kind != VG_KIND_SAMPLES) autoSelect(now);
    uint32_t lv = set_.limitVersion.load(std::memory_order_acquire);
    if (lv != limitVersion_ || (sel_ >= 0 && st_[sel_].mapHash != limitHash_) || sel_ != limitSel_) applyLimits(lv);

    // Samples of the selected stream, through its fallback and the limits, into volts. With none, the outputs hold.
    Stream* s = sel_ >= 0 ? &st_[sel_] : nullptr;
    unsigned m = 0;
    int clock = CLOCK_NONE;
    if (s) {
      m = s->m;
      double off = 0;
      clock = offNow(*s, now, &off);
      if (clock != CLOCK_NONE) {
        float tmp[kPoly];
        if (vg_playout_read(&s->play, now - off - delay_, tmp) != VG_PLAY_EMPTY)
          for (unsigned c = 0; c < m; c++) { last_[c] = tmp[c]; hadValue_[c] = true; }
      }
      double silent = s->hasLast ? now - s->last : 0;
      int range = set_.range.load(std::memory_order_relaxed);
      for (unsigned c = 0; c < kPoly; c++) {
        if (c >= m) { o.poly[c] = 0; continue; }
        double v = last_[c];
        const UserFallback& fb = set_.fallback[c];
        double after = (double)fb.afterMs.load(std::memory_order_relaxed) * 1000.0;
        if (silent > 0 && silent >= (after > 0 ? after : stale_)) {  // PROTOCOL 6.3
          int kind = fb.kind.load(std::memory_order_relaxed);
          if (kind == FALLBACK_REST && s->ch[c].hasRest) v = s->ch[c].rest;
          else if (kind == FALLBACK_VALUE) v = fb.value.load(std::memory_order_relaxed);
        }
        v = vg_limit_apply(&lim_[c], v, now);
        o.poly[c] = volts(*s, c, v, range);
      }
      o.polyN = m ? (int)m : 1;
      std::memcpy(heldPoly_, o.poly, sizeof heldPoly_);
      heldN_ = m;
    } else {
      for (unsigned c = 0; c < kPoly; c++) o.poly[c] = c < heldN_ ? heldPoly_[c] : 0.f;
      m = heldN_;
      o.polyN = m ? (int)m : 1;
    }
    for (int i = 0; i < kOut; i++) {
      int c = set_.route[i].load(std::memory_order_relaxed);
      o.mono[i] = (c >= 0 && c < (int)m) ? o.poly[c] : 0.f;
    }

    // Events of the selected stream's sender (or of anyone, with nothing selected), with lost state closed.
    int gatesN = 1;
    for (int i = 0; i < kStreams; i++) {
      Stream& e = st_[i];
      if (!e.used || e.kind != VG_KIND_EVENTS) continue;
      if (s && (e.ip != s->ip || e.port != s->port)) continue;
      if (now - e.lastHeard > 5e6 && e.ev.size == 0 && e.nMarks == 0 && e.nGaps == 0) continue;
      if ((int)e.m > gatesN) gatesN = (int)e.m;
      double off = 0;
      if (offNow(e, now, &off) == CLOCK_NONE) continue;
      due(e, now - off - delay_, now, &gatesN);
    }
    for (int c = 0; c < kPoly; c++) o.gates[c] = (c < gatesN && (gateOn_[c] || now < trigUntil_[c])) ? 10.f : 0.f;
    o.gatesN = gatesN;
    gatesN_ = gatesN;
    o.clockSet = clock == CLOCK_SET;
    o.link = link(s, now);

    if (now >= nextReport_) { reports(now); nextReport_ = now + 1e6; }
    if (now >= nextSnap_) { snapshot(now, clock); nextSnap_ = now + 30000; }
  }

 private:
  Settings& set_;
  SpscRing<Packet, kRing>& in_;
  SpscRing<Outgoing, 64>& out_;
  SpscRing<Snapshot, 8>& ui_;
  Stream st_[kStreams];
  Source src_[kSources];
  vg_limit lim_[kPoly];
  float last_[kPoly];
  bool hadValue_[kPoly];  // a channel has played a sample: a start value no longer applies
  float heldPoly_[kPoly]; // the last volts out, held while no stream is selected
  unsigned heldN_ = 0;
  bool gateOn_[kPoly];
  double trigUntil_[kPoly];
  double delay_ = 40000, eventLate_ = 10000, nextReport_ = 0, nextSnap_ = 0;
  double stale_ = 3e6, forget_ = 60e6, restartBack_ = 1e6, offsetSlew_ = 1000, offsetStep_ = 1e5;
  bool closeOnLoss_ = true;
  int sel_ = -1, mode_ = VG_MODE_HOLD, limitSel_ = -2, gatesN_ = 1;
  uint32_t limitVersion_ = 0xffffffffu, limitHash_ = 0, mapGen_ = 0;

  void clear(Stream& st) {
    vg_slot* slots = st.slots;
    float* values = st.values;
    vg_timed_event* evbuf = st.evbuf;
    Held* held = st.held;
    std::memset((void*)&st, 0, sizeof st);
    st.slots = slots; st.values = values; st.evbuf = evbuf; st.held = held;
    st.mapId = -1;
    st.minTransit = INFINITY; st.hasLastTransit = false;
    st.latest = st.mapClock = kNever;
    st.stats.reset();
    vg_playout_init(&st.play, st.slots, st.values, kSlots, 1, mode_);
    vg_events_init(&st.ev, st.evbuf, kEventSlots);
  }

  // Starts a stream afresh (PROTOCOL 4.3, 6.3): seqs, buffers, held frames, the period and the transit go; the map,
  // the limits, the offset from CLOCK, the open gates and notes and the last values played stay.
  void restart(Stream& st) {
    st.stats.reset();
    st.heldN = 0; st.heldHead = 0;
    st.period = 0; st.haveRef = false;
    st.minTransit = INFINITY; st.hasLastTransit = false;
    st.nGaps = 0;
    st.latest = st.mapClock = kNever;
    vg_playout_init(&st.play, st.slots, st.values, kSlots, st.kind == VG_KIND_SAMPLES && st.m ? st.m : 1, mode_);
    st.play.hold = st.hold;
    vg_events_init(&st.ev, st.evbuf, kEventSlots);
  }

  // Silence (PROTOCOL 6.3): stale closes open state once, forget drops the stream whole.
  void alive(Stream& st, double now) {
    if (!st.used || !st.hasLast) return;
    if (now - st.last >= forget_) {
      if (&st - st_ == sel_) sel_ = -1;
      clear(st);
      return;
    }
    if (now - st.last >= stale_ && !st.wentStale) {
      st.wentStale = true;
      markLoss(st, st.last + stale_);
    }
  }

  // ---- lost state (PROTOCOL 6.4), as c/trace-rx.h

  void pushMark(Stream& st, double t) {
    if (st.nMarks < kMarks) st.marks[st.nMarks++] = t;
  }
  void markLoss(Stream& st, double at) {  // at: receiver time of the loss
    double off;
    if (!closeOnLoss_ || st.kind != VG_KIND_EVENTS) return;
    if (offNow(st, at, &off) != CLOCK_NONE) pushMark(st, at - off - delay_);
  }
  void gap(Stream& st, int64_t lo, int64_t hi, double at) {
    if (!closeOnLoss_ || hi < lo) return;
    if (st.nGaps == kGaps) { std::memmove(&st.gaps[0], &st.gaps[1], (kGaps - 1) * sizeof st.gaps[0]); st.nGaps--; }
    st.gaps[st.nGaps++] = Gap{lo, hi, at};
  }
  void filled(Stream& st, int64_t e) {
    for (unsigned i = 0; i < st.nGaps; i++) {
      Gap g = st.gaps[i];
      if (e < g.lo || e > g.hi) continue;
      std::memmove(&st.gaps[i], &st.gaps[i + 1], (st.nGaps - i - 1) * sizeof g);
      st.nGaps--;
      if (e < g.hi && st.nGaps < kGaps) {  // the part after e, then the part before it, both at i
        std::memmove(&st.gaps[i + 1], &st.gaps[i], (st.nGaps - i) * sizeof g);
        st.nGaps++;
        st.gaps[i] = Gap{e + 1, g.hi, g.at};
      }
      if (e > g.lo && st.nGaps < kGaps) {
        std::memmove(&st.gaps[i + 1], &st.gaps[i], (st.nGaps - i) * sizeof g);
        st.nGaps++;
        st.gaps[i] = Gap{g.lo, e - 1, g.at};
      }
      return;
    }
  }
  void track(Stream& st, const vg_event& e) {
    if (e.kind != VG_GATE && e.kind != VG_NOTE_ON && e.kind != VG_NOTE_OFF) return;
    int kind = e.kind == VG_GATE ? VG_GATE : VG_NOTE_ON, note = e.kind == VG_GATE ? 0 : e.note;
    unsigned i;
    for (i = 0; i < st.nOpen; i++)
      if (st.open[i].channel == e.channel && st.open[i].kind == kind && st.open[i].note == note) break;
    if ((e.kind == VG_GATE && e.value != 0) || e.kind == VG_NOTE_ON) {
      if (i == st.nOpen && st.nOpen < kOpen) st.open[st.nOpen++] = Open{e.channel, kind, note};
    } else if (i < st.nOpen) {
      std::memmove(&st.open[i], &st.open[i + 1], (st.nOpen - i - 1) * sizeof st.open[0]);
      st.nOpen--;
    }
  }
  // Closes every open gate and note: a gate off or note off each, by channel, gates before notes, then note number.
  void closeAll(Stream& st, double now, int* gatesN) {
    for (unsigned i = 1; i < st.nOpen; i++) {
      Open x = st.open[i];
      unsigned j = i;
      for (; j > 0; j--) {
        const Open& y = st.open[j - 1];
        if (y.channel < x.channel || (y.channel == x.channel && (y.kind < x.kind || (y.kind == x.kind && y.note <= x.note)))) break;
        st.open[j] = st.open[j - 1];
      }
      st.open[j] = x;
    }
    for (unsigned i = 0; i < st.nOpen; i++) {
      vg_event off;
      std::memset(&off, 0, sizeof off);
      off.channel = (uint8_t)st.open[i].channel;
      off.kind = st.open[i].kind == VG_GATE ? VG_GATE : VG_NOTE_OFF;
      off.note = (uint8_t)st.open[i].note;
      fire(off, now, gatesN);
    }
    st.nOpen = 0;
  }
  // The events due by sender time T, in order, with the closes of lost state between them (PROTOCOL 6.4).
  void due(Stream& e, double T, double now, int* gatesN) {
    vg_timed_event evs[32];
    size_t nd = vg_events_due(&e.ev, T, evs, 32);
    double marks[kMarks + kGaps];
    unsigned nm = 0, kept = 0;
    if (closeOnLoss_) {
      for (unsigned i = 0; i < e.nMarks; i++) {
        if (e.marks[i] <= T) marks[nm++] = e.marks[i];
        else e.marks[kept++] = e.marks[i];
      }
      e.nMarks = kept;
      kept = 0;
      for (unsigned i = 0; i < e.nGaps; i++) {
        if (e.gaps[i].at <= T) marks[nm++] = e.gaps[i].at;
        else e.gaps[kept++] = e.gaps[i];
      }
      e.nGaps = kept;
      for (unsigned i = 1; i < nm; i++) {
        double x = marks[i];
        unsigned j = i;
        for (; j > 0 && marks[j - 1] > x; j--) marks[j] = marks[j - 1];
        marks[j] = x;
      }
    } else {
      e.nMarks = 0; e.nGaps = 0; e.nOpen = 0;
    }
    unsigned i = 0;
    for (size_t k = 0; k < nd; k++) {
      while (i < nm && marks[i] <= evs[k].t) { closeAll(e, now, gatesN); i++; }
      if (closeOnLoss_) track(e, evs[k].ev);
      fire(evs[k].ev, now, gatesN);
    }
    if (i < nm) closeAll(e, now, gatesN);
  }

  Stream* stream(uint32_t ip, uint16_t port, uint16_t id, double now) {
    int lru = -1;
    for (int i = 0; i < kStreams; i++) {
      Stream& st = st_[i];
      if (st.used && st.ip == ip && st.port == port && st.id == id) return &st;
      if (lru < 0 || !st.used || (st_[lru].used && st.lastHeard < st_[lru].lastHeard)) lru = i;
    }
    Stream& st = st_[lru];
    if (lru == sel_) sel_ = -1;
    clear(st);
    st.used = true; st.ip = ip; st.port = port; st.id = id; st.lastHeard = now;
    std::snprintf(st.name, sizeof st.name, "%u", (unsigned)id);
    return &st;
  }

  Source* source(uint32_t ip, uint16_t port, bool create, double now) {
    int lru = -1;
    for (int i = 0; i < kSources; i++) {
      Source& s = src_[i];
      if (s.used && s.ip == ip && s.port == port) return &s;
      if (lru < 0 || !s.used || (src_[lru].used && s.lastHeard < src_[lru].lastHeard)) lru = i;
    }
    if (!create) return nullptr;
    Source& s = src_[lru];
    std::memset(&s, 0, sizeof s);
    s.used = true; s.ip = ip; s.port = port; s.lastHeard = now;
    return &s;
  }

  // Add to a sender clock to get ours: from CLOCK, else the smallest transit seen (PROTOCOL 6).
  int offsetOf(Stream& st, double* off) {
    if (st.hasOffset) { *off = st.offset; return CLOCK_SET; }
    Source* s = source(st.ip, st.port, false, 0);
    if (s && s->hasOffset) { *off = s->offset; return CLOCK_SET; }
    if (std::isfinite(st.minTransit)) { *off = st.minTransit; return CLOCK_TRANSIT; }
    return CLOCK_NONE;
  }
  // The offset played by at receiver time now (PROTOCOL 6.5): the first CLOCK and the transit guess apply at once, a
  // correction larger than offsetStep_ too; a smaller one moves at most offsetSlew_ us per second.
  int offNow(Stream& st, double now, double* off) {
    double want;
    int clock = offsetOf(st, &want);
    if (clock == CLOCK_NONE) return CLOCK_NONE;
    int how = clock == CLOCK_SET ? OFF_CLOCK : OFF_TRANSIT;
    double d = want - st.offValue;
    if (!st.offSet || how != st.offHow || how != OFF_CLOCK || offsetSlew_ <= 0 || std::fabs(d) > offsetStep_) {
      st.offAt = st.offSet ? std::fmax(now, st.offAt) : now;
      st.offValue = want; st.offHow = how; st.offSet = true;
    } else if (now > st.offAt) {
      double max = offsetSlew_ * (now - st.offAt) / 1e6;
      st.offValue += d > max ? max : d < -max ? -max : d;
      st.offAt = now;
    }
    *off = st.offValue;
    return clock;
  }

  void onPacket(const Packet& p, double now) {
    vg_frame f;
    handled++;
    if (p.len > kPacketMax || vg_decode(p.data, p.len, &f) != VG_OK) return;
    if (f.type == VG_CLOCK) {
      if (f.stream == 0) {
        Source* s = source(p.ip, p.port, true, now);
        s->lastHeard = now;
        if (s->hasLastTransit && std::fabs(f.u.clock.offset - s->lastTransit) > kClockSane) return;
        s->offset = f.u.clock.offset; s->hasOffset = true;
        if (!s->hasFirst) { s->first = s->offset; s->hasFirst = true; }
      } else {
        Stream* st = stream(p.ip, p.port, f.stream, now);
        if (st && st->hasLastTransit && std::fabs(f.u.clock.offset - st->lastTransit) > kClockSane) return;
        st->offset = f.u.clock.offset; st->hasOffset = true;
        if (!st->hasFirst) { st->first = st->offset; st->hasFirst = true; }
      }
      return;
    }
    if (f.type != VG_SAMPLES && f.type != VG_EVENTS && f.type != VG_MAP) return;
    Stream* st = stream(p.ip, p.port, f.stream, now);
    if (st->hasLast) {  // PROTOCOL 6.3: forgotten, or stale and so started afresh
      alive(*st, p.arrival);
      if (!st->used) st = stream(p.ip, p.port, f.stream, now);
      else if (p.arrival - st->last >= stale_) restart(*st);
    }
    st->last = p.arrival; st->hasLast = true; st->wentStale = false;
    st->lastHeard = now;
    if (f.type == VG_MAP) { onMap(*st, f, p.arrival); return; }
    uint16_t map = f.type == VG_SAMPLES ? f.u.samples.map : f.u.events.map;
    if (map == 0) {
      rawShape(*st, f);
      if (f.type == VG_SAMPLES && !f.u.samples.offsets) learnPeriod(*st, f);
      replay(*st);
      if (timed(*st, f)) { apply(*st, f, p.arrival); return; }
    }
    if (map == 0 || !fits(*st, f)) { hold(*st, p.data, p.len, p.arrival); return; }
    apply(*st, f, p.arrival);
  }

  bool fits(const Stream& st, const vg_frame& f) const {
    if (st.mapId < 0) return false;
    if (f.type == VG_SAMPLES)
      return st.kind == VG_KIND_SAMPLES && st.mapId == f.u.samples.map && st.n == f.u.samples.channels &&
             st.format == f.u.samples.format;
    return st.kind == VG_KIND_EVENTS && st.mapId == f.u.events.map;
  }
  bool timed(const Stream& st, const vg_frame& f) const {
    return f.type != VG_SAMPLES || f.u.samples.offsets || f.u.samples.count == 1 || st.period > 0;
  }

  void setKind(Stream& st, int kind, unsigned n, int format) {
    st.kind = kind; st.n = n; st.m = kind == VG_KIND_SAMPLES ? (n < (unsigned)kPoly ? n : (unsigned)kPoly) : 0; st.format = format;
    vg_playout_init(&st.play, st.slots, st.values, kSlots, st.m ? st.m : 1, mode_);
    st.play.hold = st.hold;
    vg_events_init(&st.ev, st.evbuf, kEventSlots);
  }

  void rawShape(Stream& st, const vg_frame& f) {
    int kind = f.type == VG_SAMPLES ? VG_KIND_SAMPLES : VG_KIND_EVENTS;
    unsigned n = f.type == VG_SAMPLES ? f.u.samples.channels : 0;
    int format = f.type == VG_SAMPLES ? f.u.samples.format : 0;
    if (st.mapId == 0 && st.kind == kind && st.n == n && st.format == format) return;
    st.mapId = 0; st.mapHash = 0; st.period = 0; st.haveRef = false;
    std::memset(st.hold, 0, sizeof st.hold);
    setKind(st, kind, n, format);
    if (kind == VG_KIND_EVENTS) st.m = kPoly;
    std::snprintf(st.name, sizeof st.name, "%u", (unsigned)st.id);
    for (unsigned c = 0; c < kPoly; c++) {
      std::memset(&st.ch[c], 0, sizeof st.ch[c]);
      std::snprintf(st.ch[c].name, kNameLen, "%u", c);
    }
    mapGen_++;
  }

  void learnPeriod(Stream& st, const vg_frame& f) {
    if (st.period > 0) return;
    if (!st.haveRef) { st.haveRef = true; st.refSeq = f.seq; st.refClock = f.clock; return; }
    uint32_t ds = f.seq - st.refSeq;
    double p = (f.clock - st.refClock) / ds;
    if (ds > 0 && ds < 0x80000000u && p > 0 && std::isfinite(p)) st.period = p;
  }

  // PROTOCOL 4.3 Lifecycle: a restart, a delayed copy, a change of shape, or the same shape (buffer kept).
  void onMap(Stream& st, const vg_frame& f, double arrival) {
    vg_map_info_t info;
    if (vg_map_info(f.u.map.json, f.u.map.len, &info) != VG_OK) return;
    if (st.latest > kNever && f.clock < st.latest - restartBack_) {
      markLoss(st, arrival);
      restart(st);
    } else if (f.clock < st.mapClock) {
      return;
    }
    bool had = st.stats.any;
    int64_t before = st.stats.highest;
    st.mapClock = f.clock;
    if (f.clock > st.latest) st.latest = f.clock;
    uint32_t h = fnv(f.u.map.json, f.u.map.len) ^ f.u.map.map;
    if (h != st.mapHash || st.mapId != (int)f.u.map.map) {
      bool reshape = st.mapId < 0 || st.kind != info.kind || st.n != info.channels || st.format != info.format;
      st.mapId = f.u.map.map;
      st.mapHash = h;
      if (reshape) setKind(st, info.kind, info.kind == VG_KIND_SAMPLES ? info.channels : 0, info.format);
      if (info.kind == VG_KIND_EVENTS) st.m = info.channels < (unsigned)kPoly ? info.channels : (unsigned)kPoly;
      st.rate = info.rate;
      const uint8_t* j = f.u.map.json;
      const uint8_t* e = j + f.u.map.len;
      json::copyStr(json::key(j, e, "name"), e, st.name, sizeof st.name);
      const uint8_t* chans = json::key(j, e, "channels");
      for (unsigned c = 0; c < kPoly; c++) {
        ChanInfo& ci = st.ch[c];
        std::memset(&ci, 0, sizeof ci);
        st.hold[c] = 0;
        vg_map_channel_t mc;
        if (c >= info.channels || vg_map_channel(j, f.u.map.len, c, &mc) != VG_OK) {
          std::snprintf(ci.name, kNameLen, "%u", c);
          continue;
        }
        size_t nl = mc.name_len < kNameLen - 1 ? mc.name_len : kNameLen - 1;
        std::memcpy(ci.name, mc.name, nl);
        ci.name[nl] = 0;
        ci.hasRange = mc.has_min && mc.has_max;
        ci.min = mc.min; ci.max = mc.max;
        ci.hasClamp = mc.has_clamp != 0; ci.lo = mc.clamp_lo; ci.hi = mc.clamp_hi;
        ci.slew = mc.has_slew ? mc.slew : 0;
        ci.hasRest = mc.has_rest != 0; ci.rest = mc.rest;
        st.hold[c] = (unsigned char)(mc.interp_hold ? 1 : 0);
        const uint8_t* u = json::key(json::nth(chans, e, c), e, "unit");
        ci.unitV = u && e - u >= 3 && u[0] == '"' && u[1] == 'V' && u[2] == '"';
      }
      mapGen_++;
    }
    st.stats.advance(f.seq);
    if (st.kind == VG_KIND_EVENTS && had && st.stats.highest > before) gap(st, before + 1, st.stats.highest, f.clock);
    replay(st);
  }

  void hold(Stream& st, const uint8_t* data, uint16_t len, double arrival) {
    if (st.heldN == kPending) {  // drop the oldest, counted stale
      st.heldHead = (st.heldHead + 1) % kPending;
      st.heldN--;
      st.stale++;
    }
    Held& h = st.held[(st.heldHead + st.heldN) % kPending];
    h.arrival = arrival;
    h.len = len;
    std::memcpy(h.data, data, len);
    st.heldN++;
  }

  // Frames held for a map (or for a period) that can now play, in arrival order.
  void replay(Stream& st) {
    unsigned n = st.heldN, keep = 0;
    for (unsigned i = 0; i < n; i++) {
      Held& h = st.held[(st.heldHead + i) % kPending];
      vg_frame f;
      if (vg_decode(h.data, h.len, &f) != VG_OK) continue;
      uint16_t map = f.type == VG_SAMPLES ? f.u.samples.map : f.u.events.map;
      bool ok = map == 0 ? (st.mapId == 0 && timed(st, f) &&
                            (f.type == VG_SAMPLES ? st.kind == VG_KIND_SAMPLES && st.n == f.u.samples.channels &&
                                                        st.format == f.u.samples.format
                                                  : st.kind == VG_KIND_EVENTS))
                         : fits(st, f);
      if (ok) {
        apply(st, f, h.arrival);
      } else {
        if (keep != i) {
          Held& to = st.held[(st.heldHead + keep) % kPending];
          to.arrival = h.arrival; to.len = h.len;
          std::memcpy(to.data, h.data, h.len);
        }
        keep++;
      }
    }
    st.heldN = keep;
  }

  // The last frame's transit, for judging a CLOCK: its offset was measured against whichever receiver answered the PING,
  // and in a relay room with two receivers on different clock bases it can be years off for this one.
  static constexpr double kClockSane = 1e7;
  void seen(Stream& st, double t, double now) {
    st.lastTransit = t; st.hasLastTransit = true;
    if (Source* so = source(st.ip, st.port, false, now)) { so->lastTransit = t; so->hasLastTransit = true; }
  }

  void apply(Stream& st, const vg_frame& f, double arrival) {
    applied++;
    double off = 0;
    if (f.type == VG_SAMPLES) {
      const vg_samples& s = f.u.samples;
      double period = st.mapId == 0 ? st.period : 1e6 / st.rate;
      double lastClock = f.clock + (s.offsets ? vg_offset(&f, s.count - 1) : (s.count - 1) * period);
      if (arrival - lastClock < st.minTransit) st.minTransit = arrival - lastClock;
      seen(st, arrival - lastClock, arrival);
      if (lastClock > st.latest) st.latest = lastClock;
      st.stats.transit(arrival, lastClock);
      offNow(st, arrival, &off);
      float vals[kPoly];
      for (unsigned i = 0; i < s.count; i++) {
        int64_t e = st.stats.add(f.seq + i);
        if (e < 0) continue;
        if (i < s.redundant) st.stats.recovered++;
        double t = f.clock + (s.offsets ? vg_offset(&f, i) : i * period);
        if (arrival - (t + off) > delay_) st.stats.late++;
        for (unsigned c = 0; c < st.m; c++)
          vals[c] = (float)vg_to_unit(vg_sample(&f, i, c), s.format, st.ch[c].hasRange, st.ch[c].min, st.ch[c].max);
        vg_playout_push(&st.play, e, t, vals);
      }
    } else {
      const vg_events& ev = f.u.events;
      vg_event last;
      vg_event_at(&f, ev.count - 1, &last);
      double lastClock = f.clock + last.offset;
      if (arrival - lastClock < st.minTransit) st.minTransit = arrival - lastClock;
      seen(st, arrival - lastClock, arrival);
      if (lastClock > st.latest) st.latest = lastClock;
      st.stats.transit(arrival, lastClock);
      offNow(st, arrival, &off);
      for (unsigned i = 0; i < ev.count; i++) {
        bool had = st.stats.any;
        int64_t before = st.stats.highest, e = st.stats.add(f.seq + i);
        if (e < 0) continue;
        if (i < ev.redundant) st.stats.recovered++;
        vg_event x;
        vg_event_at(&f, i, &x);
        double t = f.clock + x.offset, d = arrival - (t + off);
        if (had && e > before + 1) gap(st, before + 1, e - 1, t);  // PROTOCOL 6.4: lost if still missing at t
        else if (had && e < before) filled(st, e);
        if (d - delay_ > eventLate_) {  // too late: dropped, and a dropped gate or note is lost state
          st.stats.late++;
          if (closeOnLoss_ && (x.kind == VG_GATE || x.kind == VG_NOTE_ON || x.kind == VG_NOTE_OFF)) pushMark(st, t);
          continue;
        }
        if (d > delay_) st.stats.lateFired++;
        vg_events_push(&st.ev, e, t, &x);
      }
    }
  }

  void fire(const vg_event& e, double now, int* gatesN) {
    if (e.channel >= kPoly) return;
    if (e.channel + 1 > *gatesN) *gatesN = e.channel + 1;
    switch (e.kind) {
      case VG_GATE: gateOn_[e.channel] = e.value != 0.f; break;
      case VG_TRIGGER: trigUntil_[e.channel] = now + 1000; break;  // 1 ms
      case VG_NOTE_ON: gateOn_[e.channel] = true; break;
      case VG_NOTE_OFF: gateOn_[e.channel] = false; break;
      default: break;
    }
  }

  float volts(const Stream& st, unsigned c, double v, int range) const {
    const ChanInfo& ci = st.ch[c];
    double out;
    if (ci.unitV) {
      out = v;
    } else {
      double lo = ci.hasRange ? ci.min : (st.format == VG_F32 ? 0 : -1), hi = ci.hasRange ? ci.max : 1;
      double x = hi != lo ? (v - lo) / (hi - lo) : 0;
      out = range == RANGE_PM5 ? 10 * x - 5 : range == RANGE_0_5 ? 5 * x : 10 * x;
    }
    if (!(out >= -12)) out = -12;  // NaN too
    if (out > 12) out = 12;
    return (float)out;
  }

  // Receiver limits win over the map's, channel by channel; vg_limit_set keeps each last output.
  void applyLimits(uint32_t version) {
    limitVersion_ = version;
    limitSel_ = sel_;
    Stream* s = sel_ >= 0 ? &st_[sel_] : nullptr;
    limitHash_ = s ? s->mapHash : 0;
    for (int c = 0; c < kPoly; c++) {
      UserLimit& u = set_.limit[c];
      if (u.on.load(std::memory_order_relaxed)) {
        vg_limit_set(&lim_[c], u.hasClamp.load(std::memory_order_relaxed), u.lo.load(std::memory_order_relaxed),
                     u.hi.load(std::memory_order_relaxed), u.slew.load(std::memory_order_relaxed));
        if (u.hasStart.load(std::memory_order_relaxed) && !hadValue_[c]) {  // PROTOCOL 6.1: the output before the first sample
          last_[c] = u.start.load(std::memory_order_relaxed);
          vg_limit_start(&lim_[c], last_[c]);
        }
      } else if (s && c < (int)s->m) {
        vg_limit_set(&lim_[c], s->ch[c].hasClamp, s->ch[c].lo, s->ch[c].hi, s->ch[c].slew);
      } else {
        vg_limit_set(&lim_[c], 0, 0, 0, 0);
      }
    }
  }

  bool heard(const Stream& st, double now) const {
    return st.used && st.kind == VG_KIND_SAMPLES && now - st.lastHeard < 5e6;
  }
  void nextStream(double now) {
    for (int k = 1; k <= kStreams; k++) {
      int i = ((sel_ < 0 ? -1 : sel_) + k + kStreams) % kStreams;
      if (heard(st_[i], now)) { sel_ = i; return; }
    }
  }
  void autoSelect(double now) {
    int best = -1;
    for (int i = 0; i < kStreams; i++)
      if (heard(st_[i], now) && (best < 0 || st_[i].lastHeard > st_[best].lastHeard)) best = i;
    if (best >= 0 || (sel_ >= 0 && !st_[sel_].used)) sel_ = best;
  }

  int link(Stream* s, double now) {
    if (!s) return LINK_OFF;
    int64_t lost = s->stats.lost();
    if (lost > s->lostSeen) s->lostAt = now;
    if (s->stats.late > s->lateSeen) s->lateAt = now;
    s->lostSeen = lost;
    s->lateSeen = s->stats.late;
    if (now - s->lastHeard > 1e6) return LINK_OFF;
    if (s->lostAt > 0 && now - s->lostAt < 2e6) return LINK_LOST;
    if (s->lateAt > 0 && now - s->lateAt < 2e6) return LINK_LATE;
    return LINK_OK;
  }

  void reports(double now) {
    for (int i = 0; i < kStreams; i++) {
      Stream& st = st_[i];
      if (!st.used || st.kind == 0 || now - st.lastHeard > 5e6) continue;
      vg_report r = st.stats.report();
      Outgoing* o = out_.slot();
      if (!o) return;
      vg_head h;
      h.stream = st.id; h.seq = st.reportSeq++; h.clock = now; h.ext = nullptr;
      size_t n = vg_encode_report(o->data, sizeof o->data, &h, &r);
      if (!n) continue;
      o->ip = st.ip; o->port = st.port; o->len = (uint16_t)n;
      out_.commit();
    }
  }

  void snapshot(double now, int clock) {
    static const char empty[kNameLen] = {0};
    Snapshot* p = ui_.slot();
    if (!p) return;
    Snapshot& s = *p;
    s = Snapshot();
    s.handled = handled;
    for (int i = 0; i < kStreams; i++) {
      if (!heard(st_[i], now)) continue;
      if (i == sel_) s.index = s.heard;
      s.heard++;
    }
    s.mapGen = mapGen_;
    s.nGate = gatesN_;
    Stream* g = nullptr;
    for (int i = 0; i < kStreams; i++)
      if (st_[i].used && st_[i].kind == VG_KIND_EVENTS && (sel_ < 0 || (st_[i].ip == st_[sel_].ip && st_[i].port == st_[sel_].port)))
        if (!g || st_[i].lastHeard > g->lastHeard) g = &st_[i];
    for (int c = 0; c < kPoly; c++) std::memcpy(s.gate[c], g && c < (int)g->m ? g->ch[c].name : empty, kNameLen);
    s.clock = clock;
    if (sel_ >= 0) {
      Stream& st = st_[sel_];
      s.streamId = st.id;
      std::memcpy(s.name, st.name, kNameLen);
      s.nChan = (int)st.m;
      for (int c = 0; c < kPoly; c++) std::memcpy(s.chan[c], st.ch[c].name, kNameLen);
      double off = 0;
      offsetOf(st, &off);
      s.offsetMs = off / 1000.0;
      Source* so = source(st.ip, st.port, false, 0);
      if (st.hasOffset && st.hasFirst) s.driftMs = (st.offset - st.first) / 1000.0;
      else if (so && so->hasOffset) s.driftMs = (so->offset - so->first) / 1000.0;
      s.lost = st.stats.lost();
      s.late = st.stats.late;
      s.lateFired = st.stats.lateFired;
      s.recovered = st.stats.recovered;
      s.stale = st.stale;
      s.link = link(&st, now);
    }
    ui_.commit();
  }
};

// ---------------------------------------------------------------- Core

Core::Core()
    : in_(new SpscRing<Packet, kRing>()),
      out_(new SpscRing<Outgoing, 64>()),
      ui_(new SpscRing<Snapshot, 8>()),
      rx_(new Receiver(settings, *in_, *out_, *ui_)) {}

Core::~Core() {
  stop();
  delete rx_;
  delete ui_;
  delete out_;
  delete in_;
}

void Core::start() {
  if (thread_.joinable()) return;
  stop_.store(false);
  thread_ = std::thread([this] { netLoop(); });
}

void Core::stop() {
  if (!thread_.joinable()) return;
  stop_.store(true);
  thread_.join();
}

void Core::process(double now, float delayMs, bool step, Outputs& out) { rx_->process(now, delayMs, step, out); }

bool Core::latest(Snapshot& s) {
  bool got = false;
  while (ui_->pop(s)) got = true;
  return got;
}

bool Core::inject(const uint8_t* data, size_t len, double arrival, uint32_t ip, uint16_t port) {
  if (len > kPacketMax) return false;
  Packet* p = in_->slot();
  if (!p) return false;
  p->arrival = arrival; p->ip = ip; p->port = port; p->len = (uint16_t)len;
  if (len) std::memcpy(p->data, data, len);
  in_->commit();
  return true;
}

uint64_t Core::handled() const { return rx_->handled; }

// ---------------------------------------------------------------- the network thread: owns the socket, never the Module

static vg_sock openSocket(int port) {
  vg_sock s = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
  if (s == VG_BADSOCK) return s;
  int rcv = 1 << 20;
  setsockopt(s, SOL_SOCKET, SO_RCVBUF, (const char*)&rcv, sizeof rcv);
  sockaddr_in a;
  std::memset(&a, 0, sizeof a);
  a.sin_family = AF_INET;
  a.sin_port = htons((uint16_t)port);
  a.sin_addr.s_addr = htonl(INADDR_ANY);
  if (bind(s, (sockaddr*)&a, sizeof a) != 0) {
    vg_close(s);
    return VG_BADSOCK;
  }
#ifdef _WIN32
  u_long nb = 1;
  ioctlsocket(s, FIONBIO, &nb);
#else
  fcntl(s, F_SETFL, fcntl(s, F_GETFL, 0) | O_NONBLOCK);
#endif
  return s;
}

void Core::netLoop() {
#ifdef _WIN32
  WSADATA wsa;
  WSAStartup(MAKEWORD(2, 2), &wsa);
#endif
  static const size_t kBig = 65536;
  uint8_t* buf = new uint8_t[kBig];  // allocated here, on this thread, never on the audio thread
  vg_sock sock = VG_BADSOCK;
  int bound = 0;
  double retryAt = 0;
  while (!stop_.load(std::memory_order_relaxed)) {
    int want = settings.port.load(std::memory_order_relaxed);
    if (want != bound || (sock == VG_BADSOCK && nowUs() >= retryAt)) {
      if (sock != VG_BADSOCK) vg_close(sock);
      sock = (want > 0 && want < 65536) ? openSocket(want) : VG_BADSOCK;
      bound = want;
      net.boundPort.store(sock == VG_BADSOCK ? -want : want);
      retryAt = nowUs() + 1e6;
    }
    if (sock == VG_BADSOCK) {
      std::this_thread::sleep_for(std::chrono::milliseconds(20));
      continue;
    }
    fd_set rd;
    FD_ZERO(&rd);
    FD_SET(sock, &rd);
    timeval tv;
    tv.tv_sec = 0;
    tv.tv_usec = 20000;
    int r = select((int)sock + 1, &rd, nullptr, nullptr, &tv);
    for (int k = 0; r > 0 && k < 1024; k++) {
      sockaddr_in from;
      socklen_t fl = sizeof from;
      long n = (long)recvfrom(sock, (char*)buf, (int)kBig, 0, (sockaddr*)&from, &fl);
      if (n < 0) break;
      double arrival = nowUs();
      net.datagrams.fetch_add(1, std::memory_order_relaxed);
      vg_frame f;
      int st = vg_decode(buf, (size_t)n, &f);
      if (st < 0) { net.rejected.fetch_add(1, std::memory_order_relaxed); continue; }
      if (st == VG_SKIP) { net.skipped.fetch_add(1, std::memory_order_relaxed); continue; }
      if (f.type == VG_PING) {  // answer at once, on this socket (PROTOCOL 5.3)
        uint8_t pong[48];
        vg_head h;
        h.stream = f.stream; h.seq = f.seq; h.clock = nowUs(); h.ext = nullptr;
        size_t pl = vg_encode_pong(pong, sizeof pong, &h, f.clock, arrival);
        if (pl && sendto(sock, (const char*)pong, (int)pl, 0, (sockaddr*)&from, fl) == (long)pl)
          net.pongs.fetch_add(1, std::memory_order_relaxed);
        else
          net.sendErrors.fetch_add(1, std::memory_order_relaxed);
        continue;
      }
      if (f.type != VG_SAMPLES && f.type != VG_EVENTS && f.type != VG_MAP && f.type != VG_CLOCK) {
        net.skipped.fetch_add(1, std::memory_order_relaxed);
        continue;
      }
      if (n > kPacketMax) { net.oversize.fetch_add(1, std::memory_order_relaxed); continue; }
      Packet* p = in_->slot();
      if (!p) { net.ringDrops.fetch_add(1, std::memory_order_relaxed); continue; }  // full: drop the newest
      p->arrival = arrival;
      p->ip = ntohl(from.sin_addr.s_addr);
      p->port = ntohs(from.sin_port);
      p->len = (uint16_t)n;
      std::memcpy(p->data, buf, (size_t)n);
      in_->commit();
    }
    Outgoing* o;
    while ((o = out_->front()) != nullptr) {
      sockaddr_in to;
      std::memset(&to, 0, sizeof to);
      to.sin_family = AF_INET;
      to.sin_port = htons(o->port);
      to.sin_addr.s_addr = htonl(o->ip);
      if (sendto(sock, (const char*)o->data, o->len, 0, (sockaddr*)&to, sizeof to) == (long)o->len)
        net.reports.fetch_add(1, std::memory_order_relaxed);
      else
        net.sendErrors.fetch_add(1, std::memory_order_relaxed);
      out_->release();
    }
  }
  if (sock != VG_BADSOCK) vg_close(sock);
  delete[] buf;
#ifdef _WIN32
  WSACleanup();
#endif
}

}  // namespace vgr
