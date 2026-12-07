// Unit tests of the sender without Rack: sampling at each rate, batching, MAP, gate edges to EVENTS, redundancy,
// PONG and REPORT handling, and end to end into the receiver's Core over a real socket.
// test_sender [frames.bin pongs.json]: also writes every frame produced (u16 length prefixed) for the JS check.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <random>
#include <string>
#include <thread>
#include <vector>

#include "core.hpp"
#include "sender.hpp"

static int checks = 0, failures = 0;
#define CHECK(cond, ...)                               \
  do {                                                 \
    checks++;                                          \
    if (!(cond)) {                                     \
      failures++;                                      \
      std::printf("FAIL %s:%d: ", __FILE__, __LINE__); \
      std::printf(__VA_ARGS__);                        \
      std::printf("\n");                               \
    }                                                  \
  } while (0)

typedef std::vector<uint8_t> Bytes;
static std::vector<Bytes> allFrames;  // every frame any test produced, for the JS decoder
struct Pong { double t0, t1, t2, t3; };
static std::vector<Pong> pongLog;
static double finalOffset = 0, finalRtt = 0;

struct Cap {
  std::vector<Bytes> frames;
  std::vector<double> at;
  double now = 0;
};
static void capSend(void* ctx, const uint8_t* d, size_t n) {
  Cap* c = (Cap*)ctx;
  c->frames.push_back(Bytes(d, d + n));
  c->at.push_back(c->now);
  allFrames.push_back(Bytes(d, d + n));
}

static vgr::TxRec rec(double t, uint32_t idx, int rate, unsigned n, const float* v, unsigned ng = 0) {
  vgr::TxRec r;
  std::memset(&r, 0, sizeof r);
  r.t = t; r.idx = idx; r.rate = (uint16_t)rate; r.kind = vgr::TX_SAMPLE; r.n = (uint8_t)n; r.ng = (uint8_t)ng;
  std::memcpy(r.v, v, n * sizeof(float));
  return r;
}

struct Rig {
  vgr::TxStatus st;
  Cap cap;
  vgr::TxEngine* e;
  vgr::TxConfig cfg;
  Rig() { e = new vgr::TxEngine(st, capSend, &cap); e->begin(100, 200); }
  ~Rig() { delete e; }
  void configure(double now) { cap.now = now; e->configure(cfg, now); }
  void record(const vgr::TxRec& r, double now) { cap.now = now; e->record(r, now); }
  void tick(double now) { cap.now = now; e->tick(now); }
  void datagram(const Bytes& b, double now) { cap.now = now; e->datagram(b.data(), b.size(), now); }
};

static bool decode(const Bytes& b, vg_frame* f) { return vg_decode(b.data(), b.size(), f) == VG_OK; }

// ---- the audio side

