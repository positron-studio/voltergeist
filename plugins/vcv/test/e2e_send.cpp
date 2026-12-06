// The sender core alone, paced like a Rack engine at 48 kHz, into any receiver (tools/receive.mjs in the tests).
// e2e_send <host> <port> <seconds> [rate 1000] [channels 4] [batch 10] [redundant 0]
// Prints one JSON line: what the sender sent and what the receiver's REPORTs said.
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <thread>

#include "core.hpp"
#include "sender.hpp"

int main(int argc, char** argv) {
  if (argc < 4) { std::fprintf(stderr, "e2e_send host port seconds [rate channels batch redundant]\n"); return 2; }
  vgr::Sender s;
  vgr::TxConfig c;
  std::snprintf(c.host, vgr::kHostLen, "%s", argv[1]);
  c.port = std::atoi(argv[2]);
  double secs = std::atof(argv[3]);
  int rate = argc > 4 ? std::atoi(argv[4]) : 1000, n = argc > 5 ? std::atoi(argv[5]) : 4;
  c.batch = argc > 6 ? std::atoi(argv[6]) : 10;
  c.redundant = argc > 7 ? std::atoi(argv[7]) : 0;
  std::snprintf(c.name, vgr::kNameLen, "e2e");
  s.setConfig(c);
  s.start();
  vgr::SampleClock clk;
  const double dt = 1e6 / 48000;
  double start = vgr::nowUs();
  long i = 0, samples = 0, edges = 0;
  bool high = false;
  while (vgr::nowUs() - start < secs * 1e6) {
    for (int k = 0; k < 64; k++, i++) {
      double now = clk.tick(dt);
      if (s.step(now, dt, rate, true)) {
        float v[16];
        for (int ch = 0; ch < n; ch++) v[ch] = (float)(5 * std::sin(2 * M_PI * (ch + 1) * 0.5 * i / 48000.0));
        s.sample(now, rate, v, n, 1);
        samples++;
      }
      bool h = (i / 12000) % 2 == 0;  // a 2 Hz gate
      if (h != high) { edges++; high = h; }
      float g[1] = {h ? 10.f : 0.f};
      s.gates(now, g, 1);
    }
    double ahead = i * dt - (vgr::nowUs() - start);
    if (ahead > 1500) std::this_thread::sleep_for(std::chrono::microseconds((long)ahead - 1000));
  }
  // Stop sampling, let the last frames and REPORTs arrive, then read the status.
  s.step(vgr::nowUs(), dt, rate, false);
  std::this_thread::sleep_for(std::chrono::milliseconds(1500));
  s.stop();
  vgr::TxStatus& st = s.status;
  std::printf("{\"samples\":%ld,\"edges\":%ld,\"frames\":%llu,\"sent\":%llu,\"events\":%llu,\"pongs\":%llu,\"reports\":%llu,"
              "\"lost\":%lld,\"late\":%u,\"offsetMs\":%.4f,\"rttMs\":%.4f,\"sendErrors\":%llu,\"ringDrops\":%llu,\"dest\":%d}\n",
              samples, edges, (unsigned long long)st.frames.load(), (unsigned long long)st.samples.load(),
              (unsigned long long)st.events.load(), (unsigned long long)st.pongs.load(), (unsigned long long)st.reports.load(),
              (long long)st.lost.load(), (unsigned)st.late.load(), st.offsetUs.load() / 1000, st.rttUs.load() / 1000,
              (unsigned long long)st.sendErrors.load(), (unsigned long long)s.ringDrops.load(), st.dest.load());
  return 0;
}
