/* host-test.c: the firmware's frame handling and playout (vgrx.c) on Linux, with a fake clock, a fake I2C bus that
 * records every write, a fake serial line and fake gate pins. The stream comes from vector.h, which make-vector.mjs
 * builds from the page's own code and the kit's MCP4728 module. Exit 1 on any failed check. */
#include <stdio.h>
#include <string.h>
#include "vgrx.h"
#include "vector.h"

static vgrx rx;
static uint64_t fake_now;
static int i2c_fail;
static struct { uint64_t at; uint8_t addr; uint8_t b[16]; size_t n; } writes[4096];
static size_t nwrites;
static uint8_t serial[65536];
static size_t nserial;
static struct { uint64_t at; unsigned pin; int on; } gates[1024];
static size_t ngates;
static unsigned pass, fail;
static uint32_t rng = 1;

static uint64_t f_now(void *c) { (void)c; return fake_now; }
static int f_i2c(void *c, uint8_t addr, const uint8_t *b, size_t n) {
  (void)c;
  if (i2c_fail) return -1;
  if (nwrites < sizeof writes / sizeof *writes && n <= 16) {
    writes[nwrites].at = fake_now; writes[nwrites].addr = addr; memcpy(writes[nwrites].b, b, n); writes[nwrites].n = n; nwrites++;
  }
  return (int)n;
}
static void f_serial(void *c, const uint8_t *b, size_t n) {
  (void)c;
  if (nserial + n <= sizeof serial) { memcpy(serial + nserial, b, n); nserial += n; }
}
static void f_gate(void *c, unsigned pin, int on) {
  (void)c;
  if (ngates < sizeof gates / sizeof *gates) { gates[ngates].at = fake_now; gates[ngates].pin = pin; gates[ngates].on = on; ngates++; }
}
static const vgrx_io io = { 0, f_now, f_i2c, f_serial, f_gate, 0, 0 };

static void ok(int cond, const char *what) {
  if (cond) pass++; else fail++;
  printf("%s %s\n", cond ? "ok  " : "FAIL", what);
}
static unsigned rnd(unsigned n) { rng = rng * 1103515245u + 12345u; return (rng >> 16) % n; }

static void reset(void) {
  vgrx_init(&rx, &io, 0);
  nwrites = nserial = ngates = 0; i2c_fail = 0;
}
/* Feeds bytes in random chunks of 1 to 64, as USB packets would split them. */
static void feed(const uint8_t *b, size_t n) {
  while (n) { size_t c = 1 + rnd(64); if (c > n) c = n; vgrx_feed(&rx, b, c); b += c; n -= c; }
}
static void feed_frame(unsigned i) { feed(vec_bytes + vec_frames[i].off, vec_frames[i].len); }

#define NFRAMES (sizeof vec_frames / sizeof *vec_frames)
#define NWRITES (sizeof vec_writes / sizeof *vec_writes)
#define NGPIO (sizeof vec_gpio / sizeof *vec_gpio)
#define DELAY 20000.0
#define LINE 3000.0 /* USB and the page's timer: each frame reaches the Pico 3 ms after it could leave */

/* Pico time a sample plays at: its sender clock plus the CLOCK offset plus D. */
static uint64_t play_at(unsigned sample) { return (uint64_t)(VEC_T0 + sample * 1000.0 + VEC_OFFSET + DELAY); }

/* Runs the vector: frames arrive at their time plus LINE; ticks every 1 ms on a grid that hits each sample's play time.
 * skip: a frame index to drop (-1 none). late_frame, late_us: a frame delivered that much later than the rest. */
static void run(int skip, int late_frame, double late_us) {
  double arrival[NFRAMES];
  int done[NFRAMES];
  unsigned i, left = NFRAMES;
  uint64_t t, end = play_at(VEC_COUNT - 1) + 50000;
  for (i = 0; i < NFRAMES; i++) {
    arrival[i] = vec_frames[i].at + VEC_OFFSET + LINE + ((int)i == late_frame ? late_us : 0);
    done[i] = (int)i == skip;
    if (done[i]) left--;
  }
  for (t = play_at(0) - 40000; t <= end; t += 1000) {
    while (left) { /* every frame due by t, in arrival order */
      int best = -1;
      for (i = 0; i < NFRAMES; i++) if (!done[i] && arrival[i] <= (double)t && (best < 0 || arrival[i] < arrival[best])) best = (int)i;
      if (best < 0) break;
      fake_now = (uint64_t)arrival[best];
      feed_frame((unsigned)best);
      done[best] = 1; left--;
    }
    fake_now = t;
    vgrx_tick(&rx);
  }
}