static void testSampling() {
  const double rates[2] = {48000, 44100};
  for (int fsI = 0; fsI < 2; fsI++)
    for (int ri = 0; ri < 5; ri++) {
      int rate = vgr::kTxRates[ri];
      double fs = rates[fsI], dt = 1e6 / fs, P = 1e6 / rate;
      vgr::Sender s;
      std::vector<double> ts;
      uint32_t lastIdx = 0;
      bool idxOk = true;
      for (int i = 0; i < (int)fs; i++) {
        double now = 1e9 + i * dt;
        if (s.step(now, dt, rate, true)) {
          float v[1] = {(float)i};
          s.sample(now, rate, v, 1, 0);
        }
        vgr::TxRec r;
        while (s.takeForTest(r)) {
          if (r.kind != vgr::TX_SAMPLE) continue;
          if (!ts.empty() && r.idx != lastIdx + 1) idxOk = false;
          lastIdx = r.idx;
          ts.push_back(r.t);
        }
      }
      int count = (int)ts.size();
      if (fsI == 0) CHECK(count == rate, "fs %.0f rate %d: %d samples in 1 s", fs, rate, count);
      else CHECK(std::abs(count - rate) <= 1, "fs %.0f rate %d: %d samples in 1 s", fs, rate, count);
      double worst = 0;
      for (size_t i = 1; i < ts.size(); i++) worst = std::fmax(worst, std::fabs(ts[i] - ts[i - 1] - P));
      CHECK(worst <= dt + 1e-6, "fs %.0f rate %d: spacing off by %.3f us (engine period %.3f)", fs, rate, worst, dt);
      double mean = (ts.back() - ts.front()) / (count - 1);
      CHECK(std::fabs(mean - P) < dt / (count - 1) + 1e-3, "fs %.0f rate %d: mean period %.4f us", fs, rate, mean);
      CHECK(idxOk && s.ringDrops.load() == 0, "consecutive idx, no drops");
    }

  // A full ring drops the newest and counts it; what is in the ring stays in order.
  vgr::Sender s;
  float v[1] = {0};
  for (int i = 0; i < 5000; i++) s.sample(1e9 + i * 250.0, 4000, v, 1, 0);
  CHECK(s.ringDrops.load() == 5000 - vgr::kTxRing, "ring drops %llu", (unsigned long long)s.ringDrops.load());
  vgr::TxRec r;
  uint32_t want = 0;
  bool order = true;
  while (s.takeForTest(r)) order = order && r.idx == want++;
  CHECK(order && want == (uint32_t)vgr::kTxRing, "ring kept %u in order", want);

  // Turning off with a gate high sends its gate off, then a stop.
  vgr::Sender g;
  float gv[3] = {0, 0, 10};
  g.step(1e9, 20, 1000, true);
  g.gates(1e9, gv, 3);
  g.step(1e9 + 20, 20, 1000, false);
  std::vector<vgr::TxRec> got;
  while (g.takeForTest(r)) got.push_back(r);
  CHECK(got.size() == 3 && got[0].kind == vgr::TX_GATE && got[0].on && got[0].chan == 2 && got[1].kind == vgr::TX_GATE &&
            !got[1].on && got[1].chan == 2 && got[2].kind == vgr::TX_STOP,
        "off: gate on, gate off, stop (%zu records)", got.size());
  // Exactly 1 V is on, just under is off; a channel that vanishes is turned off.
  vgr::Sender h;
  float a[2] = {1.0f, 0.999f};
  h.gates(0, a, 2);
  float b[1] = {1.0f};
  h.gates(10, b, 1);
  got.clear();
  while (h.takeForTest(r)) got.push_back(r);
  CHECK(got.size() == 1 && got[0].chan == 0 && got[0].on, "1.0 V is on, 0.999 V is not (%zu)", got.size());
  float c2[2] = {5, 5};
  h.gates(20, c2, 2);
  h.gates(30, b, 1);
  got.clear();
  while (h.takeForTest(r)) got.push_back(r);
  CHECK(got.size() == 2 && got[1].chan == 1 && !got[1].on, "a channel that vanishes goes off");
}

// ---- the network side's logic

static int mapSeqErrors(const std::vector<Bytes>& frames, uint16_t sid) {
  // Each MAP's seq must be the next sample number on the wire at the time it left (PROTOCOL 4.3).
  uint32_t next = 0;
  int bad = 0;
  for (const Bytes& b : frames) {
    vg_frame f;
    if (!decode(b, &f) || f.stream != sid) continue;
    if (f.type == VG_SAMPLES) next = f.seq + f.u.samples.count;
    if (f.type == VG_MAP && f.seq != next) bad++;
  }
  return bad;
}

static void testBatching() {
  Rig g;
  g.configure(0);
  for (int i = 0; i < 100; i++) {
    double t = 1e6 + i * 1000.0;
    float v[4] = {i * 0.01f, 1.f + i * 0.01f, 2.f, -3.5f};
    g.record(rec(t, i, 1000, 4, v), t);
    g.tick(t);
  }
  int firstMap = -1, firstSamples = -1, nSamples = 0, pings = 0;
  bool shape = true, clocks = true, values = true;
  for (size_t i = 0; i < g.cap.frames.size(); i++) {
    vg_frame f;
    CHECK(decode(g.cap.frames[i], &f), "frame %zu decodes", i);
    if (f.type == VG_MAP && f.stream == 100 && firstMap < 0) firstMap = (int)i;
    if (f.type == VG_PING) pings++;
    if (f.type != VG_SAMPLES) continue;
    if (firstSamples < 0) firstSamples = (int)i;
    const vg_samples& s = f.u.samples;
    shape = shape && s.count == 10 && s.redundant == 0 && s.channels == 4 && s.format == VG_F32 && s.map == g.e->mapId() &&
            f.seq == (uint32_t)nSamples * 10 && f.stream == 100;
    clocks = clocks && std::fabs(f.clock - (1e6 + f.seq * 1000.0)) < 0.01;
    for (unsigned k = 0; k < s.count; k++) {
      unsigned i2 = f.seq + k;
      values = values && vg_sample_f32(&f, k, 0) == i2 * 0.01f && vg_sample_f32(&f, k, 1) == 1.f + i2 * 0.01f &&
               vg_sample_f32(&f, k, 3) == -3.5f;
    }
    nSamples++;
  }
  CHECK(nSamples == 10, "%d SAMPLES frames for 100 samples at batch 10", nSamples);
  CHECK(shape && clocks && values, "shape %d clocks %d values %d", shape, clocks, values);
  CHECK(firstMap >= 0 && firstMap < firstSamples, "MAP (%d) before the first SAMPLES (%d)", firstMap, firstSamples);
  CHECK(pings >= 4, "pings in the first 100 ms: %d", pings);
  CHECK(mapSeqErrors(g.cap.frames, 100) == 0, "MAP seq is the next sample number");
  vg_frame m;
  decode(g.cap.frames[firstMap], &m);
  vg_map_info_t info;
  CHECK(vg_map_info(m.u.map.json, m.u.map.len, &info) == VG_OK && info.kind == VG_KIND_SAMPLES && info.rate == 1000 &&
            info.format == VG_F32 && info.channels == 4,
        "map info");
  vg_map_channel_t ch;
  CHECK(vg_map_channel(m.u.map.json, m.u.map.len, 0, &ch) == VG_OK && ch.name_len == 3 && !std::memcmp(ch.name, "cv1", 3) &&
            ch.has_min && ch.min == -10 && ch.has_max && ch.max == 10,
        "channel 0 is cv1 -10..10");
  std::string js((const char*)m.u.map.json, m.u.map.len);
  CHECK(js.find("\"unit\":\"V\"") != std::string::npos && js.find("\"name\":\"rack\"") != std::string::npos, "map: %s", js.c_str());

  // A second of nothing more and MAP is re-sent, then the engine stops when records stop.
  int mapsBefore = (int)g.st.maps.load();
  for (double t = 1.1e6; t < 1.9e6; t += 1000) g.tick(t);
  CHECK((int)g.st.maps.load() > mapsBefore, "MAP every second");
  g.tick(3e6);
  CHECK(!g.e->active(), "stops after a second without records");
}

