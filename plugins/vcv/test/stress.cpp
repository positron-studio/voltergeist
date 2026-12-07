// Stress: valid frames well over 1,000 a second with bursts, a sustained mix of garbage, rapidly appearing streams,
// a flood that overfills the ring, while Cores (the module without Rack) are constructed and destroyed again and
// again, with audio and UI threads running. Built with ASan+UBSan or TSan; any report fails the run.
//   stress <seconds> [port]
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <thread>
#include <vector>

#include "core.hpp"

using namespace std::chrono;

static std::atomic<bool> g_run(true);
static int g_port = 19200;
static uint32_t g_host = 0x7f000001;

struct Rng {
  uint64_t s;
  explicit Rng(uint64_t seed) : s(seed * 0x9e3779b97f4a7c15ULL + 1) {}
  uint64_t next() { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return s; }
  uint32_t u(uint32_t n) { return n ? (uint32_t)(next() % n) : 0; }
  double d() { return (double)(next() >> 11) / 9007199254740992.0; }
};

struct Counter {
  std::atomic<uint64_t> sent{0}, errors{0};
};
static Counter g_valid, g_garbage, g_flood;

struct Sender {
  int fd;
  sockaddr_in to;
  Sender() {
    fd = socket(AF_INET, SOCK_DGRAM, 0);
    int big = 1 << 20;
    setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &big, sizeof big);
    std::memset(&to, 0, sizeof to);
    to.sin_family = AF_INET;
    to.sin_port = htons((uint16_t)g_port);
    to.sin_addr.s_addr = htonl(g_host);
  }
  ~Sender() { close(fd); }
  void send(const uint8_t* b, size_t n, Counter& c) {
    if (sendto(fd, b, n, 0, (sockaddr*)&to, sizeof to) == (long)n) c.sent++;
    else c.errors++;
  }
  void drainReplies() {  // PONGs and REPORTs come back; read and forget them
    uint8_t b[256];
    while (recv(fd, b, sizeof b, MSG_DONTWAIT) > 0) {}
  }
};

static double nowUs() { return (double)duration_cast<microseconds>(steady_clock::now().time_since_epoch()).count(); }

static const char* kMap8 =
    "{\"name\":\"stress\",\"kind\":\"samples\",\"rate\":4000,\"format\":\"f32\",\"channels\":["
    "{\"name\":\"a\",\"unit\":\"V\",\"min\":-5,\"max\":5,\"clamp\":[-4,4],\"slew\":1000},{\"name\":\"b\"},{\"name\":\"c\"},"
    "{\"name\":\"d\"},{\"name\":\"e\"},{\"name\":\"f\"},{\"name\":\"g\"},{\"name\":\"h\",\"unit\":\"V\"}]}";
static const char* kGateMap = "{\"name\":\"stress\",\"kind\":\"events\",\"channels\":[{\"name\":\"gate\"},{\"name\":\"hit\"}]}";

static size_t mapFrame(uint8_t* b, size_t cap, uint16_t stream, uint32_t seq, uint16_t id, const char* json) {
  vg_head h = {stream, seq, nowUs(), nullptr};
  return vg_encode_map(b, cap, &h, id, (const uint8_t*)json, std::strlen(json));
}
static size_t samples(uint8_t* b, size_t cap, uint16_t stream, uint16_t map, uint32_t seq, double clock, unsigned n,
                      unsigned k, unsigned r, float base) {
  std::vector<float> v(k * n);
  for (unsigned i = 0; i < k * n; i++) v[i] = base + 0.001f * (float)(i % 64);
  vg_head h = {stream, seq, clock, nullptr};
  vg_samples_in s;
  std::memset(&s, 0, sizeof s);
  s.map = map; s.channels = (uint8_t)n; s.format = VG_F32; s.count = (uint8_t)k; s.redundant = (uint8_t)r; s.f32 = v.data();
  return vg_encode_samples(b, cap, &h, &s);
}

