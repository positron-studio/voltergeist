// Stress of the sender under the sanitizers: four module slots each create, start, run, reconfigure, stop and
// destroy Senders at 4 kHz with 16 channels and 16 toggling gates, aimed at a live receiver Core, a closed port, a
// black hole and a name that does not resolve, while garbage and forged PONGs and REPORTs hit their sockets.
// stress_tx <seconds> <receiver port>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <thread>
#include <vector>

#include "core.hpp"
#include "sender.hpp"

static std::atomic<bool> done{false};
static const int kSlots = 4;
static std::atomic<int> livePort[kSlots], liveStream[kSlots];
static std::atomic<uint64_t> created{0}, restarts{0}, frames{0}, pongs{0}, reports{0}, drops{0}, configs{0}, garbage{0};

static double wall() { return vgr::nowUs(); }

static void slot(int id, int rxPort, unsigned seed) {
  std::mt19937 rng(seed);
  auto pick = [&](int n) { return (int)(rng() % (unsigned)n); };
  while (!done.load()) {
    vgr::Sender* s = new vgr::Sender;
    created++;
    vgr::TxConfig c;
    auto aim = [&]() {
      switch (pick(5)) {
        case 0: case 1: std::snprintf(c.host, vgr::kHostLen, "127.0.0.1"); c.port = rxPort; break;
        case 2: std::snprintf(c.host, vgr::kHostLen, "127.0.0.1"); c.port = 9; break;  // closed
        case 3: std::snprintf(c.host, vgr::kHostLen, "10.255.255.1"); c.port = 9100; break;  // nobody answers
        default: std::snprintf(c.host, vgr::kHostLen, "nonexistent.invalid"); c.port = 9100; break;
      }
      c.batch = 1 + pick(20);
      c.redundant = pick(2);
      c.format = pick(2) ? VG_F32 : VG_I16;
      std::snprintf(c.name, vgr::kNameLen, "s%d-%d", id, pick(1000));
    };
    aim();
    s->setConfig(c);
    s->start();
    double dt = 1e6 / 48000, now = wall(), until = now + 200000 + pick(2800000);
    int rate = vgr::kTxRates[pick(5) == 0 ? pick(5) : 4];
    float v[16], g[16];
    bool burst = false;
    long i = 0;
    double start = now;
    while (!done.load() && now < until) {
      for (int k = 0; k < 48; k++, i++) {
        now += dt;
        bool on = (i / 20000) % 7 != 6;  // off now and then
        if (s->step(now, dt, rate, on)) {
          for (int ch = 0; ch < 16; ch++) v[ch] = (float)(5 * std::sin(i * 0.001 * (ch + 1)));
          if (pick(100000) == 0) v[pick(16)] = NAN;
          s->sample(now, rate, v, 1 + (int)((i / 30000) % 16), 16);
        }
        if (on) {
          for (int ch = 0; ch < 16; ch++) g[ch] = ((i >> (6 + ch % 8)) & 1) ? 10.f : 0.f;
          s->gates(now, g, (int)(16 - (i / 50000) % 16));
        }
      }
      if (i % 4800 == 0) {
        livePort[id].store(s->status.localPort.load());
        liveStream[id].store(s->status.streamId.load());
      }
      if (pick(400) == 0) {  // the UI changes a setting
        aim();
        s->setConfig(c);
        configs++;
      }
      if (pick(3000) == 0) {  // removed and added again
        s->stop();
        s->start();
        restarts++;
      }
      if (pick(2000) == 0) burst = !burst;
      if (!burst) {  // paced like an engine; a burst runs ahead and fills the ring
        double ahead = (now - start) - (wall() - start);
        if (ahead > 2000) std::this_thread::sleep_for(std::chrono::microseconds((long)ahead - 1000));
      }
    }
    livePort[id].store(0);
    if (pick(2)) s->stop();  // otherwise the destructor stops it
    frames += s->status.frames.load();
    pongs += s->status.pongs.load();
    reports += s->status.reports.load();
    drops += s->ringDrops.load();
    delete s;
  }
}