static void testRedundancy() {
  Rig g;
  g.cfg.batch = 5;
  g.cfg.redundant = 1;
  g.configure(0);
  for (int i = 0; i < 30; i++) {
    double t = 1e6 + i * 500.0;
    float v[2] = {(float)i, (float)-i};
    g.record(rec(t, i, 2000, 2, v), t);
    g.tick(t);
  }
  int n = 0;
  bool ok = true;
  for (const Bytes& b : g.cap.frames) {
    vg_frame f;
    if (!decode(b, &f) || f.type != VG_SAMPLES) continue;
    const vg_samples& s = f.u.samples;
    if (n == 0) ok = ok && s.count == 5 && s.redundant == 0 && f.seq == 0 && !(f.flags & VG_FLAG_REDUNDANT);
    else ok = ok && s.count == 10 && s.redundant == 5 && f.seq == (uint32_t)(n - 1) * 5 && (f.flags & VG_FLAG_REDUNDANT);
    ok = ok && std::fabs(f.clock - (1e6 + f.seq * 500.0)) < 0.01;
    for (unsigned k = 0; k < s.count; k++) ok = ok && vg_sample_f32(&f, k, 0) == (float)(f.seq + k);
    n++;
  }
  CHECK(n == 6 && ok, "redundant frames: %d, ok %d", n, ok);

  // Into the receiver's core: every sample once, the repeats dropped, nothing lost.
  vgr::Core rx;
  double arrival = 2e6;
  for (const Bytes& b : g.cap.frames) rx.inject(b.data(), b.size(), arrival += 100);
  vgr::Outputs o;
  for (int i = 0; i < 300; i++) rx.process(arrival + 10, 40, false, o);
  vgr::Snapshot sn;
  rx.process(arrival + 40000, 40, false, o);
  bool got = rx.latest(sn);
  CHECK(got && sn.lost == 0 && sn.index >= 0 && sn.nChan == 2, "receiver: lost %lld, %d channels", (long long)sn.lost, sn.nChan);
}