// The well behaved sender: 8 channels at 4 kHz in frames of 4 (1,000 frames a second), events, MAP, CLOCK, PING,
// on two streams, plus a burst of 2,000 frames back to back every half second.
static void validSender() {
  Sender s;
  uint8_t b[2048];
  uint32_t seq[2] = {0, 0}, evSeq = 0, ping = 0;
  double t0 = nowUs(), nextBurst = t0 + 5e5;
  uint64_t i = 0;
  while (g_run.load()) {
    double now = nowUs();
    for (int st = 0; st < 2; st++) {
      size_t n = samples(b, sizeof b, (uint16_t)(100 + st), 1, seq[st], t0 + seq[st] * 250.0, 8, 4, 0, (float)std::sin(now / 1e5));
      seq[st] += 4;
      s.send(b, n, g_valid);
    }
    if (i % 100 == 0) {
      s.send(b, mapFrame(b, sizeof b, 100, seq[0], 1, kMap8), g_valid);
      s.send(b, mapFrame(b, sizeof b, 101, seq[1], 1, kMap8), g_valid);
      s.send(b, mapFrame(b, sizeof b, 102, evSeq, 1, kGateMap), g_valid);
      vg_head h = {0, (uint32_t)i, now, nullptr};
      s.send(b, vg_encode_clock(b, sizeof b, &h, 1000.0, 50.0), g_valid);
    }
    if (i % 10 == 0) {
      vg_event ev[2] = {{0, 0, VG_GATE, 0, (float)(i / 10 % 2)}, {100, 1, VG_TRIGGER, 0, 1.f}};
      vg_head h = {102, evSeq, now, nullptr};
      size_t n = vg_encode_events(b, sizeof b, &h, 1, 0, ev, 2);
      s.send(b, n, g_valid);
      s.send(b, n, g_valid);  // every EVENTS frame twice (PROTOCOL 4.2)
      evSeq += 2;
    }
    if (i % 50 == 0) {
      vg_head h = {100, ping++, now, nullptr};
      s.send(b, vg_encode_ping(b, sizeof b, &h), g_valid);
    }
    if (now >= nextBurst) {
      for (int k = 0; k < 2000; k++) {
        size_t n = samples(b, sizeof b, 100, 1, seq[0], t0 + seq[0] * 250.0, 8, 4, k % 2 ? 2 : 0, 0.5f);
        seq[0] += 4;
        s.send(b, n, g_valid);
      }
      nextBurst = now + 5e5;
    }
    s.drainReplies();
    i++;
    std::this_thread::sleep_for(microseconds(1000));
  }
}

