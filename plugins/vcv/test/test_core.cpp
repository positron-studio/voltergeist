// Unit tests of the module's logic without Rack: the SPSC ring under two threads, the frame to output path
// (playout timing, events, limits, volts, loss), the repository's vectors through the receiver, PONG and REPORT.
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

#include "core.hpp"
#include "vectors.h"

static int checks = 0, failures = 0;
#define CHECK(cond, ...)                                  \
  do {                                                    \
    checks++;                                             \
    if (!(cond)) {                                        \
      failures++;                                         \
      std::printf("FAIL %s:%d: ", __FILE__, __LINE__);    \
      std::printf(__VA_ARGS__);                           \
      std::printf("\n");                                  \
    }                                                     \
  } while (0)

static const double OFF = 5e6;     // receiver clock minus sender clock, set by CLOCK
static const double DELAY = 40000; // the knob's default

// ---- frame builders on the C core's encoders

static std::vector<uint8_t> mapFrame(uint16_t stream, uint32_t seq, uint16_t id, const char* json) {
  std::vector<uint8_t> b(4096);
  vg_head h = {stream, seq, 0, nullptr};
  size_t n = vg_encode_map(b.data(), b.size(), &h, id, (const uint8_t*)json, std::strlen(json));
  b.resize(n);
  return b;
}
static std::vector<uint8_t> clockFrame(double offset) {
  std::vector<uint8_t> b(64);
  vg_head h = {0, 0, 0, nullptr};
  b.resize(vg_encode_clock(b.data(), b.size(), &h, offset, 100));
  return b;
}
static std::vector<uint8_t> samplesFrame(uint16_t stream, uint16_t map, uint32_t seq, double clock, unsigned n,
                                         unsigned k, const float* values, unsigned redundant = 0) {
  std::vector<uint8_t> b(4096);
  vg_head h = {stream, seq, clock, nullptr};
  vg_samples_in s;
  std::memset(&s, 0, sizeof s);
  s.map = map; s.channels = (uint8_t)n; s.format = VG_F32; s.count = (uint8_t)k; s.redundant = (uint8_t)redundant;
  s.f32 = values;
  b.resize(vg_encode_samples(b.data(), b.size(), &h, &s));
  return b;
}
static std::vector<uint8_t> eventsFrame(uint16_t stream, uint16_t map, uint32_t seq, double clock, const vg_event* ev, size_t n) {
  std::vector<uint8_t> b(1024);
  vg_head h = {stream, seq, clock, nullptr};
  b.resize(vg_encode_events(b.data(), b.size(), &h, map, 0, ev, n));
  return b;
}

static void inject(vgr::Core& c, const std::vector<uint8_t>& f, double arrival) {
  bool ok = c.inject(f.data(), f.size(), arrival);
  CHECK(ok && !f.empty(), "inject");
}
// Drains the ring at a time before anything is due.
static void drain(vgr::Core& c, double now) {
  vgr::Outputs o;
  for (int i = 0; i < 200; i++) c.process(now, (float)(DELAY / 1000), false, o);
}

// A ramp stream: sample i at sender time 1e6 + 1000 i, ch0 = 0.01 i (V), ch1 = i (unit %, 0..100).
static void ramp(vgr::Core& c, uint16_t stream, uint32_t from, uint32_t to, double transit, uint32_t skipFrom = 1,
                 uint32_t skipTo = 0) {
  for (uint32_t s = from; s < to; s += 10) {
    if (s >= skipFrom && s < skipTo) continue;
    float v[20];
    for (int i = 0; i < 10; i++) { v[2 * i] = 0.01f * (float)(s + i); v[2 * i + 1] = (float)(s + i); }
    double clock = 1e6 + 1000.0 * s;
    inject(c, samplesFrame(stream, 1, s, clock, 2, 10, v), clock + 9000 + OFF + transit);
  }
}
static const char* kRampMap =
    "{\"name\":\"desk\",\"kind\":\"samples\",\"rate\":1000,\"format\":\"f32\",\"channels\":["
    "{\"name\":\"pitch\",\"unit\":\"V\",\"min\":-5,\"max\":5},{\"name\":\"cutoff\",\"unit\":\"%\",\"min\":0,\"max\":100}]}";

// ---- 1. the ring