/* Every wrapped frame the firmware wrote to the serial line, decoded; returns how many of `type`. */
static unsigned out_frames(int type, vg_frame *first, vg_frame *last, int *bad) {
  static uint8_t buf[1024];
  vg_reader rd;
  const uint8_t *p = serial;
  size_t n = nserial;
  unsigned count = 0;
  vg_reader_init(&rd, buf, sizeof buf);
  *bad = 0;
  while (n) {
    const uint8_t *fr; size_t fl, used = vg_reader_feed(&rd, p, n, &fr, &fl);
    vg_frame f;
    p += used; n -= used;
    if (fr) {
      if (vg_decode(fr, fl, &f) < 0) (*bad)++;
      else if (f.type == type) { if (!count && first) *first = f; if (last) *last = f; count++; }
    }
    if (rd.error || !used) { (*bad)++; break; }
  }
  return count;
}

static vg_report report_for(uint16_t stream, int *found) {
  static uint8_t buf[1024];
  vg_reader rd;
  const uint8_t *p = serial;
  size_t n = nserial;
  vg_report r;
  memset(&r, 0, sizeof r);
  *found = 0;
  vg_reader_init(&rd, buf, sizeof buf);
  while (n) {
    const uint8_t *fr; size_t fl, used = vg_reader_feed(&rd, p, n, &fr, &fl);
    vg_frame f;
    p += used; n -= used;
    if (fr && vg_decode(fr, fl, &f) == VG_OK && f.type == VG_REPORT && f.stream == stream) { r = f.u.report; *found = 1; }
    if (rd.error || !used) break;
  }
  return r;
}

static void test_vector(void) {
  unsigned i, bad_bytes = 0, bad_time = 0, bad_gpio = 0;
  vg_frame pong, hello;
  int bad, found;
  vg_report rep;
  char status[160];
  printf("-- the page's test signal through the firmware\n");
  reset();
  run(-1, -1, 0);
  ok(rx.c.rejected == 0 && rx.c.skipped == 0 && rx.c.stale == 0, "every frame of the vector accepted");
  ok(nwrites == NWRITES, "as many MCP4728 writes as src/mcp4728.mjs makes (600)");
  for (i = 0; i < nwrites && i < NWRITES; i++) {
    if (writes[i].addr != 0x60 || writes[i].n != 12 || memcmp(writes[i].b, vec_writes[i].b, 12)) {
      if (bad_bytes++ < 3) printf("     write %u: got %02x %02x %02x ... want %02x %02x %02x ...\n", i, writes[i].b[0], writes[i].b[1], writes[i].b[2], vec_writes[i].b[0], vec_writes[i].b[1], vec_writes[i].b[2]);
    }
    if (writes[i].at != play_at(vec_writes[i].sample)) {
      if (bad_time++ < 3) printf("     write %u: at %llu, want %llu\n", i, (unsigned long long)writes[i].at, (unsigned long long)play_at(vec_writes[i].sample));
    }
  }
  ok(nwrites == NWRITES && bad_bytes == 0, "every Multi-Write is the bytes src/mcp4728.mjs gives, address 0x60");
  ok(nwrites == NWRITES && bad_time == 0, "every write lands on its sample's clock + offset + 20 ms, to the microsecond");
  ok(ngates == NGPIO, "three gate edges on GP16 (on, off, on)");
  for (i = 0; i < ngates && i < NGPIO; i++)
    if (gates[i].pin != vec_gpio[i].pin || gates[i].on != (int)vec_gpio[i].on || gates[i].at != play_at(vec_gpio[i].sample)) bad_gpio++;
  ok(ngates == NGPIO && bad_gpio == 0, "gate edges at 0, 250 and 500 ms after the stream's start + 20 ms");
  ok(out_frames(VG_PONG, &pong, 0, &bad) == 1 && !bad, "the PING got exactly one PONG, framed");
  ok(pong.stream == VEC_STREAM && pong.seq == 0 && pong.u.pong.t0 == vec_frames[0].at, "the PONG copies the PING's stream, seq and clock (t0)");
  ok(pong.u.pong.t1 == vec_frames[0].at + VEC_OFFSET + LINE && pong.clock == pong.u.pong.t1, "t1 and t2 are the Pico's clock when the PING arrived and left");

  fake_now = play_at(VEC_COUNT - 1) + 100000;
  vgrx_periodic(&rx);
  rep = report_for(VEC_STREAM, &found);
  ok(found && rep.lost == 0 && rep.highest == VEC_COUNT - 1 && rep.late == 0 && rep.fraction == 0, "REPORT for the samples stream: highest 599, none lost, none late");
  rep = report_for(VEC_STREAM + 1, &found);
  ok(found && rep.lost == 0 && rep.highest == 2, "REPORT for the gate stream: three events, none lost");
  ok(out_frames(VG_HELLO, 0, &hello, &bad) == 1 && !bad && hello.u.hello.role == VG_ROLE_RECEIVER, "one status HELLO a second");
  vgrx_status(&rx, status, sizeof status);
  printf("     status: %s\n", status);
  ok(strstr(status, "i2c=ok") && strstr(status, "writes=600") && strstr(status, "rejected=0"), "status says i2c=ok writes=600 rejected=0");
  fake_now += 500000;
  vgrx_periodic(&rx);
  ok(out_frames(VG_HELLO, 0, 0, &bad) == 1, "and not again within the second");
}