static void attacker(unsigned seed) {
  std::mt19937 rng(seed);
  int fd = socket(AF_INET, SOCK_DGRAM, 0);
  std::vector<uint8_t> buf(70000);
  while (!done.load()) {
    int id = (int)(rng() % kSlots), port = livePort[id].load();
    if (port <= 0) { std::this_thread::sleep_for(std::chrono::milliseconds(1)); continue; }
    sockaddr_in a;
    std::memset(&a, 0, sizeof a);
    a.sin_family = AF_INET;
    a.sin_port = htons((uint16_t)port);
    a.sin_addr.s_addr = htonl(0x7f000001);
    size_t n = 0;
    uint16_t sid = (uint16_t)liveStream[id].load();
    vg_head h = {sid, (uint32_t)(rng() % 64), (double)(rng() % 1000000000) * 1.0, nullptr};
    switch (rng() % 8) {
      case 0: n = 1 + rng() % 65000; for (size_t k = 0; k < n; k++) buf[k] = (uint8_t)rng(); break;
      case 1: n = vg_encode_pong(buf.data(), buf.size(), &h, wall() - (rng() % 100000), wall()); break;
      case 2: {
        vg_report r;
        std::memset(&r, 0, sizeof r);
        r.lost = (int32_t)rng(); r.late = rng(); r.fraction = (uint8_t)rng(); r.late_fired = (uint16_t)rng();
        n = vg_encode_report(buf.data(), buf.size(), &h, &r);
        break;
      }
      case 3: n = vg_encode_ping(buf.data(), buf.size(), &h); break;
      case 4: {
        const char* js = "{\"name\":\"x\",\"kind\":\"samples\",\"rate\":1000,\"format\":\"f32\",\"channels\":[{\"name\":\"a\"}]}";
        n = vg_encode_map(buf.data(), buf.size(), &h, 1, (const uint8_t*)js, std::strlen(js));
        break;
      }
      case 5: {  // a valid PONG, bit-flipped
        n = vg_encode_pong(buf.data(), buf.size(), &h, wall(), wall());
        buf[rng() % n] ^= (uint8_t)(1u << (rng() % 8));
        break;
      }
      case 6: n = 16; buf[0] = 0x10; buf[1] = (uint8_t)rng(); for (int k = 2; k < 16; k++) buf[k] = (uint8_t)rng(); break;
      default: n = 0; break;  // an empty datagram
    }
    sendto(fd, buf.data(), n, 0, (sockaddr*)&a, sizeof a);
    garbage++;
    if (rng() % 8 == 0) std::this_thread::sleep_for(std::chrono::microseconds(200));
  }
  close(fd);
}

int main(int argc, char** argv) {
  double secs = argc > 1 ? std::atof(argv[1]) : 30;
  int port = argc > 2 ? std::atoi(argv[2]) : 19400;
  vgr::Core* rx = new vgr::Core;
  rx->settings.port.store(port);
  rx->start();
  std::thread rxAudio([&] {  // the receiver's engine, so it answers PING and sends REPORT
    vgr::SampleClock clk;
    vgr::Outputs o;
    double start = wall(), dt = 1e6 / 48000;
    long i = 0;
    while (!done.load()) {
      for (int k = 0; k < 64; k++, i++) rx->process(clk.tick(dt), 40, (i % 100000) == 0, o);
      double ahead = i * dt - (wall() - start);
      if (ahead > 2000) std::this_thread::sleep_for(std::chrono::microseconds((long)ahead - 1000));
    }
  });
  std::vector<std::thread> ts;
  for (int i = 0; i < kSlots; i++) ts.emplace_back(slot, i, port, 1000u + i);
  std::thread att(attacker, 77u);
  double end = wall() + secs * 1e6;
  while (wall() < end) std::this_thread::sleep_for(std::chrono::milliseconds(200));
  done.store(true);
  for (auto& t : ts) t.join();
  att.join();
  rxAudio.join();
  rx->stop();
  std::printf("stress tx: %.0f s, %llu senders created, %llu restarts, %llu config changes, %llu frames, %llu pongs, "
              "%llu reports, %llu dropped at the ring, %llu garbage datagrams; receiver %llu datagrams, %llu rejected\n",
              secs, (unsigned long long)created.load(), (unsigned long long)restarts.load(), (unsigned long long)configs.load(),
              (unsigned long long)frames.load(), (unsigned long long)pongs.load(), (unsigned long long)reports.load(),
              (unsigned long long)drops.load(), (unsigned long long)garbage.load(),
              (unsigned long long)rx->net.datagrams.load(), (unsigned long long)rx->net.rejected.load());
  delete rx;
  return 0;
}