static void testRing() {
  typedef vgr::SpscRing<uint64_t, 1024> R;
  R* r = new R();
  // Capacity exactly: 1024 in, the 1025th refused.
  int ok = 0;
  for (int i = 0; i < 1024; i++) ok += r->push((uint64_t)i);
  CHECK(ok == 1024 && !r->push(9999), "fills to exactly its capacity");
  uint64_t v;
  for (int i = 0; i < 1024; i++) { r->pop(v); CHECK(v == (uint64_t)i, "fifo order"); if (v != (uint64_t)i) break; }
  CHECK(!r->pop(v), "empty after draining");

  // Two threads, the producer waits when full: every item arrives, once, in order.
  const uint64_t N = 5000000;
  uint64_t bad = 0, got = 0;
  std::thread prod([&] { for (uint64_t i = 0; i < N; i++) while (!r->push(i)) std::this_thread::yield(); });
  while (got < N) {
    if (r->pop(v)) { if (v != got) bad++; got++; }
  }
  prod.join();
  CHECK(bad == 0 && got == N, "5M items through two threads, %llu out of order", (unsigned long long)bad);

  // Producer never waits (as the network thread): drops are counted, nothing else is lost or reordered.
  uint64_t drops = 0, recv = 0, last = 0, disorder = 0;
  std::atomic<bool> done(false);
  std::thread p2([&] {
    for (uint64_t i = 1; i <= N; i++) if (!r->push(i)) drops++;
    done.store(true);
  });
  for (;;) {
    if (r->pop(v)) {
      if (v <= last) disorder++;
      last = v;
      recv++;
      for (volatile int k = 0; k < 20; k++) {}  // a slow consumer
    } else if (done.load()) {
      if (!r->pop(v)) break;
      if (v <= last) disorder++;
      last = v; recv++;
    }
  }
  p2.join();
  CHECK(recv + drops == N && drops > 0 && disorder == 0, "drop newest: received %llu + dropped %llu == %llu, disorder %llu",
        (unsigned long long)recv, (unsigned long long)drops, (unsigned long long)N, (unsigned long long)disorder);
  std::printf("ring: 5M in order; drop mode received %llu, dropped %llu\n", (unsigned long long)recv, (unsigned long long)drops);
  delete r;
}

// ---- 2. playout timing, events, volts

static void testPlayout() {
  vgr::Core c;
  inject(c, mapFrame(7, 0, 1, kRampMap), OFF + 1e6);
  inject(c, clockFrame(OFF), OFF + 1e6);
  ramp(c, 7, 0, 200, 2000);
  drain(c, OFF + 1e6);
  vgr::Outputs o;
  int bad = 0;
  double worst = 0;
  // Sender time T plays at receiver time T + OFF + DELAY; between samples the value is linear.
  for (double T = 1e6 + 5000; T < 1e6 + 190000; T += 250) {
    c.process(T + OFF + DELAY, 40, false, o);
    double x = (T - 1e6) / 1000.0, want0 = 0.01 * x, want1 = std::fmin(12.0, x / 100.0 * 10.0);  // outputs clamp at 12 V
    double e = std::fmax(std::fabs(o.poly[0] - want0), std::fabs(o.poly[1] - want1));
    worst = std::fmax(worst, e);
    if (e > 1e-3 || o.mono[0] != o.poly[0] || o.mono[1] != o.poly[1] || o.polyN != 2) bad++;
  }
  CHECK(bad == 0, "ramp played on time: %d wrong, worst error %g V", bad, worst);
  CHECK(o.clockSet, "clock from CLOCK");
  std::printf("playout: ramp on time, worst error %.2g V\n", worst);

  // The volts setting: 0..100 % read as +-5 V puts 50 % at 0 V.
  c.settings.range.store(vgr::RANGE_PM5);
  c.process(1e6 + 50000 + OFF + DELAY + 200000, 40, false, o);  // past the end: holds sample 199
  CHECK(std::fabs(o.poly[1] - 12.0) < 1e-3, "+-5 V range, 199 %% clamps at 12 V: %f", o.poly[1]);
  CHECK(std::fabs(o.poly[0] - 1.99) < 1e-4, "unit V passes as volts: %f", o.poly[0]);

  // The delay knob moves the playout: at 100 ms the same receiver time plays 60 ms earlier sender time.
  vgr::Core d;
  inject(d, mapFrame(7, 0, 1, kRampMap), OFF + 1e6);
  inject(d, clockFrame(OFF), OFF + 1e6);
  ramp(d, 7, 0, 200, 2000);
  drain(d, OFF + 1e6);
  d.settings.range.store(vgr::RANGE_PM5);
  d.process(1e6 + 150000 + OFF + 100000, 100, false, o);
  CHECK(std::fabs(o.poly[0] - 1.5) < 1e-3, "delay 100 ms: %f", o.poly[0]);
  CHECK(std::fabs(o.poly[1] - 10.0) < 1e-3, "+-5 V range: 150 %% of 0..100 is 10 V: %f", o.poly[1]);
}