/* The index in vec_frames of the j-th SAMPLES frame. */
static int nth_samples(unsigned j) {
  unsigned i;
  for (i = 0; i < NFRAMES; i++) if (vec_bytes[vec_frames[i].off + 3] == VG_SAMPLES && j-- == 0) return (int)i;
  return -1;
}

static void test_loss_and_late(void) {
  int found;
  vg_report rep;
  printf("-- a lost frame and a late frame\n");
  reset();
  run(nth_samples(15), nth_samples(30), 40000); /* samples 150..159 never arrive; 300..309 arrive 40 ms after the rest */
  fake_now = play_at(VEC_COUNT - 1) + 100000;
  vgrx_periodic(&rx);
  rep = report_for(VEC_STREAM, &found);
  printf("     lost %d, late %u, fraction %u/256, jitter %u us\n", (int)rep.lost, (unsigned)rep.late, (unsigned)rep.fraction, (unsigned)rep.jitter);
  ok(found && rep.lost == 10 && rep.fraction > 0, "REPORT counts the dropped frame's 10 samples lost");
  ok(rep.late == 10, "REPORT counts the 40 ms late frame's 10 samples late");
  ok(rep.jitter > 0, "jitter is above 0 once a frame arrived late");
}

static void wrapped(uint8_t *out, size_t *n, const uint8_t *frame, size_t len) { *n = vg_stream_wrap(out, 4096, frame, len); }

static void test_malformed(void) {
  static uint8_t buf[4096], fr[4096];
  size_t n, len;
  unsigned samples_at = 0, i;
  vg_head h = { 7, 3, 0, 0 };
  vgrx_stream *s;
  printf("-- malformed frames are counted and skipped\n");
  reset();
  fake_now = 10000000;
  for (i = 0; i < NFRAMES; i++) if (vec_bytes[vec_frames[i].off + 3] == VG_MAP) { feed_frame(i); }
  feed_frame(1); /* CLOCK */
  for (i = 0; i < NFRAMES; i++) if (vec_bytes[vec_frames[i].off + 3] == VG_SAMPLES) { samples_at = i; break; }
  len = vec_frames[samples_at].len - 2;
  memcpy(fr, vec_bytes + vec_frames[samples_at].off + 2, len);
  fr[0] = 0x20; /* version 2 */
  wrapped(buf, &n, fr, len); feed(buf, n);
  ok(rx.c.rejected == 1 && rx.c.last_reject == VG_E_VERSION, "a version 2 frame is rejected (version)");
  memcpy(fr, vec_bytes + vec_frames[samples_at].off + 2, len);
  fr[16 + 8] = 0; fr[16 + 9] = 0; fr[16 + 10] = 0xc0; fr[16 + 11] = 0x7f; /* the first value NaN */
  wrapped(buf, &n, fr, len); feed(buf, n);
  ok(rx.c.rejected == 2 && rx.c.last_reject == VG_E_VALUE, "a SAMPLES frame with a NaN is rejected (value)");
  memcpy(fr, vec_bytes + vec_frames[samples_at].off + 2, len);
  wrapped(buf, &n, fr, len - 1);
  feed(buf, n);
  ok(rx.c.rejected == 3 && rx.c.last_reject == VG_E_LENGTH, "a SAMPLES frame one byte short is rejected (length)");
  len = vg_encode_raw(fr, sizeof fr, &h, 33, (const uint8_t *)"abcd", 4);
  wrapped(buf, &n, fr, len); feed(buf, n);
  ok(rx.c.skipped == 1, "an unknown type is skipped, not rejected");
  buf[0] = 3000 & 0xff; buf[1] = 3000 >> 8; memset(buf + 2, 0x55, 3000); feed(buf, 3002);
  ok(rx.reader.oversize == 1 && !rx.reader.error, "a 3000 byte frame is skipped as oversize and the stream goes on");
  s = &rx.s[0];
  feed_frame(samples_at);
  ok(s->used && s->id == VEC_STREAM && s->frames == 1, "the next good SAMPLES frame is played");
  buf[0] = 5; buf[1] = 0; feed(buf, 2);
  ok(rx.reader.error == VG_E_LENGTH && rx.c.link_errors == 1, "a length under 16 stops the byte stream (PROTOCOL.md 1.1)");
  feed_frame(samples_at + 1);
  ok(s->frames == 1, "nothing is read after that");
  vgrx_reset_link(&rx);
  feed_frame(samples_at + 1);
  ok(s->frames == 2, "until the port is opened again (DTR), then frames are read");
}