// Garbage of every shape the brief names. Each loop picks one.
static void garbageSender(uint64_t seed) {
  Sender s;
  Rng r(seed);
  std::vector<uint8_t> big(65536);
  uint8_t* b = big.data();
  uint16_t liveStream = 1;
  uint32_t liveLeft = 0, liveSeq = 0;
  while (g_run.load()) {
    size_t n = 0;
    switch (r.u(10)) {
      case 0: {  // random bytes, random length 0 to 65,507 (the largest UDP payload over IPv4)
        n = r.u(8) == 0 ? r.u(65508) : r.u(64);
        for (size_t i = 0; i < n; i++) b[i] = (uint8_t)r.next();
        break;
      }
      case 1: {  // a valid frame, bit flipped
        n = r.u(2) ? samples(b, 65536, (uint16_t)r.u(65536), (uint16_t)r.u(3), r.u(1000), nowUs(), 1 + r.u(16), 1 + r.u(20), 0, 1.f)
                   : mapFrame(b, 65536, (uint16_t)r.u(10), 0, 1, kMap8);
        for (unsigned k = 0, f = 1 + r.u(8); k < f && n; k++) b[r.u((uint32_t)n)] ^= (uint8_t)(1u << r.u(8));
        break;
      }
      case 2: {  // a valid frame, cut short
        n = r.u(2) ? mapFrame(b, 65536, 3, 0, 1, kMap8) : samples(b, 65536, 3, 1, 0, nowUs(), 8, 30, 0, 1.f);
        n = r.u((uint32_t)n);
        break;
      }
      case 3: {  // frames claiming huge lengths
        vg_head h = {7, 0, nowUs(), nullptr};
        n = vg_encode_ping(b, 65536, &h);
        b[1] = (uint8_t)(r.u(2) ? VG_SAMPLES : VG_MAP);
        std::memset(b + 16, 0xff, 8);  // n 255, format bad or a 65,535 byte JSON
        b[17] = VG_F32;
        n = 16 + 8 + r.u(200);
        if (r.u(4) == 0) {  // or a whole valid frame far above the ring's slot size: n 255, k 63, f32
          n = samples(b, 65536, 7, 0, 0, nowUs(), 255, 63, 0, 0.f);
        }
        break;
      }
      case 4: {  // valid frames with wrong map ids, held then dropped stale
        n = samples(b, 65536, 100 + r.u(2), (uint16_t)(2 + r.u(60000)), r.u(100000), nowUs(), 8, 4, 0, 1.f);
        break;
      }
      case 5: {  // streams that appear and disappear: a new id every 40 frames, with its own map
        if (liveLeft == 0) {
          liveStream = (uint16_t)(1 + r.u(65535));
          liveLeft = 40;
          liveSeq = r.u(0xffffffffu);
          n = mapFrame(b, 65536, liveStream, liveSeq, (uint16_t)(1 + r.u(5)), r.u(2) ? kMap8 : kGateMap);
        } else {
          n = samples(b, 65536, liveStream, 0, liveSeq, nowUs() - r.u(100000), 1 + r.u(4), 1 + r.u(8), 0, 0.f);
          liveSeq += 8;
        }
        liveLeft--;
        break;
      }
      case 6: {  // a valid head, any type, random body
        n = 16 + r.u(300);
        for (size_t i = 0; i < n; i++) b[i] = (uint8_t)r.next();
        b[0] = (uint8_t)(0x10 | (r.u(16) & 7));
        std::memset(b + 8, 0, 8);
        break;
      }
      case 7: {  // CLOCK with absurd offsets, seq jumps, clocks far away
        vg_head h = {(uint16_t)r.u(3), r.u(0xffffffffu), r.u(2) ? 1e300 : -1e300, nullptr};
        double off = r.u(3) == 0 ? 1e308 : r.u(2) ? -1e15 : r.d() * 1e7;
        n = vg_encode_clock(b, 65536, &h, off, 1);
        if (r.u(2)) n = samples(b, 65536, 100, 1, r.u(0xffffffffu), (r.u(2) ? 1e300 : -1e300), 8, 4, 0, 1e30f);
        break;
      }
      case 8: {  // PINGs from anywhere, REPORT and HELLO and MIDI the module ignores
        vg_head h = {(uint16_t)r.u(65536), r.u(1000), nowUs(), nullptr};
        n = r.u(2) ? vg_encode_ping(b, 65536, &h) : vg_encode_hello(b, 65536, &h, 1, (const uint8_t*)"x", 1);
        break;
      }
      default: {  // valid frames of the real streams, out of order and repeated
        n = samples(b, 65536, 100, 1, r.u(4000) * 4, nowUs(), 8, 4, r.u(3), 2.f);
        break;
      }
    }
    if (n <= 65507) s.send(b, n, g_garbage);
    if (r.u(64) == 0) s.drainReplies();
    if (r.u(4) == 0) std::this_thread::sleep_for(microseconds(100));
  }
}