static void testFormats() {
  Rig g;
  g.cfg.format = VG_I16;
  std::snprintf(g.cfg.ch[1].unit, vgr::kUnitLen, "%%");
  g.cfg.ch[1].min = 0;
  g.cfg.ch[1].max = 100;
  g.configure(0);
  for (int i = 0; i < 10; i++) {
    float v[2] = {3.3f, 5.f};
    g.record(rec(1e6 + i * 1000.0, i, 1000, 2, v), 1e6);
  }
  bool seen = false;
  for (const Bytes& b : g.cap.frames) {
    vg_frame f;
    if (!decode(b, &f) || f.type != VG_SAMPLES) continue;
    seen = true;
    double a = vg_to_unit(vg_sample(&f, 0, 0), VG_I16, 1, -10, 10), p = vg_to_unit(vg_sample(&f, 0, 1), VG_I16, 1, 0, 100);
    CHECK(f.u.samples.format == VG_I16 && std::fabs(a - 3.3) < 20.0 / 65534 && std::fabs(p - 50) < 100.0 / 65534,
          "i16: %.5f V, %.4f %%", a, p);
  }
  CHECK(seen, "an i16 frame");

  Rig h;  // f32, a unit other than V: 0..10 V onto min..max; NaN sends 0 and the frame still leaves
  std::snprintf(h.cfg.ch[0].unit, vgr::kUnitLen, "Hz");
  h.cfg.ch[0].min = 20;
  h.cfg.ch[0].max = 20020;
  h.configure(0);
  float v[2] = {2.5f, NAN};
  h.record(rec(1e6, 0, 1000, 2, v), 1e6);
  h.cfg.batch = 1;
  h.configure(1e6);
  h.record(rec(1e6 + 1000, 1, 1000, 2, v), 1e6);
  int frames = 0;
  for (const Bytes& b : h.cap.frames) {
    vg_frame f;
    if (!decode(b, &f) || f.type != VG_SAMPLES) continue;
    frames++;
    CHECK(std::fabs(vg_sample_f32(&f, 0, 0) - 5020.f) < 0.01f && vg_sample_f32(&f, 0, 1) == 0.f, "Hz: %.3f, NaN as %.3f",
          vg_sample_f32(&f, 0, 0), vg_sample_f32(&f, 0, 1));
  }
  CHECK(frames == 2, "a reconfigure flushes what is held (%d frames)", frames);

  // Names that need escaping still make a valid MAP.
  Rig j;
  std::snprintf(j.cfg.name, vgr::kNameLen, "a\"b\\c");
  std::snprintf(j.cfg.ch[0].name, vgr::kNameLen, "tab\there");
  j.configure(0);
  float w[1] = {0};
  j.record(rec(1e6, 0, 1000, 1, w), 1e6);
  j.tick(1e6);
  bool mapOk = false;
  for (const Bytes& b : j.cap.frames) {
    vg_frame f;
    if (decode(b, &f) && f.type == VG_MAP && f.stream == 100) mapOk = vg_map_info(f.u.map.json, f.u.map.len, nullptr) == VG_OK;
  }
  CHECK(mapOk, "escaped names give a valid MAP");
}

static void testMapChange() {
  Rig g;
  g.configure(0);
  double t = 1e6;
  uint32_t idx = 0;
  for (int i = 0; i < 15; i++, idx++, t += 1000) {
    float v[4] = {1, 2, 3, 4};
    g.record(rec(t, idx, 1000, 4, v), t);
    g.tick(t);
  }
  uint16_t first = g.e->mapId();
  for (int i = 0; i < 15; i++, idx++, t += 1000) {
    float v[6] = {1, 2, 3, 4, 5, 6};
    g.record(rec(t, idx, 1000, 6, v), t);
    g.tick(t);
  }
  uint16_t second = g.e->mapId();
  std::snprintf(g.cfg.ch[0].name, vgr::kNameLen, "pitch");
  g.configure(t);
  g.tick(t);
  uint16_t third = g.e->mapId();
  CHECK(first == 1 && second == 2 && third == 3, "map ids %u %u %u", first, second, third);
  std::vector<int> ks;
  bool mapsRight = true, mapBeforeUse = true;
  int lastMap = 0;
  for (const Bytes& b : g.cap.frames) {
    vg_frame f;
    if (!decode(b, &f)) continue;
    if (f.type == VG_MAP && f.stream == 100) {
      vg_map_info_t info;
      vg_map_info(f.u.map.json, f.u.map.len, &info);
      mapsRight = mapsRight && info.channels == (f.u.map.map == 1 ? 4u : 6u);
      lastMap = f.u.map.map;
    }
    if (f.type == VG_SAMPLES) {
      ks.push_back(f.u.samples.count * 10 + f.u.samples.channels);
      mapBeforeUse = mapBeforeUse && f.u.samples.map == lastMap;
    }
  }
  CHECK(ks.size() == 4 && ks[0] == 104 && ks[1] == 54 && ks[2] == 106 && ks[3] == 56, "frames at the change: %zu", ks.size());
  CHECK(mapsRight && mapBeforeUse, "each map before its frames");
  CHECK(mapSeqErrors(g.cap.frames, 100) == 0, "MAP seq right across a change");
}