static void test_i2c_retry(void) {
  printf("-- a failed I2C write is retried\n");
  reset();
  i2c_fail = 1;
  run(-1, -1, 0);
  ok(nwrites == 0 && rx.c.i2c_errors > 0 && rx.i2c_state < 0, "with the bus failing nothing is recorded and errors are counted");
  i2c_fail = 0;
  fake_now += 1000;
  vgrx_tick(&rx);
  ok(nwrites == 1 && writes[0].n == 12 && !memcmp(writes[0].b, vec_writes[NWRITES - 1].b, 12), "the next tick writes the current codes once the bus answers");
}

static void test_raw(void) {
  static uint8_t buf[4096], fr[4096];
  float v[4 * 10];
  size_t n, len;
  unsigned i;
  vg_samples_in in;
  vg_head h;
  printf("-- map id 0: raw values, -1..1 onto the DAC, from a stream that starts after another ended\n");
  reset();
  run(-1, -1, 0); /* stream 4242 plays and stops; its slot stays, holding its last value */
  nwrites = 0;
  for (i = 0; i < 40; i++) v[i] = (i % 4 == 0) ? -1.0f : (i % 4 == 1) ? 0.0f : (i % 4 == 2) ? 1.0f : 0.5f;
  memset(&in, 0, sizeof in);
  in.map = 0; in.channels = 4; in.format = VG_F32; in.count = 10; in.f32 = v;
  h.stream = 99; h.ext = 0;
  for (i = 0; i < 2; i++) { /* two frames: the second gives the period */
    h.seq = 10 * i; h.clock = 1000.0 + 10000.0 * i;
    len = vg_encode_samples(fr, sizeof fr, &h, &in);
    wrapped(buf, &n, fr, len);
    fake_now = 12000000 + 10000 * i; /* 1.3 s after stream 4242's last frame */
    feed(buf, n);
  }
  ok(rx.s[2].id == 99 && rx.s[2].period == 1000.0 && rx.s[2].frames == 2, "the period comes from two frames (1 ms), the first was held and played");
  fake_now = 12150000;
  vgrx_tick(&rx);
  ok(nwrites == 1 && writes[0].b[1] == 0x00 && writes[0].b[2] == 0x00 && ((writes[0].b[4] & 15) << 8 | writes[0].b[5]) == 2048 &&
     ((writes[0].b[7] & 15) << 8 | writes[0].b[8]) == 4095 && ((writes[0].b[10] & 15) << 8 | writes[0].b[11]) == 3071,
     "the new stream drives the DAC: -1, 0, 1, 0.5 become codes 0, 2048, 4095, 3071");
}


/* ---- the v1 receiver rules (PROTOCOL.md 4.3, 6.1, 6.3 to 6.5), on frames made here; sender clock = Pico clock ---- */

