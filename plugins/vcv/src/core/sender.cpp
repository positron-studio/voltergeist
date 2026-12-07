#include "sender.hpp"

#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <random>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
typedef SOCKET vg_sock;
#define VG_BADSOCK INVALID_SOCKET
#define vg_close closesocket
#ifndef SIO_UDP_CONNRESET
#define SIO_UDP_CONNRESET _WSAIOW(IOC_VENDOR, 12)
#endif
#else
#include <arpa/inet.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <unistd.h>
typedef int vg_sock;
#define VG_BADSOCK (-1)
#define vg_close ::close
#endif

namespace vgr {

static void copyStr(char* to, size_t cap, const char* from) {
  size_t n = std::strlen(from);
  if (n >= cap) n = cap - 1;
  std::memcpy(to, from, n);
  to[n] = 0;
}

TxConfig::TxConfig() {
  std::memset(this, 0, sizeof *this);
  copyStr(host, sizeof host, "127.0.0.1");
  port = 9100;
  copyStr(name, sizeof name, "rack");
  for (int c = 0; c < kPoly; c++) {
    std::snprintf(ch[c].name, kNameLen, "cv%d", c + 1);
    copyStr(ch[c].unit, kUnitLen, "V");
    ch[c].min = -10.f;
    ch[c].max = 10.f;
  }
  batch = 10;
  redundant = 0;
  format = VG_F32;
}

size_t jsonEscape(char* out, size_t cap, const char* s) {
  size_t o = 0;
  for (; *s; s++) {
    unsigned char c = (unsigned char)*s;
    char tmp[8];
    const char* w = tmp;
    if (c == '"') w = "\\\"";
    else if (c == '\\') w = "\\\\";
    else if (c < 0x20) std::snprintf(tmp, sizeof tmp, "\\u%04x", c);
    else { tmp[0] = (char)c; tmp[1] = 0; }
    size_t l = std::strlen(w);
    if (o + l >= cap) return 0;
    std::memcpy(out + o, w, l);
    o += l;
  }
  out[o] = 0;
  return o;
}

// ---------------------------------------------------------------- TxEngine

TxEngine::TxEngine(TxStatus& st, SendFn send, void* ctx) : st_(st), send_(send), ctx_(ctx) {
  vg_clock_init(&est_, 0);
  std::memset(&rep_, 0, sizeof rep_);
  std::memset(&erep_, 0, sizeof erep_);
  for (unsigned i = 0; i < kTxPings; i++) pings_[i].t0 = NAN;
  json_[0] = ejson_[0] = 0;
}

// Names and units come from a text field, so they are made safe here: never empty, valid JSON, finite ranges.
static void sanitize(TxConfig& c) {
  c.host[kHostLen - 1] = 0;
  c.name[kNameLen - 1] = 0;
  if (!c.name[0]) copyStr(c.name, kNameLen, "rack");
  for (int i = 0; i < kPoly; i++) {
    TxChannel& ch = c.ch[i];
    ch.name[kNameLen - 1] = 0;
    ch.unit[kUnitLen - 1] = 0;
    if (!ch.name[0]) std::snprintf(ch.name, kNameLen, "cv%d", i + 1);
    if (!std::isfinite(ch.min) || std::fabs(ch.min) > 1e9f) ch.min = -10.f;
    if (!std::isfinite(ch.max) || std::fabs(ch.max) > 1e9f) ch.max = 10.f;
  }
  if (c.batch < 1) c.batch = 1;
  if (c.batch > kTxMaxBatch) c.batch = kTxMaxBatch;
  c.redundant = c.redundant ? 1 : 0;
  if (c.format != VG_I16) c.format = VG_F32;
  if (c.port < 1 || c.port > 65535) c.port = 9100;
}

void TxEngine::configure(const TxConfig& c, double now) {
  flush(now);  // what is held leaves under the old map
  tailN_ = 0;
  cfg_ = c;
  sanitize(cfg_);
  format_ = cfg_.format;
  buildMaps();
}

void TxEngine::begin(uint16_t samplesId, uint16_t eventsId) {
  sid_ = samplesId;
  eid_ = eventsId;
  seq_ = eseq_ = 0;
  heldN_ = tailN_ = evN_ = copiesN_ = 0;
  haveRep_ = haveErep_ = false;
  lostSeen_ = 0;
  lateSeen_ = 0;
  st_.streamId.store(sid_);
  st_.eventsId.store(eid_);
}

static uint16_t nextId(uint16_t id) { return (uint16_t)(id % 65535u + 1u); }

void TxEngine::buildMaps() {
  char buf[sizeof json_], esc[3 * kNameLen * 2];
  if (n_ > 0) {
    size_t o = 0;
    jsonEscape(esc, sizeof esc, cfg_.name);
    o += std::snprintf(buf + o, sizeof buf - o, "{\"name\":\"%s\",\"kind\":\"samples\",\"rate\":%d,\"format\":\"%s\",\"channels\":[",
                       esc, rate_, format_ == VG_I16 ? "i16" : "f32");
    for (unsigned c = 0; c < n_ && o < sizeof buf; c++) {
      const TxChannel& ch = cfg_.ch[c];
      jsonEscape(esc, sizeof esc, ch.name);
      o += std::snprintf(buf + o, sizeof buf - o, "%s{\"name\":\"%s\"", c ? "," : "", esc);
      if (ch.unit[0] && o < sizeof buf) {
        jsonEscape(esc, sizeof esc, ch.unit);
        o += std::snprintf(buf + o, sizeof buf - o, ",\"unit\":\"%s\"", esc);
      }
      if (o < sizeof buf) o += std::snprintf(buf + o, sizeof buf - o, ",\"min\":%.9g,\"max\":%.9g}", ch.min, ch.max);
    }
    if (o < sizeof buf) o += std::snprintf(buf + o, sizeof buf - o, "]}");
    if (o < sizeof buf && vg_map_info((const uint8_t*)buf, o, nullptr) == VG_OK &&
        (!haveMap_ || o != jsonLen_ || std::memcmp(buf, json_, o) != 0)) {
      std::memcpy(json_, buf, o + 1);
      jsonLen_ = o;
      mapId_ = nextId(mapId_);
      haveMap_ = true;
      mapBurst_ = 2;
      nextMap_ = 0;
    }
  }
  if (ng_ > 0) {
    size_t o = 0;
    jsonEscape(esc, sizeof esc, cfg_.name);
    o += std::snprintf(buf + o, sizeof ejson_ - o, "{\"name\":\"%s\",\"kind\":\"events\",\"channels\":[", esc);
    for (unsigned c = 0; c < ng_ && o < sizeof ejson_; c++)
      o += std::snprintf(buf + o, sizeof ejson_ - o, "%s{\"name\":\"gate%u\"}", c ? "," : "", c + 1);
    if (o < sizeof ejson_) o += std::snprintf(buf + o, sizeof ejson_ - o, "]}");
    if (o < sizeof ejson_ && vg_map_info((const uint8_t*)buf, o, nullptr) == VG_OK &&
        (!haveEmap_ || o != ejsonLen_ || std::memcmp(buf, ejson_, o) != 0)) {
      std::memcpy(ejson_, buf, o + 1);
      ejsonLen_ = o;
      emapId_ = nextId(emapId_);
      haveEmap_ = true;
      mapBurst_ = 2;
      nextMap_ = 0;
    }
  }
}

void TxEngine::startMapBurst(double now) {
  mapBurst_ = 2;  // now, +50 ms, +100 ms, then every second (PROTOCOL 7)
  nextMap_ = now;
}

// Volts to the channel's unit: unit V passes as volts, any other unit maps 0..10 V onto min..max.
float TxEngine::value(unsigned c, float volts) const {
  const TxChannel& ch = cfg_.ch[c];
  double v = volts;
  if (!std::isfinite(v)) v = 0;
  if (std::strcmp(ch.unit, "V") != 0) v = ch.min + v / 10.0 * ((double)ch.max - ch.min);
  if (v > 1e9) v = 1e9;
  if (v < -1e9) v = -1e9;
  return (float)v;
}

void TxEngine::out(const uint8_t* p, size_t n, double now) {
  send_(ctx_, p, n);
  lastSend_ = now;
}

void TxEngine::flush(double now) {
  if (heldN_ == 0) return;
  if (!haveMap_ || n_ == 0) { heldN_ = 0; return; }
  unsigned r = cfg_.redundant ? (tailN_ < heldN_ ? tailN_ : heldN_) : 0;
  unsigned k = r + heldN_;
  float f[2 * kTxMaxBatch * kPoly];
  int32_t ints[2 * kTxMaxBatch * kPoly];
  for (unsigned i = 0; i < k; i++) {
    const Held& h = i < r ? tail_[tailN_ - r + i] : held_[i - r];
    for (unsigned c = 0; c < n_; c++) {
      float v = value(c, h.v[c]);
      f[i * n_ + c] = v;
      ints[i * n_ + c] = vg_from_unit(v, VG_I16, 1, cfg_.ch[c].min, cfg_.ch[c].max);
    }
  }
  vg_samples_in s;
  std::memset(&s, 0, sizeof s);
  s.map = mapId_;
  s.channels = (uint8_t)n_;
  s.format = (uint8_t)format_;
  s.count = (uint8_t)k;
  s.redundant = (uint8_t)r;
  s.f32 = f;
  s.ints = ints;
  vg_head h;
  h.stream = sid_;
  h.seq = heldSeq_ - r;
  h.clock = r ? tail_[tailN_ - r].t : held_[0].t;
  h.ext = nullptr;
  size_t len = vg_encode_samples(out_, sizeof out_, &h, &s);
  if (len) {
    out(out_, len, now);
    st_.frames.fetch_add(1, std::memory_order_relaxed);
    st_.samples.fetch_add(heldN_, std::memory_order_relaxed);
  }
  if (cfg_.redundant) {
    std::memcpy(tail_, held_, heldN_ * sizeof(Held));
    tailN_ = heldN_;
  }
  heldN_ = 0;
}

void TxEngine::record(const TxRec& r, double now) {
  if (r.kind == TX_STOP) {
    flush(now);
    sendEvents(now);
    active_ = false;
    tailN_ = 0;
    haveIdx_ = false;
    anchored_ = false;
    return;
  }
  if (r.kind == TX_GATE) {
    if ((unsigned)r.ng > ng_) { ng_ = r.ng; buildMaps(); }
    if (evN_ == 32) sendEvents(now);
    if (evN_ == 0) evClock_ = r.t;
    vg_event& e = ev_[evN_++];
    double off = std::floor(r.t - evClock_ + 0.5);
    e.offset = (int32_t)(off < 0 ? 0 : off > 2e9 ? 2e9 : off);
    if (evN_ > 1 && e.offset < ev_[evN_ - 2].offset) e.offset = ev_[evN_ - 2].offset;
    e.channel = r.chan;
    e.kind = VG_GATE;
    e.note = 0;
    float level = std::isfinite(r.v[0]) ? r.v[0] : 10.f;
    e.value = r.on ? (level != 0.f ? level : 1.f) : 0.f;
    return;
  }
  // a sample
  lastRecord_ = now;
  if (!active_) {
    active_ = true;
    activeSince_ = now;
    startMapBurst(now);
    pingBurst_ = 7;
    nextPing_ = now;
    lastReport_ = -1e18;
  }
  unsigned n = r.n < 1 ? 1u : r.n > (unsigned)kPoly ? (unsigned)kPoly : (unsigned)r.n;
  int rate = r.rate ? r.rate : 1000;
  if (n != n_ || rate != rate_) {
    flush(now);
    tailN_ = 0;
    n_ = n;
    rate_ = rate;
    anchored_ = false;
    buildMaps();
  }
  if (r.ng != ng_ && r.ng > 0) { ng_ = r.ng; buildMaps(); }
  if (haveIdx_ && r.idx != lastIdx_ + 1u) {  // samples dropped at the ring: a new frame starts at the gap
    flush(now);
    tailN_ = 0;
    anchored_ = false;
  }
  haveIdx_ = true;
  lastIdx_ = r.idx;
  double period = 1e6 / rate_;
  if (!anchored_) {
    anchored_ = true;
    anchor_ = r.t;
    anchorIdx_ = r.idx;
  }
  double stamp = anchor_ + (double)(uint32_t)(r.idx - anchorIdx_) * period, err = r.t - stamp;
  if (std::fabs(err) > 5000) {  // an engine stall or a clock jump: start again from this sample
    flush(now);
    tailN_ = 0;
    anchor_ = stamp = r.t;
    anchorIdx_ = r.idx;
    st_.reanchors.fetch_add(1, std::memory_order_relaxed);
  } else {
    anchor_ += err * 0.01;
  }
  if (heldN_ == 0) heldSeq_ = seq_;
  Held& h = held_[heldN_++];
  h.t = stamp;
  std::memcpy(h.v, r.v, n_ * sizeof(float));
  seq_++;
  if (heldN_ >= (unsigned)cfg_.batch) flush(now);
}

void TxEngine::sendEvents(double now) {
  if (evN_ == 0) return;
  if (!haveEmap_) { if (ng_ == 0) ng_ = 1; buildMaps(); }
  vg_head h;
  h.stream = eid_;
  h.seq = eseq_;
  h.clock = evClock_;
  h.ext = nullptr;
  size_t len = vg_encode_events(out_, sizeof out_, &h, emapId_, 0, ev_, evN_);
  if (len) {
    out(out_, len, now);
    st_.events.fetch_add(evN_, std::memory_order_relaxed);
    st_.frames.fetch_add(1, std::memory_order_relaxed);
    if (copiesN_ < kTxCopies && len <= sizeof copies_[0].data) {  // the second copy, 5 ms later (PROTOCOL 4.2)
      Copy& c = copies_[copiesN_++];
      c.due = now + 5000;
      c.len = (uint16_t)len;
      std::memcpy(c.data, out_, len);
    } else {
      out(out_, len, now);
    }
  }
  eseq_ += evN_;
  evN_ = 0;
}

void TxEngine::sendMap(double now) {
  if (!haveMap_) return;
  vg_head h;
  h.stream = sid_;
  h.seq = heldN_ ? heldSeq_ : seq_;  // the next sample number on the wire, so trailing loss counts
  h.clock = now;
  h.ext = nullptr;
  size_t len = vg_encode_map(out_, sizeof out_, &h, mapId_, (const uint8_t*)json_, jsonLen_);
  if (len) { out(out_, len, now); st_.maps.fetch_add(1, std::memory_order_relaxed); }
}

void TxEngine::sendEmap(double now) {
  if (!haveEmap_) return;
  vg_head h;
  h.stream = eid_;
  h.seq = eseq_;
  h.clock = now;
  h.ext = nullptr;
  size_t len = vg_encode_map(out_, sizeof out_, &h, emapId_, (const uint8_t*)ejson_, ejsonLen_);
  if (len) { out(out_, len, now); st_.maps.fetch_add(1, std::memory_order_relaxed); }
}

void TxEngine::tick(double now) {
  if (active_ && now - lastRecord_ > 1e6) {  // the engine stopped calling: stop sending until it comes back
    flush(now);
    sendEvents(now);
    active_ = false;
    tailN_ = 0;
    haveIdx_ = false;
    anchored_ = false;
  }
  sendEvents(now);
  unsigned keep = 0;
  for (unsigned i = 0; i < copiesN_; i++) {
    if (copies_[i].due <= now) out(copies_[i].data, copies_[i].len, now);
    else copies_[keep++] = copies_[i];
  }
  copiesN_ = keep;
  if (active_) {
    if (now >= nextMap_) {
      sendMap(now);
      if (ng_ > 0) sendEmap(now);
      if (mapBurst_ > 0) { mapBurst_--; nextMap_ = now + 50000; }
      else nextMap_ = now + 1e6;
    }
    if (now >= nextPing_) {
      uint8_t b[32];
      vg_head h;
      h.stream = sid_;
      h.seq = pingSeq_;
      h.clock = now;
      h.ext = nullptr;
      size_t len = vg_encode_ping(b, sizeof b, &h);
      if (len) {
        pings_[pingHead_] = {pingSeq_, now};
        pingHead_ = (pingHead_ + 1) % kTxPings;
        out(b, len, now);
        st_.pings.fetch_add(1, std::memory_order_relaxed);
      }
      pingSeq_++;
      if (pingBurst_ > 0) { pingBurst_--; nextPing_ = now + 25000; }
      else nextPing_ = now + 500000;
    }
    vg_clock_best best;
    if (haveClock_ && now >= nextClock_ && vg_clock_get(&est_, &best)) {  // PROTOCOL 5.4: the receiver puts our clock on its own
      uint8_t b[48];
      vg_head h;
      h.stream = 0;
      h.seq = clockSeq_++;
      h.clock = now;
      h.ext = nullptr;
      size_t len = vg_encode_clock(b, sizeof b, &h, best.offset, best.rtt);
      if (len) { out(b, len, now); st_.clocks.fetch_add(1, std::memory_order_relaxed); }
      nextClock_ = now + 1e6;
    }
  }
  int link = TXL_OFF;
  if (active_) {
    if (now - lostAt_ < 2e6) link = TXL_LOST;
    else if (now - lastReport_ > 2e6) link = now - activeSince_ > 2e6 ? TXL_LOST : TXL_OFF;
    else if (now - lateAt_ < 2e6) link = TXL_LATE;
    else link = TXL_OK;
  }
  st_.link.store(link, std::memory_order_relaxed);
  st_.sending.store(active_ && now - lastSend_ < 500000 ? 1 : 0, std::memory_order_relaxed);
  st_.answering.store(now - lastPong_ < 3e6 ? 1 : 0, std::memory_order_relaxed);
}

void TxEngine::datagram(const uint8_t* p, size_t n, double now) {
  vg_frame f;
  if (n > kTxOut || vg_decode(p, n, &f) != VG_OK) { st_.ignored.fetch_add(1, std::memory_order_relaxed); return; }
  if (f.type == VG_PONG && f.stream == sid_) {
    // Only an answer to one of our own recent pings counts; anything else could pull the estimate anywhere.
    for (unsigned i = 0; i < kTxPings; i++) {
      Ping& pg = pings_[i];
      if (pg.seq != f.seq || !(pg.t0 == f.u.pong.t0)) continue;
      double rtt = (now - pg.t0) - (f.clock - f.u.pong.t1);
      pg.t0 = NAN;
      if (!(now - f.u.pong.t0 < 5e6) || !(rtt > -1000) || !(rtt < 5e6)) break;
      vg_clock_pong(&est_, &f, now);
      vg_clock_best best;
      if (vg_clock_get(&est_, &best)) {
        if (!haveClock_) nextClock_ = now;
        haveClock_ = true;
        st_.offsetUs.store(best.offset, std::memory_order_relaxed);
        st_.rttUs.store(best.rtt, std::memory_order_relaxed);
        st_.hasClock.store(1, std::memory_order_relaxed);
      }
      lastPong_ = now;
      st_.pongs.fetch_add(1, std::memory_order_relaxed);
      return;
    }
    st_.ignored.fetch_add(1, std::memory_order_relaxed);
    return;
  }
  if (f.type == VG_REPORT && (f.stream == sid_ || f.stream == eid_)) {
    if (f.stream == sid_) {
      rep_ = f.u.report;
      haveRep_ = true;
      if (rep_.fraction > 0) lostAt_ = now;
    } else {
      erep_ = f.u.report;
      haveErep_ = true;
    }
    lastReport_ = now;
    int64_t lost = (int64_t)rep_.lost + erep_.lost;
    uint32_t late = rep_.late + erep_.late + erep_.late_fired;
    if (lost > lostSeen_) lostAt_ = now;
    if (late > lateSeen_) lateAt_ = now;
    lostSeen_ = lost;
    lateSeen_ = late;
    st_.lost.store(lost, std::memory_order_relaxed);
    st_.late.store(late, std::memory_order_relaxed);
    st_.haveReport.store(1, std::memory_order_relaxed);
    st_.reports.fetch_add(1, std::memory_order_relaxed);
    return;
  }
  st_.ignored.fetch_add(1, std::memory_order_relaxed);
}

// ---------------------------------------------------------------- Sender: the audio side

Sender::Sender() : ring_(new SpscRing<TxRec, kTxRing>()) {}

Sender::~Sender() {
  stop();
  delete ring_;
}

void Sender::start() {
  if (thread_.joinable()) return;
  stop_.store(false);
  thread_ = std::thread([this] { netLoop(); });
}

void Sender::stop() {
  if (!thread_.joinable()) return;
  stop_.store(true);
  thread_.join();
}

void Sender::setConfig(const TxConfig& c) {
  std::lock_guard<std::mutex> g(cfgMu_);
  cfg_ = c;
  cfgGen_.fetch_add(1, std::memory_order_release);
}

TxConfig Sender::config() {
  std::lock_guard<std::mutex> g(cfgMu_);
  return cfg_;
}

void Sender::push(const TxRec& r) {
  TxRec* s = ring_->slot();
  if (!s) { ringDrops.fetch_add(1, std::memory_order_relaxed); return; }
  *s = r;
  ring_->commit();
}

bool Sender::step(double now, double dtUs, int rate, bool on) {
  if (!on) {
    if (wasOn_) {
      TxRec r;
      std::memset(&r, 0, sizeof r);
      r.t = now;
      r.kind = TX_GATE;
      r.ng = (uint8_t)lastNg_;
      for (int c = 0; c < kPoly; c++) {
        if (!high_[c]) continue;
        high_[c] = false;
        r.chan = (uint8_t)c;
        push(r);
      }
      r.kind = TX_STOP;
      push(r);
      wasOn_ = false;
      phase_ = 1.0;
    }
    return false;
  }
  wasOn_ = true;
  if (rate != rate_) { rate_ = rate; phase_ = 1.0; }
  bool due = phase_ >= 1.0;
  if (due) {
    phase_ -= 1.0;
    if (phase_ >= 1.0) phase_ = 0;
  }
  phase_ += rate * dtUs * 1e-6;
  return due;
}

void Sender::sample(double now, int rate, const float* v, int n, int ng) {
  if (n < 1) n = 1;
  if (n > kPoly) n = kPoly;
  TxRec* s = ring_->slot();
  uint32_t idx = idx_++;
  if (!s) { ringDrops.fetch_add(1, std::memory_order_relaxed); return; }
  s->t = now;
  s->idx = idx;
  s->rate = (uint16_t)rate;
  s->kind = TX_SAMPLE;
  s->n = (uint8_t)n;
  s->ng = (uint8_t)(ng < 0 ? 0 : ng > kPoly ? kPoly : ng);
  s->chan = s->on = s->pad = 0;
  std::memcpy(s->v, v, (size_t)n * sizeof(float));
  ring_->commit();
}

void Sender::gates(double now, const float* g, int ng) {
  if (ng < 0) ng = 0;
  if (ng > kPoly) ng = kPoly;
  for (int c = 0; c < kPoly; c++) {
    bool hi = c < ng && g[c] >= 1.f;  // a vanished channel counts as low
    if (hi == high_[c]) continue;
    high_[c] = hi;
    TxRec r;
    r.t = now;
    r.idx = 0;
    r.rate = 0;
    r.kind = TX_GATE;
    r.n = 0;
    r.ng = (uint8_t)ng;
    r.chan = (uint8_t)c;
    r.on = hi ? 1 : 0;
    r.pad = 0;
    r.v[0] = c < ng ? g[c] : 0.f;
    push(r);
  }
  lastNg_ = ng;
}

// ---------------------------------------------------------------- the network thread: owns the socket, never the Module

namespace {
struct Dest {
  vg_sock sock;
  sockaddr_in addr;
  bool ok;
  TxStatus* st;
};
}  // namespace

static void sendTo(void* ctx, const uint8_t* data, size_t len) {
  Dest* d = (Dest*)ctx;
  if (!d->ok || d->sock == VG_BADSOCK) { d->st->unsent.fetch_add(1, std::memory_order_relaxed); return; }
  if (sendto(d->sock, (const char*)data, (int)len, 0, (const sockaddr*)&d->addr, sizeof d->addr) != (long)len)
    d->st->sendErrors.fetch_add(1, std::memory_order_relaxed);
}

static bool resolve(const char* host, int port, sockaddr_in* out) {
  addrinfo hints;
  std::memset(&hints, 0, sizeof hints);
  hints.ai_family = AF_INET;
  hints.ai_socktype = SOCK_DGRAM;
  hints.ai_flags = AI_NUMERICHOST;
  addrinfo* res = nullptr;
  int rc = getaddrinfo(host, nullptr, &hints, &res);
  if (rc != 0) {  // a name: may take as long as the resolver takes
    hints.ai_flags = 0;
    res = nullptr;
    rc = getaddrinfo(host, nullptr, &hints, &res);
  }
  if (rc != 0 || !res) return false;
  bool ok = res->ai_addrlen >= sizeof(sockaddr_in);
  if (ok) {
    std::memcpy(out, res->ai_addr, sizeof(sockaddr_in));
    out->sin_port = htons((uint16_t)port);
  }
  freeaddrinfo(res);
  return ok;
}

static vg_sock openSocket() {
  vg_sock s = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
  if (s == VG_BADSOCK) return s;
  sockaddr_in a;
  std::memset(&a, 0, sizeof a);
  a.sin_family = AF_INET;
  a.sin_port = 0;
  a.sin_addr.s_addr = htonl(INADDR_ANY);
  if (bind(s, (sockaddr*)&a, sizeof a) != 0) {
    vg_close(s);
    return VG_BADSOCK;
  }
#ifdef _WIN32
  u_long nb = 1;
  ioctlsocket(s, FIONBIO, &nb);
  BOOL off = FALSE;  // otherwise an ICMP port unreachable makes every later recvfrom fail
  DWORD got = 0;
  WSAIoctl(s, SIO_UDP_CONNRESET, &off, sizeof off, nullptr, 0, &got, nullptr, nullptr);
#else
  fcntl(s, F_SETFL, fcntl(s, F_GETFL, 0) | O_NONBLOCK);
#endif
  return s;
}

void Sender::netLoop() {
#ifdef _WIN32
  WSADATA wsa;
  WSAStartup(MAKEWORD(2, 2), &wsa);
#endif
  static const size_t kBuf = 65536;
  uint8_t* buf = new uint8_t[kBuf];  // allocated here, on this thread
  Dest dest;
  std::memset(&dest, 0, sizeof dest);
  dest.sock = VG_BADSOCK;
  dest.st = &status;
  TxEngine* eng = new TxEngine(status, sendTo, &dest);
  std::random_device rd;  // new ids at every start (PROTOCOL 2)
  uint16_t sid = (uint16_t)(1 + rd() % 65535u), eid;
  do eid = (uint16_t)(1 + rd() % 65535u); while (eid == sid);
  eng->begin(sid, eid);

  uint32_t seenGen = 0;
  TxConfig cfg;
  char host[kHostLen] = {0};
  int port = 0;
  double retryAt = 0;
  while (!stop_.load(std::memory_order_relaxed)) {
    double now = nowUs();
    if (dest.sock == VG_BADSOCK && now >= retryAt) {
      dest.sock = openSocket();
      if (dest.sock != VG_BADSOCK) {
        sockaddr_in a;
        socklen_t al = sizeof a;
        if (getsockname(dest.sock, (sockaddr*)&a, &al) == 0) status.localPort.store(ntohs(a.sin_port));
      } else {
        status.dest.store(TX_DEST_NOSOCKET);
        retryAt = now + 1e6;
      }
    }
    uint32_t g = cfgGen_.load(std::memory_order_acquire);
    if (g != seenGen) {
      {
        std::lock_guard<std::mutex> lk(cfgMu_);
        cfg = cfg_;
      }
      seenGen = g;
      cfg.host[kHostLen - 1] = 0;
      eng->configure(cfg, now);
      if (std::strcmp(cfg.host, host) != 0 || cfg.port != port) {
        std::memcpy(host, cfg.host, kHostLen);
        port = cfg.port;
        dest.ok = false;
        retryAt = 0;
      }
    }
    if (!dest.ok && dest.sock != VG_BADSOCK && now >= retryAt) {
      dest.ok = resolve(host, port, &dest.addr);
      status.dest.store(dest.ok ? TX_DEST_OK : TX_DEST_UNRESOLVED);
      retryAt = nowUs() + 2e6;
    }
    now = nowUs();
    for (int k = 0; k < 8192; k++) {
      TxRec* r = ring_->front();
      if (!r) break;
      eng->record(*r, now);
      ring_->release();
    }
    eng->tick(now);
    if (dest.sock == VG_BADSOCK) {
      std::this_thread::sleep_for(std::chrono::milliseconds(2));
      continue;
    }
    fd_set rd;
    FD_ZERO(&rd);
    FD_SET(dest.sock, &rd);
    timeval tv;
    tv.tv_sec = 0;
    tv.tv_usec = 1000;
    int sel = select((int)dest.sock + 1, &rd, nullptr, nullptr, &tv);
    for (int k = 0; sel > 0 && k < 256; k++) {
      sockaddr_in from;
      socklen_t fl = sizeof from;
      long n = (long)recvfrom(dest.sock, (char*)buf, (int)kBuf, 0, (sockaddr*)&from, &fl);
      if (n < 0) break;
      eng->datagram(buf, (size_t)n, nowUs());
    }
  }
  if (dest.sock != VG_BADSOCK) vg_close(dest.sock);
  status.sending.store(0);
  status.link.store(TXL_OFF);
  delete eng;
  delete[] buf;
#ifdef _WIN32
  WSACleanup();
#endif
}

}  // namespace vgr