static void testEvents() {
  vgr::Core c;
  inject(c, mapFrame(9, 0, 1, "{\"name\":\"desk\",\"kind\":\"events\",\"channels\":[{\"name\":\"gate\"},{\"name\":\"hit\"}]}"), OFF + 1e6);
  inject(c, clockFrame(OFF), OFF + 1e6);
  vg_event ev[3] = {{0, 0, VG_GATE, 0, 1.f}, {5000, 1, VG_TRIGGER, 0, 1.f}, {20000, 0, VG_GATE, 0, 0.f}};
  inject(c, eventsFrame(9, 1, 0, 1.1e6, ev, 3), 1.1e6 + OFF + 1000);
  drain(c, 1.1e6 + OFF + 1000);
  vgr::Outputs o;
  double at = 1.1e6 + OFF + DELAY;  // the gate's receiver time
  c.process(at - 21, 40, false, o);
  CHECK(o.gates[0] == 0 && o.gatesN == 2, "gate off before its time (%d channels)", o.gatesN);
  c.process(at, 40, false, o);
  CHECK(o.gates[0] == 10, "gate on at its time");
  c.process(at + 4979, 40, false, o);
  CHECK(o.gates[1] == 0, "trigger not yet");
  c.process(at + 5000, 40, false, o);
  CHECK(o.gates[1] == 10, "trigger fires");
  c.process(at + 5900, 40, false, o);
  CHECK(o.gates[1] == 10, "trigger still high at 0.9 ms");
  c.process(at + 6100, 40, false, o);
  CHECK(o.gates[1] == 0, "trigger low after 1 ms");
  c.process(at + 19979, 40, false, o);
  CHECK(o.gates[0] == 10, "gate still on");
  c.process(at + 20000, 40, false, o);
  CHECK(o.gates[0] == 0, "gate off at its time");

  // An event 5 ms late still fires (late fired); one 30 ms late is dropped (late), PROTOCOL 6.
  vg_event g1 = {0, 0, VG_GATE, 0, 1.f};
  inject(c, eventsFrame(9, 1, 3, 1.3e6, &g1, 1), 1.3e6 + OFF + DELAY + 5000);
  vg_event g2 = {0, 0, VG_GATE, 0, 0.f};
  inject(c, eventsFrame(9, 1, 4, 1.4e6, &g2, 1), 1.4e6 + OFF + DELAY + 30000);
  c.process(1.3e6 + OFF + DELAY + 5000, 40, false, o);
  c.process(1.3e6 + OFF + DELAY + 5000, 40, false, o);
  CHECK(o.gates[0] == 10, "5 ms late gate fired");
  c.process(1.4e6 + OFF + DELAY + 31000, 40, false, o);
  CHECK(o.gates[0] == 10, "30 ms late gate off dropped");
}

// ---- 3. limits

