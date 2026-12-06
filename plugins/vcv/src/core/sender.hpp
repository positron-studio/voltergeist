// The sender without Rack. The audio side samples inputs and pushes fixed-size records into a lock-free SPSC ring;
// one network thread batches them with TxEngine, sends, and reads PONG and REPORT. The Rack module wraps one Sender.
#pragma once
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <thread>

#include "core.hpp"
#include "ring.hpp"
#include "voltergeist.h"

namespace vgr {

enum {
  kTxIn = 8,         // mono CV inputs
  kTxRing = 4096,    // records between the audio and the network thread (1 s at 4 kHz)
  kTxMaxBatch = 20,  // new samples a frame at most; with redundancy a frame holds twice that
  kTxCopies = 16,    // EVENTS frames waiting for their second send
  kTxPings = 16,     // pings remembered, so a PONG must answer one of ours
  kTxOut = 4096,     // the largest frame this sender writes
  kHostLen = 64,
  kUnitLen = 12
};
static const int kTxRates[5] = {250, 500, 1000, 2000, 4000};

enum { TX_SAMPLE = 0, TX_GATE = 1, TX_STOP = 2 };
enum { TX_DEST_NONE = 0, TX_DEST_OK = 1, TX_DEST_UNRESOLVED = -1, TX_DEST_NOSOCKET = -2 };

// One record from the audio thread: a sample of n channels, a gate edge, or the end of sending.
struct TxRec {
  double t;       // the audio thread's clock (SampleClock), microseconds
  uint32_t idx;   // sample counter on the audio thread; a gap means samples were dropped at the ring
  uint16_t rate;  // samples a second
  uint8_t kind, n, ng, chan, on, pad;
  float v[kPoly];  // channel values (a gate: v[0] is its level)
};

struct TxChannel {
  char name[kNameLen];
  char unit[kUnitLen];
  float min, max;
};

// Written by the UI thread, copied by the network thread under a mutex (never touched by the audio thread).
struct TxConfig {
  char host[kHostLen];
  int port;
  char name[kNameLen];
  TxChannel ch[kPoly];
  int batch;      // new samples a frame, 1 to kTxMaxBatch
  int redundant;  // 1: each frame repeats the previous frame's new samples (the R flag)
  int format;     // VG_F32 or VG_I16
  TxConfig();
};

enum { TXL_OFF = 0, TXL_OK = 1, TXL_LATE = 2, TXL_LOST = 3 };

// Written by the network thread only; the UI and the audio thread read it.
struct TxStatus {
  std::atomic<int> dest{TX_DEST_NONE}, localPort{0}, sending{0}, link{TXL_OFF};
  std::atomic<int> hasClock{0}, answering{0}, haveReport{0};
  std::atomic<double> offsetUs{0}, rttUs{0};
  std::atomic<int64_t> lost{0};
  std::atomic<uint32_t> late{0};
  std::atomic<int> streamId{0}, eventsId{0};
  std::atomic<uint64_t> frames{0}, samples{0}, events{0}, maps{0}, pings{0}, clocks{0}, pongs{0}, reports{0},
      sendErrors{0}, unsent{0}, ignored{0}, reanchors{0};
};

// The network side's logic with no socket and no thread: records and datagrams in, frames out through send().
class TxEngine {
 public:
  typedef void (*SendFn)(void* ctx, const uint8_t* data, size_t len);
  TxEngine(TxStatus& st, SendFn send, void* ctx);

  void configure(const TxConfig& c, double now);         // a changed map gets a new map id
  void begin(uint16_t samplesId, uint16_t eventsId);     // the stream ids for this run; seqs from 0
  void record(const TxRec& r, double now);                // in ring order
  void tick(double now);                                  // flushes events, MAP, PING, CLOCK, copies, link
  void datagram(const uint8_t* p, size_t n, double now);  // anything arriving on the socket

  // Read by tests.
  uint16_t samplesId() const { return sid_; }
  uint16_t eventsId() const { return eid_; }
  uint16_t mapId() const { return mapId_; }
  uint16_t eventsMapId() const { return emapId_; }
  uint32_t nextSeq() const { return seq_; }
  uint32_t nextEventSeq() const { return eseq_; }
  bool active() const { return active_; }