#define C0 1000000000.0 /* 1000 s: the sender's clock and the Pico's at the start of each test */
#define MAP1 "{\"name\":\"t\",\"kind\":\"samples\",\"rate\":1000,\"format\":\"f32\",\"channels\":[{\"name\":\"a\",\"min\":0,\"max\":1"
#define EVMAP "{\"name\":\"g\",\"kind\":\"events\",\"channels\":[{\"name\":\"a\"},{\"name\":\"b\"},{\"name\":\"c\"}]}"

static void send(const uint8_t *fr, size_t len) { static uint8_t buf[4096]; size_t n; wrapped(buf, &n, fr, len); feed(buf, n); }
static void send_map(uint16_t id, uint32_t seq, double clock, uint16_t map, const char *json) {
  static uint8_t fr[2048];
  vg_head h; h.stream = id; h.seq = seq; h.clock = clock; h.ext = 0;
  send(fr, vg_encode_map(fr, sizeof fr, &h, map, (const uint8_t *)json, strlen(json)));
}
/* k samples of one value on n channels, 1 ms apart from clock. */
static void send_samples(uint16_t id, uint32_t seq, double clock, uint16_t map, unsigned n, unsigned k, float value) {
  static uint8_t fr[4096];
  float v[8 * 64];
  unsigned i;
  vg_samples_in in;
  vg_head h; h.stream = id; h.seq = seq; h.clock = clock; h.ext = 0;
  for (i = 0; i < n * k; i++) v[i] = value;
  memset(&in, 0, sizeof in);
  in.map = map; in.channels = (uint8_t)n; in.format = VG_F32; in.count = (uint8_t)k; in.f32 = v;
  send(fr, vg_encode_samples(fr, sizeof fr, &h, &in));
}
static void send_event(uint16_t id, uint32_t seq, double clock, int kind, unsigned ch, float value) {
  static uint8_t fr[256];
  vg_event e;
  vg_head h; h.stream = id; h.seq = seq; h.clock = clock; h.ext = 0;
  memset(&e, 0, sizeof e); e.kind = (uint8_t)kind; e.channel = (uint8_t)ch; e.value = value;
  send(fr, vg_encode_events(fr, sizeof fr, &h, 1, 0, &e, 1));
}
static void send_clock(double offset) {
  static uint8_t fr[64];
  vg_head h; h.stream = 0; h.seq = 0; h.clock = fake_now; h.ext = 0;
  send(fr, vg_encode_clock(fr, sizeof fr, &h, offset, 0));
}
static void tick_to(double t) { while ((double)fake_now < t) { fake_now += 1000; vgrx_tick(&rx); } }
static unsigned code0(void) { return nwrites ? ((writes[nwrites - 1].b[1] & 15u) << 8) | writes[nwrites - 1].b[2] : 99999; }
static void start(const vgrx_config *cfg) {
  reset();
  if (cfg) vgrx_init(&rx, &io, cfg);
  fake_now = (uint64_t)C0;
  send_clock(0);
}
static int gate_edge(unsigned pin, int on, uint64_t *at) {
  size_t i;
  for (i = 0; i < ngates; i++) if (gates[i].pin == pin && gates[i].on == on) { if (at) *at = gates[i].at; return (int)i; }
  return -1;
}

static void test_interp_hold(void) {
  printf("-- interp \"hold\" from the map holds each sample until the next (PROTOCOL.md 4.3)\n");
  start(0);
  send_map(1, 0, C0, 1, MAP1 ",\"interp\":\"hold\"}]}");
  send_samples(1, 0, C0, 1, 1, 1, 0.0f);
  send_samples(1, 1, C0 + 1000, 1, 1, 1, 1.0f);
  fake_now = (uint64_t)(C0 + DELAY + 500); vgrx_tick(&rx); /* halfway between the two samples */
  ok(nwrites == 1 && code0() == 0, "halfway between 0 and 1 a hold channel writes code 0, not 2048");
}

