// The receiver without Rack: one network thread (socket, decode, PONG, REPORT out) and the audio side
// (playout, limits, outputs), joined by lock-free SPSC rings. The Rack module wraps one Core.
#pragma once
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <thread>

#include "ring.hpp"
#include "voltergeist.h"

namespace vgr {

enum {
  kOut = 8,          // mono CV outputs
  kPoly = 16,        // channels on the POLY and GATES cables
  kStreams = 8,      // streams tracked at once; the least recently heard is evicted
  kSources = 8,      // senders whose CLOCK is remembered
  kPacketMax = 4096, // a larger datagram is dropped and counted
  kRing = 512,       // packets between the network and the audio thread
  kPending = 16,     // frames held per stream while its MAP is missing (PROTOCOL 4.1)
  kSlots = 4096,     // samples buffered per stream
  kEventSlots = 512, // events buffered per stream
  kNameLen = 24
};

enum { RANGE_0_10 = 0, RANGE_PM5 = 1, RANGE_0_5 = 2 };
enum { LINK_OFF = 0, LINK_OK = 1, LINK_LATE = 2, LINK_LOST = 3 };
enum { CLOCK_NONE = 0, CLOCK_TRANSIT = 1, CLOCK_SET = 2 };

// Microseconds on a monotonic clock; the same clock stamps arrivals, PONGs and playout.
double nowUs();

struct Packet {
  double arrival;
  uint32_t ip;
  uint16_t port;
  uint16_t len;
  uint8_t data[kPacketMax];
};

struct Outgoing {
  uint32_t ip;
  uint16_t port;
  uint16_t len;
  uint8_t data[64];
};

// A receiver limit on one output channel (PROTOCOL 6.1); it replaces the map's clamp and slew for that channel.
struct UserLimit {
  std::atomic<int> on{0};
  std::atomic<int> hasClamp{0};
  std::atomic<float> lo{0.f}, hi{0.f}, slew{0.f};
  std::atomic<int> hasStart{0};  // the output before the first sample; the first sample slews from it (PROTOCOL 6.1)
  std::atomic<float> start{0.f};
};

// What an output channel does once its stream has been silent for afterMs (PROTOCOL 6.3).
enum { FALLBACK_HOLD = 0, FALLBACK_REST = 1, FALLBACK_VALUE = 2 };
struct UserFallback {
  std::atomic<int> kind{FALLBACK_HOLD};
  std::atomic<float> value{0.f};    // FALLBACK_VALUE, in the channel's unit
  std::atomic<float> afterMs{0.f};  // 0: the stale timeout
};

// Written by the UI thread, read by the audio and network threads. Atomics only.
struct Settings {
  std::atomic<int> port{9100};
  std::atomic<int> mode{VG_MODE_HOLD};
  std::atomic<int> range{RANGE_0_10};
  std::atomic<int> route[kOut];
  UserLimit limit[kPoly];
  std::atomic<uint32_t> limitVersion{0};
  UserFallback fallback[kPoly];
  std::atomic<int> eventLateMs{10};
  std::atomic<int> closeOnLoss{1};      // close open gates and notes when state was lost (PROTOCOL 6.4)
  std::atomic<int> staleMs{3000};       // PROTOCOL 6.3
  std::atomic<int> forgetMs{60000};
  std::atomic<int> restartBackMs{1000}; // PROTOCOL 4.3 rule 1
  std::atomic<int> offsetSlew{1000};    // us per second; 0 applies a CLOCK correction at once (PROTOCOL 6.5)
  std::atomic<int> offsetStepMs{100};
  Settings() {
    for (int i = 0; i < kOut; i++) route[i].store(i);
  }
};

// Written by the network thread only.
struct NetStats {
  std::atomic<int> boundPort{0};  // the port bound, 0 none yet, negative: bind failed on -port
  std::atomic<uint64_t> datagrams{0}, rejected{0}, skipped{0}, ringDrops{0}, oversize{0}, pongs{0}, reports{0},
      sendErrors{0};
};

// What the audio thread hands the UI, a few dozen times a second.
struct Snapshot {
  int heard = 0, index = -1;  // samples streams heard lately, and which is selected
  uint16_t streamId = 0;
  char name[kNameLen] = {0};
  uint32_t mapGen = 0;  // changes when channel names change
  int nChan = 0;
  char chan[kPoly][kNameLen] = {{0}};
  int nGate = 0;
  char gate[kPoly][kNameLen] = {{0}};
  int clock = CLOCK_NONE;
  double offsetMs = 0, driftMs = 0;
  int64_t lost = 0;
  uint32_t late = 0, lateFired = 0, recovered = 0, stale = 0;
  int link = LINK_OFF;
  uint64_t handled = 0;  // frames the audio thread applied
};

// One audio sample's outputs.
struct Outputs {
  float poly[kPoly];
  int polyN;
  float mono[kOut];
  float gates[kPoly];
  int gatesN;
  int link;
  bool clockSet;
};

// The audio thread's clock: advances by the sample period, gently locked to nowUs() so it is smooth inside a block.
struct SampleClock {
  double t = 0;
  bool init = false;
  unsigned n = 0;
  double tick(double dtUs);
};

class Receiver;

class Core {
 public:
  Core();
  ~Core();
  // Main or UI thread. start() is called once everything exists (Module::onAdd); stop() joins. Both idempotent.
  void start();
  void stop();
  bool running() const { return thread_.joinable(); }

  // Audio thread only. now is nowUs() or a SampleClock; delayMs the playout delay; step a STREAM press.
  void process(double now, float delayMs, bool step, Outputs& out);

  // UI thread only: the newest snapshot, false when none arrived since the last call.
  bool latest(Snapshot& s);

  // Tests only, while the network thread is NOT running (the ring has a single producer).
  bool inject(const uint8_t* data, size_t len, double arrival, uint32_t ip = 0x7f000001, uint16_t port = 1);
  uint64_t handled() const;

  Settings settings;
  NetStats net;

 private:
  void netLoop();
  SpscRing<Packet, kRing>* in_;
  SpscRing<Outgoing, 64>* out_;
  SpscRing<Snapshot, 8>* ui_;
  Receiver* rx_;
  std::thread thread_;
  std::atomic<bool> stop_{false};
};

// The receiver's own limit text, as the reference CLI writes it: "lo..hi", "lo..hi@slew" or "@slew", each optionally
// followed by "=start". Empty clears.
bool parseLimit(const char* s, int* hasClamp, float* lo, float* hi, float* slew);
bool parseLimit(const char* s, int* hasClamp, float* lo, float* hi, float* slew, int* hasStart, float* start);
// A fallback: "hold", "rest" or a value, optionally followed by "@seconds" (the timeout). Empty is hold.
bool parseFallback(const char* s, int* kind, float* value, float* afterMs);

}  // namespace vgr