static void testLimits() {
  vgr::Core c;
  const char* map =
      "{\"name\":\"lim\",\"kind\":\"samples\",\"rate\":1000,\"format\":\"f32\",\"channels\":["
      "{\"name\":\"a\",\"unit\":\"V\",\"clamp\":[0,0.2]},{\"name\":\"b\",\"unit\":\"V\"}]}";
  inject(c, mapFrame(5, 0, 1, map), OFF + 1e6);
  inject(c, clockFrame(OFF), OFF + 1e6);
  // A step from 0 to 1 V at sample 100, on both channels.
  for (uint32_t s = 0; s < 400; s += 10) {
    float v[20];
    for (int i = 0; i < 10; i++) v[2 * i] = v[2 * i + 1] = (s + i) < 100 ? 0.f : 1.f;
    double clock = 1e6 + 1000.0 * s;
    inject(c, samplesFrame(5, 1, s, clock, 2, 10, v), clock + 9000 + OFF + 1000);
  }
  drain(c, OFF + 1e6);
  vgr::Outputs o;
  double t0 = 1e6 + OFF + DELAY;
  // The map's clamp holds channel a at 0.2; channel b steps.
  c.process(t0 + 150000, 40, false, o);
  CHECK(std::fabs(o.poly[0] - 0.2) < 1e-6 && std::fabs(o.poly[1] - 1) < 1e-6, "map clamp: a %f b %f", o.poly[0], o.poly[1]);
  // A receiver limit wins over the map's: a to 0..0.8, b slewed at 10 V/s from where it is.
  int hc; float lo, hi, sl;
  vgr::parseLimit("0..0.8", &hc, &lo, &hi, &sl);
  c.settings.limit[0].hasClamp = hc; c.settings.limit[0].lo = lo; c.settings.limit[0].hi = hi; c.settings.limit[0].slew = sl;
  c.settings.limit[0].on = 1;
  CHECK(vgr::parseLimit("@10", &hc, &lo, &hi, &sl) && !hc && sl == 10, "parse @10");
  CHECK(!vgr::parseLimit("2..1", &hc, &lo, &hi, &sl) && !vgr::parseLimit("x", &hc, &lo, &hi, &sl), "parse rejects");
  c.settings.limit[1].hasClamp = 0; c.settings.limit[1].slew = 10; c.settings.limit[1].on = 1;
  c.settings.limitVersion.fetch_add(1);
  c.process(t0 + 160000, 40, false, o);
  CHECK(std::fabs(o.poly[0] - 0.8) < 1e-6, "receiver clamp wins: %f", o.poly[0]);
  CHECK(std::fabs(o.poly[1] - 1) < 1e-6, "slew keeps the last output, no step: %f", o.poly[1]);
  // Now a fresh stream steps 0 to 1 under a 10 V/s slew: 50 ms later it is at 0.5.
  vgr::Core d;
  inject(d, mapFrame(5, 0, 1, map), OFF + 1e6);
  inject(d, clockFrame(OFF), OFF + 1e6);
  for (uint32_t s = 0; s < 400; s += 10) {
    float v[20];
    for (int i = 0; i < 10; i++) v[2 * i] = v[2 * i + 1] = (s + i) < 100 ? 0.f : 1.f;
    double clock = 1e6 + 1000.0 * s;
    inject(d, samplesFrame(5, 1, s, clock, 2, 10, v), clock + 9000 + OFF + 1000);
  }
  d.settings.limit[1].slew = 10; d.settings.limit[1].on = 1; d.settings.limitVersion.fetch_add(1);
  drain(d, OFF + 1e6);
  for (double t = t0 + 50000; t <= t0 + 150000; t += 100) d.process(t, 40, false, o);
  CHECK(std::fabs(o.poly[1] - 0.5) < 0.01, "10 V/s slew: 0.5 V after 50 ms, got %f", o.poly[1]);
}

// ---- 4. loss: hold or interpolate, and a frame held until its map

static void testLoss() {
  for (int mode = 0; mode < 2; mode++) {
    vgr::Core c;
    c.settings.mode.store(mode ? VG_MODE_INTERPOLATE : VG_MODE_HOLD);
    inject(c, mapFrame(7, 0, 1, kRampMap), OFF + 1e6);
    inject(c, clockFrame(OFF), OFF + 1e6);
    ramp(c, 7, 0, 100, 2000, 40, 60);  // samples 40..59 lost
    drain(c, OFF + 1e6);
    vgr::Outputs o;
    for (double T = 1e6 + 30000; T <= 1e6 + 50000; T += 500) c.process(T + OFF + DELAY, 40, false, o);
    double want = mode ? 0.01 * 50 : 0.39;  // at sample time 50: hold 39, or the line from 39 to 60
    CHECK(std::fabs(o.poly[0] - want) < 1e-3, "%s over a gap: %f, want %f", mode ? "interpolate" : "hold", o.poly[0], want);
    vgr::Snapshot sn;
    CHECK(c.latest(sn) && sn.lost == 20 && sn.index == 0 && std::strcmp(sn.name, "desk") == 0 && std::strcmp(sn.chan[1], "cutoff") == 0,
          "snapshot: lost %lld, name %s, channel 2 %s", (long long)sn.lost, sn.name, sn.chan[1]);
  }
  vgr::Core c;
  ramp(c, 7, 0, 50, 2000);  // frames before their map are held (PROTOCOL 4.1)
  inject(c, clockFrame(OFF), OFF + 1e6);
  vgr::Outputs o;
  drain(c, OFF + 1e6);
  c.process(1e6 + 20000 + OFF + DELAY, 40, false, o);
  CHECK(o.poly[0] == 0 && o.polyN == 1, "nothing plays without its map");
  inject(c, mapFrame(7, 50, 1, kRampMap), OFF + 1e6 + 20000);
  drain(c, 1e6 + 20000 + OFF + DELAY);
  c.process(1e6 + 30000 + OFF + DELAY, 40, false, o);
  CHECK(std::fabs(o.poly[0] - 0.30) < 1e-3, "held frames play once the map arrives: %f", o.poly[0]);
}