static void testGapAndDrift() {
  Rig g;
  g.configure(0);
  float v[1] = {0};
  for (uint32_t i = 0; i < 5; i++) g.record(rec(1e6 + i * 1000.0, i, 1000, 1, v), 1e6);
  for (uint32_t i = 10; i < 20; i++) g.record(rec(1e6 + i * 1000.0, i, 1000, 1, v), 1e6);
  std::vector<std::pair<uint32_t, double>> fr;
  for (const Bytes& b : g.cap.frames) {
    vg_frame f;
    if (decode(b, &f) && f.type == VG_SAMPLES) fr.push_back({f.seq, f.clock});
  }
  CHECK(fr.size() == 2 && fr[0].first == 0 && fr[0].second == 1e6 && fr[1].first == 5 && fr[1].second == 1e6 + 10000,
        "a gap in the audio starts a new frame at its own clock (%zu frames)", fr.size());

  // An audio clock 100 ppm fast with 10 us of jitter: stamps follow it, no re-anchor, frames within 30 us.
  Rig d;
  d.configure(0);
  std::mt19937 rng(7);
  std::uniform_real_distribution<double> jit(-10, 10);
  std::vector<double> truth;
  for (uint32_t i = 0; i < 20000; i++) {
    double t = 1e6 + i * 1000.0 * (1 + 100e-6);
    truth.push_back(t);
    d.record(rec(t + jit(rng), i, 1000, 1, v), t);
  }
  double worst = 0;
  for (const Bytes& b : d.cap.frames) {
    vg_frame f;
    if (decode(b, &f) && f.type == VG_SAMPLES && f.seq >= 2000) worst = std::fmax(worst, std::fabs(f.clock - truth[f.seq]));
  }
  CHECK(worst < 30 && d.st.reanchors.load() == 0, "drift: worst %.2f us, %llu re-anchors", worst,
        (unsigned long long)d.st.reanchors.load());
  // A stall of 50 ms re-anchors once and keeps going.
  for (uint32_t i = 20000; i < 20100; i++) d.record(rec(truth.back() + 50000 + (i - 20000) * 1000.0, i, 1000, 1, v), 0);
  CHECK(d.st.reanchors.load() == 1, "a stall re-anchors once (%llu)", (unsigned long long)d.st.reanchors.load());
}

static void testGates() {
  Rig g;
  g.configure(0);
  vgr::Sender s;
  double fs = 48000, dt = 1e6 / fs, t0 = 1e9;
  std::vector<std::pair<int, double>> edges;  // channel * 2 + on, time
  bool hi0 = false, hi1 = false;
  for (int i = 0; i < 24000; i++) {
    double now = t0 + i * dt, sec = i / fs;
    if (s.step(now, dt, 1000, true)) {
      float v[1] = {0};
      s.sample(now, 1000, v, 1, 2);
    }
    bool a = sec >= 0.1 && sec < 0.3, b = sec >= 0.2 && sec < 0.25;
    if (a != hi0) edges.push_back({0 * 2 + a, now});
    if (b != hi1) edges.push_back({1 * 2 + b, now});
    hi0 = a;
    hi1 = b;
    float gv[2] = {a ? 10.f : 0.f, b ? 5.f : 0.f};
    s.gates(now, gv, 2);
    vgr::TxRec r;
    while (s.takeForTest(r)) g.record(r, now);
    if (i % 48 == 0) g.tick(now);
  }
  g.tick(t0 + 1e6);
  std::vector<std::pair<Bytes, double>> evs;
  int emaps = 0;
  for (size_t i = 0; i < g.cap.frames.size(); i++) {
    vg_frame f;
    if (!decode(g.cap.frames[i], &f) || f.stream != 200) continue;
    if (f.type == VG_EVENTS) evs.push_back({g.cap.frames[i], g.cap.at[i]});
    if (f.type == VG_MAP) {
      vg_map_info_t info;
      emaps += vg_map_info(f.u.map.json, f.u.map.len, &info) == VG_OK && info.kind == VG_KIND_EVENTS && info.channels == 2;
    }
  }
  CHECK(emaps > 0, "events MAP with 2 channels");
  CHECK(evs.size() == 8, "4 edges, each sent twice: %zu EVENTS frames", evs.size());
  int matched = 0, copies = 0;
  for (size_t i = 0; i < evs.size(); i++) {
    vg_frame f;
    decode(evs[i].first, &f);
    for (size_t j = i + 1; j < evs.size(); j++)
      if (evs[j].first == evs[i].first && evs[j].second - evs[i].second >= 5000) { copies++; break; }
    vg_event e;
    vg_event_at(&f, 0, &e);
    if (f.seq < edges.size()) {
      const std::pair<int, double>& want = edges[f.seq];
      bool on = want.first & 1;
      if (e.channel == want.first / 2 && e.kind == VG_GATE && (on ? e.value > 0 : e.value == 0) &&
          std::fabs(f.clock + e.offset - want.second) < 1.0)
        matched++;
    }
  }
  CHECK(copies == 4, "each EVENTS frame repeated 5 ms or more later: %d", copies);
  CHECK(matched == 8, "events match the edges in seq, channel, on/off and time: %d of 8", matched);
}