// A flood: valid frames as fast as the socket takes them, in pulses, to overfill the ring while the engine stalls.
static void floodSender() {
  Sender s;
  uint8_t b[512];
  uint32_t seq = 0;
  while (g_run.load()) {
    for (int k = 0; k < 20000 && g_run.load(); k++) {
      size_t n = samples(b, sizeof b, 200, 0, seq, nowUs(), 4, 4, 0, 0.f);
      seq += 4;
      s.send(b, n, g_flood);
    }
    s.drainReplies();
    std::this_thread::sleep_for(milliseconds(200));
  }
}

struct Totals {
  uint64_t cores = 0, datagrams = 0, rejected = 0, skipped = 0, ringDrops = 0, oversize = 0, pongs = 0, reports = 0,
           handled = 0, steps = 0, snapshots = 0, stalls = 0;
};

// One module lifetime: construct, start, run audio and UI threads for a while, stop them, destroy.
static void lifetime(Rng& r, Totals& t) {
  vgr::Core* core = new vgr::Core();
  core->settings.port.store(g_port);
  core->settings.mode.store(r.u(2) ? VG_MODE_INTERPOLATE : VG_MODE_HOLD);
  core->start();
  std::atomic<bool> live(true);
  std::atomic<uint64_t> steps(0), snaps(0), stalls(0);
  uint64_t seedA = r.next(), seedU = r.next();
  std::thread audio([&] {  // 48 kHz in blocks of 64, with a stall now and then (patch load, a busy engine)
    Rng ar(seedA);
    vgr::SampleClock clk;
    vgr::Outputs o;
    double next = nowUs();
    while (live.load()) {
      for (int i = 0; i < 64; i++) {
        bool step = ar.u(20000) == 0;
        if (step) steps++;
        core->process(clk.tick(1e6 / 48000.0), 10.f + (float)ar.u(190), step, o);
      }
      next += 64 * 1e6 / 48000.0;
      if (ar.u(300) == 0) { stalls++; std::this_thread::sleep_for(milliseconds(30 + ar.u(70))); next = nowUs(); }
      double wait = next - nowUs();
      if (wait > 0) std::this_thread::sleep_for(microseconds((long)wait));
      else if (wait < -1e5) next = nowUs();
    }
  });
  std::thread ui([&] {  // the UI: snapshots, the menu's settings, receiver limits
    Rng ur(seedU);
    vgr::Snapshot s;
    while (live.load()) {
      if (core->latest(s)) snaps++;
      switch (ur.u(8)) {
        case 0: core->settings.mode.store(ur.u(2) ? VG_MODE_INTERPOLATE : VG_MODE_HOLD); break;
        case 1: core->settings.range.store((int)ur.u(3)); break;
        case 2: core->settings.route[ur.u(8)].store((int)ur.u(16)); break;
        case 3: {
          static const char* texts[] = {"0..1", "-5..5@100", "@0.5", "", "bad", "1..0"};
          vgr::UserLimit& u = core->settings.limit[ur.u(16)];
          int hc; float lo, hi, sl;
          bool ok = vgr::parseLimit(texts[ur.u(6)], &hc, &lo, &hi, &sl);
          u.hasClamp.store(hc); u.lo.store(lo); u.hi.store(hi); u.slew.store(sl); u.on.store(ok);
          core->settings.limitVersion.fetch_add(1, std::memory_order_release);
          break;
        }
        case 4: core->settings.eventLateMs.store((int)ur.u(50)); break;
        default: break;
      }
      std::this_thread::sleep_for(milliseconds(16));
    }
  });
  std::this_thread::sleep_for(milliseconds(100 + r.u(1400)));
  live.store(false);
  audio.join();
  ui.join();
  // As Rack: the engine stops calling process, onRemove stops the thread, then the module is deleted.
  // Every other lifetime skips stop() and leaves it to the destructor, with datagrams still arriving.
  if (r.u(2)) core->stop();
  t.cores++;
  t.datagrams += core->net.datagrams.load();
  t.rejected += core->net.rejected.load();
  t.skipped += core->net.skipped.load();
  t.ringDrops += core->net.ringDrops.load();
  t.oversize += core->net.oversize.load();
  t.pongs += core->net.pongs.load();
  t.reports += core->net.reports.load();
  t.handled += core->handled();
  t.steps += steps.load();
  t.snapshots += snaps.load();
  t.stalls += stalls.load();
  delete core;
}