// ---- 5. every vector of the repository through the receiver: valid ones apply, rejects never do

static void testVectors() {
  vgr::Core c;
  uint64_t before = c.handled();
  for (int i = 0; i < TV_REJECT; i++) c.inject(tv_reject_list[i].bytes, tv_reject_list[i].len, OFF);
  for (int i = 0; i < TV_SKIP; i++) c.inject(tv_skip_list[i].bytes, tv_skip_list[i].len, OFF);
  for (int i = 0; i < TV_VALID; i++)
    if (tv_valid_list[i].len <= vgr::kPacketMax) c.inject(tv_valid_list[i].bytes, tv_valid_list[i].len, OFF);
  drain(c, OFF);
  CHECK(c.handled() - before >= (uint64_t)(TV_REJECT + TV_SKIP), "all vectors handled: %llu", (unsigned long long)(c.handled() - before));
  std::printf("vectors: %d valid, %d reject, %d skip through the receiver\n", TV_VALID, TV_REJECT, TV_SKIP);
}

// ---- 6. PONG and REPORT over a real socket

static void testNetwork() {
  vgr::Core c;
  int port = 19100;
  c.settings.port.store(port);
  c.start();
  for (int i = 0; i < 200 && c.net.boundPort.load() != port; i++) std::this_thread::sleep_for(std::chrono::milliseconds(5));
  CHECK(c.net.boundPort.load() == port, "bound %d", c.net.boundPort.load());
  std::atomic<bool> run(true);
  std::thread audio([&] {  // an audio thread, as Rack's engine would run it
    vgr::Outputs o;
    while (run.load()) {
      for (int i = 0; i < 48; i++) c.process(vgr::nowUs(), 40, false, o);
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
  });
  int s = socket(AF_INET, SOCK_DGRAM, 0);
  sockaddr_in to;
  std::memset(&to, 0, sizeof to);
  to.sin_family = AF_INET; to.sin_port = htons(port); to.sin_addr.s_addr = htonl(0x7f000001);
  timeval tv = {0, 200000};
  setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
  uint8_t b[256];
  vg_head h = {77, 1234, 42.0, nullptr};
  size_t n = vg_encode_ping(b, sizeof b, &h);
  double sent = vgr::nowUs();
  sendto(s, b, n, 0, (sockaddr*)&to, sizeof to);
  bool pong = false, report = false;
  // Data from this socket, so REPORTs come back to it.
  std::vector<uint8_t> m = mapFrame(33, 0, 1, kRampMap);
  sendto(s, m.data(), m.size(), 0, (sockaddr*)&to, sizeof to);
  for (int k = 0; k < 30; k++) {
    float v[20] = {0};
    std::vector<uint8_t> f = samplesFrame(33, 1, 10 * k, 1e6 + 10000.0 * k, 2, 10, v);
    sendto(s, f.data(), f.size(), 0, (sockaddr*)&to, sizeof to);
  }
  double until = vgr::nowUs() + 3e6;
  while (vgr::nowUs() < until && !(pong && report)) {
    long r = recv(s, b, sizeof b, 0);
    if (r <= 0) continue;
    vg_frame f;
    if (vg_decode(b, (size_t)r, &f) != VG_OK) continue;
    if (f.type == VG_PONG) {
      pong = true;
      CHECK(f.stream == 77 && f.seq == 1234 && f.u.pong.t0 == 42.0, "PONG copies stream, seq and t0");
      CHECK(f.u.pong.t1 >= sent && f.u.pong.t1 <= f.clock && f.clock - f.u.pong.t1 < 1e5, "PONG t1 %f t2 %f", f.u.pong.t1, f.clock);
    } else if (f.type == VG_REPORT && f.stream == 33) {
      report = true;
      CHECK(f.u.report.highest == 299 && f.u.report.lost == 0, "REPORT highest %u lost %d", f.u.report.highest, f.u.report.lost);
    }
  }
  CHECK(pong, "PONG answered");
  CHECK(report, "REPORT sent back to the sender");
  close(s);
  run.store(false);
  audio.join();
  c.stop();
  CHECK(!c.running(), "stopped");
  std::printf("network: PONG %s, REPORT %s, pongs %llu, reports %llu\n", pong ? "yes" : "no", report ? "yes" : "no",
              (unsigned long long)c.net.pongs.load(), (unsigned long long)c.net.reports.load());
}

int main() {
  testRing();
  testPlayout();
  testEvents();
  testLimits();
  testLoss();
  testVectors();
  testNetwork();
  std::printf("%d checks, %d failed\n", checks, failures);
  return failures ? 1 : 0;
}