// Answers every PING the engine sent since `from` with a PONG: the answerer's clock is +2500 us, each leg 100 us plus jitter.
static int answerPings(Rig& g, size_t& from, std::mt19937& rng, bool log) {
  std::uniform_real_distribution<double> jit(0, 400);
  int n = 0;
  for (; from < g.cap.frames.size(); from++) {
    vg_frame f;
    if (!decode(g.cap.frames[from], &f) || f.type != VG_PING) continue;
    double t0 = f.clock, t1 = t0 + 2500 + 100 + jit(rng), t2 = t1 + 20, t3 = t2 - 2500 + 100 + jit(rng);
    Bytes b(64);
    vg_head h = {f.stream, f.seq, t2, nullptr};
    b.resize(vg_encode_pong(b.data(), b.size(), &h, t0, t1));
    g.datagram(b, t3);
    if (log) pongLog.push_back({t0, t1, t2, t3});
    n++;
  }
  return n;
}

static void testPong() {
  Rig g;
  g.configure(0);
  std::mt19937 rng(3);
  size_t from = 0;
  float v[1] = {0};
  double t = 1e6;
  for (uint32_t i = 0; i < 5000; i++, t += 1000) {
    g.record(rec(t, i, 1000, 1, v), t);
    g.tick(t);
    answerPings(g, from, rng, true);
  }
  double off = g.st.offsetUs.load(), rtt = g.st.rttUs.load();
  CHECK(g.st.hasClock.load() && std::fabs(off - 2500) < 150 && rtt >= 200 && rtt < 1000, "clock %.2f us, rtt %.2f us", off, rtt);
  CHECK(g.st.pongs.load() == pongLog.size() && pongLog.size() >= 15, "%zu pongs", pongLog.size());
  finalOffset = off;
  finalRtt = rtt;
  int clocks = 0;
  for (const Bytes& b : g.cap.frames) {
    vg_frame f;
    if (decode(b, &f) && f.type == VG_CLOCK && f.stream == 0 && std::fabs(f.u.clock.offset - 2500) < 200) clocks++;
  }
  CHECK(clocks >= 4, "CLOCK sent once a second with the estimate: %d", clocks);

  // Garbage: an answer to no ping, the wrong t0, the wrong stream, a replay. None may move the estimate.
  uint64_t pongs = g.st.pongs.load();
  vg_head h1 = {100, 999999, t, nullptr}, h2 = {100, 0, t, nullptr}, h3 = {7, 0, t, nullptr};
  Bytes b(64);
  b.resize(vg_encode_pong(b.data(), b.size(), &h1, t - 100, t - 1e7));
  g.datagram(b, t);
  b.resize(64);
  b.resize(vg_encode_pong(b.data(), b.size(), &h2, 12345, t - 1e7));
  g.datagram(b, t);
  b.resize(64);
  b.resize(vg_encode_pong(b.data(), b.size(), &h3, t - 100, t - 1e7));
  g.datagram(b, t);
  vg_head hp = {100, 0, pongLog.back().t2, nullptr};
  b.resize(64);
  // the last real PONG again, a second later
  for (size_t i = from; i-- > 0;) {
    vg_frame f;
    if (decode(g.cap.frames[i], &f) && f.type == VG_PING) { hp.seq = f.seq; break; }
  }
  b.resize(vg_encode_pong(b.data(), b.size(), &hp, pongLog.back().t0, pongLog.back().t1));
  g.datagram(b, t + 1e6);
  uint8_t junk[40];
  for (int i = 0; i < 40; i++) junk[i] = (uint8_t)(i * 37);
  g.e->datagram(junk, sizeof junk, t);
  CHECK(g.st.pongs.load() == pongs && g.st.offsetUs.load() == off, "garbage ignored: %llu pongs, offset %.2f",
        (unsigned long long)g.st.pongs.load(), g.st.offsetUs.load());
  CHECK(g.st.ignored.load() >= 5, "ignored %llu", (unsigned long long)g.st.ignored.load());
}

static Bytes report(uint16_t stream, int32_t lost, uint32_t late, uint16_t lateFired = 0, uint8_t fraction = 0) {
  vg_report r;
  std::memset(&r, 0, sizeof r);
  r.lost = lost; r.late = late; r.late_fired = lateFired; r.fraction = fraction;
  Bytes b(64);
  vg_head h = {stream, 0, 0, nullptr};
  b.resize(vg_encode_report(b.data(), b.size(), &h, &r));
  return b;
}