int main(int argc, char** argv) {
  // stress send <ipv4> <port> <seconds>: only the senders, at a module running elsewhere (Rack headless).
  if (argc > 4 && std::strcmp(argv[1], "send") == 0) {
    in_addr a;
    inet_pton(AF_INET, argv[2], &a);
    g_host = ntohl(a.s_addr);
    g_port = std::atoi(argv[3]);
    std::thread v(validSender), g1(garbageSender, 1), f(floodSender);
    std::this_thread::sleep_for(milliseconds((long)(std::atof(argv[4]) * 1000)));
    g_run.store(false);
    v.join(); g1.join(); f.join();
    std::printf("sent: valid %llu, garbage %llu, flood %llu, errors %llu\n", (unsigned long long)g_valid.sent.load(),
                (unsigned long long)g_garbage.sent.load(), (unsigned long long)g_flood.sent.load(),
                (unsigned long long)(g_valid.errors.load() + g_garbage.errors.load() + g_flood.errors.load()));
    return 0;
  }
  double seconds = argc > 1 ? std::atof(argv[1]) : 30;
  if (argc > 2) g_port = std::atoi(argv[2]);
  // Senders start before the first module exists, and keep going between lifetimes.
  std::thread v(validSender), g1(garbageSender, 1), g2(garbageSender, 2), f(floodSender);
  std::this_thread::sleep_for(milliseconds(300));
  Rng r(42);
  Totals t;
  double start = nowUs(), lastPrint = start;
  while (nowUs() - start < seconds * 1e6) {
    lifetime(r, t);
    std::this_thread::sleep_for(milliseconds(r.u(20)));  // a gap with no module: frames hit a closed port
    if (nowUs() - lastPrint > 30e6) {
      lastPrint = nowUs();
      std::printf("  %.0f s: %llu cores, %llu datagrams\n", (lastPrint - start) / 1e6, (unsigned long long)t.cores,
                  (unsigned long long)t.datagrams);
      std::fflush(stdout);
    }
  }
  g_run.store(false);
  v.join(); g1.join(); g2.join(); f.join();
  double el = (nowUs() - start) / 1e6;
  std::printf("stress: %.0f s, %llu module lifetimes (constructed, started, destroyed)\n", el, (unsigned long long)t.cores);
  std::printf("sent: valid %llu (%.0f a second), garbage %llu, flood %llu, send errors %llu\n",
              (unsigned long long)g_valid.sent.load(), g_valid.sent.load() / el, (unsigned long long)g_garbage.sent.load(),
              (unsigned long long)g_flood.sent.load(),
              (unsigned long long)(g_valid.errors.load() + g_garbage.errors.load() + g_flood.errors.load()));
  std::printf("module: datagrams %llu, rejected %llu, skipped %llu, oversize %llu, ring drops %llu, handled by audio %llu\n",
              (unsigned long long)t.datagrams, (unsigned long long)t.rejected, (unsigned long long)t.skipped,
              (unsigned long long)t.oversize, (unsigned long long)t.ringDrops, (unsigned long long)t.handled);
  std::printf("module: pongs %llu, reports %llu, stream steps %llu, snapshots %llu, engine stalls %llu\n",
              (unsigned long long)t.pongs, (unsigned long long)t.reports, (unsigned long long)t.steps,
              (unsigned long long)t.snapshots, (unsigned long long)t.stalls);
  bool ok = t.cores > 0 && t.handled > 0 && t.rejected > 0 && t.ringDrops > 0 && t.pongs > 0 && t.reports > 0;
  std::printf("%s\n", ok ? "STRESS OK" : "STRESS INCOMPLETE: some path was never exercised");
  return ok ? 0 : 1;
}