 private:
  struct Held {
    double t;
    float v[kPoly];
  };
  TxStatus& st_;
  SendFn send_;
  void* ctx_;
  TxConfig cfg_;
  uint16_t sid_ = 0, eid_ = 0, mapId_ = 0, emapId_ = 0;
  uint32_t seq_ = 0, eseq_ = 0, pingSeq_ = 0, clockSeq_ = 0;
  // the samples map in force: channels, rate, format; its JSON for re-sending
  unsigned n_ = 0, ng_ = 0;
  int rate_ = 0, format_ = VG_F32;
  char json_[2048], ejson_[1024];
  size_t jsonLen_ = 0, ejsonLen_ = 0;
  bool haveMap_ = false, haveEmap_ = false;
  // batching
  Held held_[kTxMaxBatch], tail_[kTxMaxBatch];
  unsigned heldN_ = 0, tailN_ = 0;
  uint32_t heldSeq_ = 0, lastIdx_ = 0;
  bool haveIdx_ = false;
  // timing: sample stamps follow the audio clock through a slow phase lock, exact rate inside a frame
  bool anchored_ = false;
  double anchor_ = 0;
  uint32_t anchorIdx_ = 0;
  // events waiting for this tick, and copies waiting for their second send
  vg_event ev_[32];
  double evClock_ = 0;
  unsigned evN_ = 0;
  struct Copy {
    double due;
    uint16_t len;
    uint8_t data[20 + 4 + 32 * VG_EVENT_SIZE];
  } copies_[kTxCopies];
  unsigned copiesN_ = 0;
  // timers
  bool active_ = false;
  double lastRecord_ = 0, activeSince_ = 0, nextMap_ = 0, nextPing_ = 0, nextClock_ = 0, lastPong_ = -1e18;
  int mapBurst_ = 0, pingBurst_ = 0;
  // clock
  vg_clock_est est_;
  bool haveClock_ = false;
  struct Ping {
    uint32_t seq;
    double t0;
  } pings_[kTxPings];
  unsigned pingHead_ = 0;
  // reports, per stream
  vg_report rep_, erep_;
  bool haveRep_ = false, haveErep_ = false;
  double lastReport_ = -1e18, lostAt_ = -1e18, lateAt_ = -1e18;
  int64_t lostSeen_ = 0;
  uint32_t lateSeen_ = 0;
  double lastSend_ = -1e18;

  uint8_t out_[kTxOut];

  void out(const uint8_t* p, size_t n, double now);
  void flush(double now);
  void sendMap(double now);
  void sendEmap(double now);
  void sendEvents(double now);
  void buildMaps();
  void startMapBurst(double now);
  float value(unsigned c, float volts) const;
};

class Sender {
 public:
  Sender();
  ~Sender();
  // Main or UI thread. start() once everything exists (Module::onAdd); stop() joins. Both idempotent.
  void start();
  void stop();
  bool running() const { return thread_.joinable(); }

  // Audio thread only. step() once per engine sample: true when a sample is due now. Turning off pushes gate
  // offs and a stop. sample() pushes one sample; gates() finds edges at 1 V on every engine sample.
  bool step(double now, double dtUs, int rate, bool on);
  void sample(double now, int rate, const float* v, int n, int ng);
  void gates(double now, const float* g, int ng);

  // UI thread only.
  void setConfig(const TxConfig& c);
  TxConfig config();

  TxStatus status;
  std::atomic<uint64_t> ringDrops{0};  // written by the audio thread

  // Tests only, while the network thread is NOT running (the ring has a single consumer).
  bool takeForTest(TxRec& r) { return ring_->pop(r); }

 private:
  void netLoop();
  void push(const TxRec& r);
  SpscRing<TxRec, kTxRing>* ring_;
  std::mutex cfgMu_;
  TxConfig cfg_;
  std::atomic<uint32_t> cfgGen_{1};
  std::thread thread_;
  std::atomic<bool> stop_{false};
  // audio thread state
  double phase_ = 1.0;
  uint32_t idx_ = 0;
  int rate_ = 0, lastNg_ = 0;
  bool wasOn_ = false;
  bool high_[kPoly] = {false};
};

// Writes s into a JSON string body (no quotes), escaping as RFC 8259 asks; returns bytes written or 0 when it does not fit.
size_t jsonEscape(char* out, size_t cap, const char* s);

}  // namespace vgr