static void testReport() {
  Rig g;
  g.configure(0);
  float v[1] = {0};
  double t = 1e6;
  uint32_t idx = 0;
  auto run = [&](double secs, int32_t lost, uint32_t late, bool reports, uint16_t lateFired = 0) {
    for (double end = t + secs * 1e6; t < end; t += 1000, idx++) {
      g.record(rec(t, idx, 1000, 1, v), t);
      if (reports && idx % 500 == 0) {
        g.datagram(report(100, lost, late), t);
        g.datagram(report(200, 0, 0, lateFired), t);
      }
      g.tick(t);
    }
  };
  run(0.5, 0, 0, false);
  CHECK(g.st.link.load() == vgr::TXL_OFF, "no report yet in the first 2 s: off");
  run(1.0, 0, 0, true);
  CHECK(g.st.link.load() == vgr::TXL_OK && g.st.haveReport.load(), "reports, no loss: green (%d)", g.st.link.load());
  run(1.0, 3, 0, true);
  CHECK(g.st.link.load() == vgr::TXL_LOST && g.st.lost.load() == 3, "loss: red (%d), lost %lld", g.st.link.load(),
        (long long)g.st.lost.load());
  run(2.5, 3, 0, true);
  CHECK(g.st.link.load() == vgr::TXL_OK, "no new loss for 2 s: green again (%d)", g.st.link.load());
  run(1.0, 3, 4, true);
  CHECK(g.st.link.load() == vgr::TXL_LATE && g.st.late.load() == 4, "late: yellow (%d)", g.st.link.load());
  run(1.0, 3, 4, true, 2);
  CHECK(g.st.late.load() == 6, "events fired late count as late: %u", g.st.late.load());
  run(2.5, 3, 4, false);
  CHECK(g.st.link.load() == vgr::TXL_LOST, "no report for 2 s: red (%d)", g.st.link.load());
  uint64_t reps = g.st.reports.load();
  g.datagram(report(55, 0, 0), t);
  CHECK(g.st.reports.load() == reps, "a REPORT on someone else's stream is ignored");
  g.datagram(report(100, 3, 4, 0, 10), t);
  g.tick(t);
  CHECK(g.st.link.load() == vgr::TXL_LOST, "fraction lost above 0 is red");
}

// ---- threads: the sender while its settings change, and end to end into the receiver's Core