static void test_limits(void) {
  vgrx_config cfg;
  printf("-- limits: a start value, and the map's clamp (PROTOCOL.md 6.1)\n");
  vgrx_config_default(&cfg);
  cfg.limit[0].on = 1; cfg.limit[0].slew = 10; cfg.limit[0].has_start = 1; cfg.limit[0].start = 0;
  start(&cfg);
  send_map(1, 0, C0, 1, MAP1 "}]}");
  send_samples(1, 0, C0, 1, 1, 60, 1.0f);
  tick_to(C0 + DELAY);
  ok(nwrites == 1 && code0() == 0, "the first output is the start value (code 0), not the first sample (4095)");
  tick_to(C0 + DELAY + 10000);
  ok(code0() >= 408 && code0() <= 411, "10 ms later it has slewed 0.1 at 10 per second (code 410)");
  start(0);
  send_map(1, 0, C0, 1, MAP1 ",\"clamp\":[0,0.5]}]}");
  send_samples(1, 0, C0, 1, 1, 10, 1.0f);
  tick_to(C0 + DELAY + 2000);
  ok(code0() == 2048, "the map's clamp [0, 0.5] holds a 1 at code 2048");
}

static void test_fallback(void) {
  vgrx_config cfg;
  printf("-- fallback after silence: a value, and the map's rest (PROTOCOL.md 6.3)\n");
  vgrx_config_default(&cfg);
  cfg.fallback[0].kind = VGRX_FB_VALUE; cfg.fallback[0].value = 0.25;
  start(&cfg);
  send_map(1, 0, C0, 1, MAP1 "}]}");
  send_samples(1, 0, C0, 1, 1, 10, 1.0f);
  tick_to(C0 + 2990000);
  ok(code0() == 4095, "silent 2.99 s: still holding the last value (4095)");
  tick_to(C0 + 3010000);
  ok(code0() == 1024, "silent 3 s (the stale timeout): the fallback value 0.25 (code 1024)");
  cfg.fallback[0].kind = VGRX_FB_REST; cfg.fallback[0].after_us = 500000;
  start(&cfg);
  send_map(1, 0, C0, 1, MAP1 ",\"rest\":0.75}]}");
  send_samples(1, 0, C0, 1, 1, 10, 1.0f);
  tick_to(C0 + 510000);
  ok(code0() == 3071, "with rest and a 0.5 s timeout: the map's rest 0.75 (code 3071)");
}

static void test_stale_forget(void) {
  printf("-- stale: the next frame starts afresh; forget drops the stream (PROTOCOL.md 6.3)\n");
  start(0);
  send_map(1, 0, C0, 1, MAP1 "}]}");
  send_samples(1, 0, C0, 1, 1, 10, 0.2f);
  tick_to(C0 + 4000000);
  ok(code0() == 819, "0.2 played and held (code 819)");
  send_map(1, 0, C0 + 4000000, 1, MAP1 "}]}"); /* the same id restarted within its counting clock: seqs from 0 again */
  send_samples(1, 0, C0 + 4000000, 1, 1, 10, 0.8f);
  tick_to(C0 + 4000000 + DELAY + 5000);
  ok(code0() == 3276 && rx.c.restarts == 1, "after 4 s of silence the same seqs play again: 0.8 (code 3276)");
  fake_now = (uint64_t)(C0 + 4000000 + 10000000); vgrx_tick(&rx);
  ok(rx.s[0].used, "silent 10 s: still known (forget is 60 s)");
  fake_now = (uint64_t)(C0 + 4000000 + 61000000); vgrx_tick(&rx);
  ok(!rx.s[0].used, "silent 61 s: forgotten");
}

static void test_map_rules(void) {
  printf("-- MAP lifecycle (PROTOCOL.md 4.3)\n");
  start(0);
  send_map(1, 0, C0, 1, MAP1 "}]}");
  send_samples(1, 0, C0, 1, 1, 10, 0.2f);
  tick_to(C0 + DELAY + 20000);
  send_map(1, 0, 5000000, 1, MAP1 "}]}"); /* a sender whose clock is from boot restarted: 995 s back */
  send_samples(1, 0, 5000000, 1, 1, 10, 0.8f);
  tick_to(C0 + DELAY + 25000);
  ok(code0() == 3276 && rx.c.restarts == 1, "a MAP more than 1 s behind restarts the stream: its seqs 0..9 play (code 3276)");
  start(0);
  send_map(1, 0, C0, 1, MAP1 "}]}");
  send_map(1, 0, C0 - 500000, 2, MAP1 ",\"max\":2}]}");
  ok(rx.s[0].map_id == 1 && rx.s[0].max[0] == 1 && rx.c.maps_ignored == 1, "a MAP 0.5 s older than the current one is ignored");
  send_samples(1, 0, C0, 1, 1, 50, 0.5f);
  send_map(1, 50, C0 + 1000, 3, MAP1 ",\"name\":\"renamed\"}]}");
  ok(rx.s[0].map_id == 3 && rx.s[0].play.size == 50, "a new map id of the same shape keeps the 50 buffered samples");
  send_map(1, 50, C0 + 2000, 4, "{\"name\":\"t\",\"kind\":\"samples\",\"rate\":1000,\"format\":\"f32\",\"channels\":[{\"name\":\"a\"},{\"name\":\"b\"}]}");
  ok(rx.s[0].map_id == 4 && rx.s[0].play.size == 0, "a different shape drops them");
}

static void test_offset_slew(void) {
  printf("-- a CLOCK correction slews at 1 ms per second, a step over 100 ms applies at once (PROTOCOL.md 6.5)\n");
  start(0);
  send_map(1, 0, C0, 1, MAP1 "}]}");
  send_samples(1, 0, C0, 1, 1, 10, 0.5f);
  tick_to(C0 + 1000);
  send_clock(5000);
  tick_to(C0 + 1001000);
  printf("     offset after 1 s: %.1f us\n", rx.s[0].off_value);
  ok(rx.s[0].off_value > 990 && rx.s[0].off_value < 1010, "1 s after a 5 ms correction the offset has moved 1 ms");
  send_clock(500000);
  tick_to(C0 + 1002000);
  ok(rx.s[0].off_value == 500000, "a 495 ms correction applies at once");
}

static void test_close_on_loss(void) {
  uint64_t off_at = 0, trig_at = 0;
  int off_i, trig_i;
  printf("-- closing on loss (PROTOCOL.md 6.4)\n");
  start(0);
  send_map(2, 0, C0, 1, EVMAP);
  send_event(2, 0, C0, VG_GATE, 1, 1);
  fake_now = (uint64_t)(C0 + 200000);
  send_event(2, 2, C0 + 200000, VG_TRIGGER, 2, 1); /* seq 1, the gate off at 100 ms, never arrives */
  tick_to(C0 + 300000);
  off_i = gate_edge(1, 0, &off_at); trig_i = gate_edge(2, 1, &trig_at);
  ok(gate_edge(1, 1, 0) >= 0 && off_i >= 0 && off_at == (uint64_t)(C0 + 200000 + DELAY), "a lost gate off: gate 1 closes when the event after the gap plays");
  ok(trig_i > off_i && trig_at == off_at, "the close fires before that event");
  start(0);
  send_map(2, 0, C0, 1, EVMAP);
  send_event(2, 0, C0, VG_GATE, 0, 1);
  tick_to(C0 + 3100000);
  ok(gate_edge(0, 0, &off_at) >= 0 && off_at == (uint64_t)(C0 + 3000000), "a stream silent for the stale timeout closes its open gate, at 3 s");
  start(0);
  send_map(2, 0, C0, 1, EVMAP);
  send_event(2, 0, C0, VG_GATE, 0, 1);
  tick_to(C0 + 135000);
  send_event(2, 1, C0 + 100000, VG_GATE, 0, 0); /* 15 ms past its play time: dropped as late */
  tick_to(C0 + 140000);
  ok(rx.s[0].stats.late == 1 && gate_edge(0, 0, 0) >= 0, "a gate off dropped as late still closes the gate");
}

static void test_first_seq(void) {
  printf("-- the first seq goes in cycle 1 (PROTOCOL.md 6.2)\n");
  start(0);
  send_map(1, 6, C0, 1, MAP1 "}]}");
  send_samples(1, 5, C0, 1, 1, 1, 0.5f);
  send_samples(1, 0xffffffffu, C0 - 6000, 1, 1, 1, 0.5f);
  ok((rx.s[0].stats.highest & 0xffffffff) == 5, "a seq from before the wrap, arriving second, extends below the first");
}

int main(void) {
  test_vector();
  test_loss_and_late();
  test_malformed();
  test_i2c_retry();
  test_raw();
  test_interp_hold();
  test_limits();
  test_fallback();
  test_stale_forget();
  test_map_rules();
  test_offset_slew();
  test_close_on_loss();
  test_first_seq();
  printf("\n%u ok, %u failed\n", pass, fail);
  return fail ? 1 : 0;
}