static void testConfigRace() {
  vgr::Sender s;
  vgr::TxConfig c;
  c.port = 1;  // nobody there
  s.setConfig(c);
  s.start();
  std::atomic<bool> done{false};
  std::thread ui([&] {
    vgr::TxConfig k;
    k.port = 1;
    for (int i = 0; i < 3000 && !done.load(); i++) {
      std::snprintf(k.name, vgr::kNameLen, "n%d", i);
      k.batch = 1 + i % 20;
      k.redundant = i & 1;
      k.format = i % 3 ? VG_F32 : VG_I16;
      s.setConfig(k);
      vgr::TxConfig back = s.config();
      (void)back;
      (void)s.status.frames.load();
    }
  });
  double dt = 1e6 / 48000, now = vgr::nowUs();
  float v[16];
  for (int c2 = 0; c2 < 16; c2++) v[c2] = (float)c2;
  for (int i = 0; i < 48000; i++, now += dt) {
    if (s.step(now, dt, 4000, true)) s.sample(now, 4000, v, 16, 0);
    if (i % 480 == 0) std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  done.store(true);
  ui.join();
  s.stop();
  CHECK(s.status.frames.load() > 0, "frames while settings changed: %llu", (unsigned long long)s.status.frames.load());
}

static void testEndToEndCore() {
  const int port = 19500;
  vgr::Core rx;
  rx.settings.port.store(port);
  rx.start();
  vgr::Sender tx;
  vgr::TxConfig c;
  c.port = port;
  std::snprintf(c.name, vgr::kNameLen, "e2e");
  tx.setConfig(c);
  tx.start();

  const double fs = 48000, dt = 1e6 / fs, delayMs = 40;
  auto f0 = [](double t) { return 5.0 * std::sin(2 * M_PI * 0.5 * t / 1e6); };
  vgr::SampleClock clk;
  double start = vgr::nowUs();
  long i = 0;
  double worstV = 0, worstGate = 0;
  int compared = 0, rxEdges = 0, matchedEdges = 0;
  bool txHigh = false, rxHigh = false;
  std::vector<double> txEdges;
  size_t nextEdge = 0;
  vgr::Outputs o;
  const double secs = 6;
  double prevNow = 0, skipUntil = 0;  // a host stall makes SampleClock jump; compare only in steady state
  int stalls = 0;
  while (true) {
    double wall = vgr::nowUs() - start;
    if (wall > secs * 1e6) break;
    if (i * dt > wall + 2000) {
      std::this_thread::sleep_for(std::chrono::microseconds(500));
      continue;
    }
    for (int k = 0; k < 64; k++, i++) {
      double now = clk.tick(dt);
      if (prevNow > 0 && std::fabs(now - prevNow - dt) > 5000) { stalls++; skipUntil = now + 1e6; }
      prevNow = now;
      if (tx.step(now, dt, 1000, true)) {
        float v[2] = {(float)f0(now), 1.f};
        tx.sample(now, 1000, v, 2, 1);
      }
      bool high = std::fmod((now - start) / 1e6, 0.25) < 0.125;  // a 4 Hz gate
      if (high != txHigh) { txEdges.push_back(now); txHigh = high; }
      float g[1] = {high ? 10.f : 0.f};
      tx.gates(now, g, 1);
      rx.process(now, (float)delayMs, false, o);
      if (now - start > 2.5e6 && now > skipUntil) {
        double want = f0(now - delayMs * 1000);  // same machine, so the clock offset is about 0
        worstV = std::fmax(worstV, std::fabs(o.mono[0] - want));
        compared++;
        bool rh = o.gates[0] > 5;
        if (rh != rxHigh) {
          rxEdges++;
          while (nextEdge < txEdges.size() && txEdges[nextEdge] + delayMs * 1000 < now - 5000) nextEdge++;
          if (nextEdge < txEdges.size()) {
            double err = std::fabs(now - (txEdges[nextEdge] + delayMs * 1000));
            worstGate = std::fmax(worstGate, err);
            if (err < 1000) { matchedEdges++; nextEdge++; }
          }
        }
        rxHigh = rh;
      } else {
        rxHigh = o.gates[0] > 5;
      }
    }
  }
  tx.stop();
  rx.stop();
  std::printf("e2e core: %d stalls skipped, %d compared, worst %.4f V, %d/%d gate edges within 1 ms (worst %.3f ms), tx %llu frames %llu pongs "
              "%llu reports lost %lld late %u, clock %.3f ms rtt %.3f ms\n",
              stalls, compared, worstV, matchedEdges, rxEdges, worstGate / 1000, (unsigned long long)tx.status.frames.load(),
              (unsigned long long)tx.status.pongs.load(), (unsigned long long)tx.status.reports.load(),
              (long long)tx.status.lost.load(), (unsigned)tx.status.late.load(), tx.status.offsetUs.load() / 1000,
              tx.status.rttUs.load() / 1000);
  CHECK(compared > 50000 && worstV < 0.03, "values arrive at the right time: worst %.4f V", worstV);
  CHECK(rxEdges >= 20 && matchedEdges == rxEdges, "gate edges at the right time: %d of %d", matchedEdges, rxEdges);
  CHECK(tx.status.pongs.load() > 5 && tx.status.reports.load() > 3 && tx.status.lost.load() == 0 && tx.status.late.load() == 0,
        "sender heard PONG and REPORT, no loss, nothing late");
  CHECK(tx.status.hasClock.load() && std::fabs(tx.status.offsetUs.load()) < 500, "clock offset about 0 on one machine");
}

int main(int argc, char** argv) {
  testSampling();
  testBatching();
  testRedundancy();
  testFormats();
  testMapChange();
  testGapAndDrift();
  testGates();
  testPong();
  testReport();
  testConfigRace();
  testEndToEndCore();
  if (argc > 2) {
    FILE* f = std::fopen(argv[1], "wb");
    for (const Bytes& b : allFrames) {
      uint8_t buf[70000];
      size_t n = vg_stream_wrap(buf, sizeof buf, b.data(), b.size());
      std::fwrite(buf, 1, n, f);
    }
    std::fclose(f);
    FILE* p = std::fopen(argv[2], "w");
    std::fprintf(p, "{\"offset\":%.17g,\"rtt\":%.17g,\"pongs\":[", finalOffset, finalRtt);
    for (size_t i = 0; i < pongLog.size(); i++)
      std::fprintf(p, "%s[%.17g,%.17g,%.17g,%.17g]", i ? "," : "", pongLog[i].t0, pongLog[i].t1, pongLog[i].t2, pongLog[i].t3);
    std::fprintf(p, "]}\n");
    std::fclose(p);
    std::printf("wrote %zu frames to %s\n", allFrames.size(), argv[1]);
  }
  std::printf("%d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
