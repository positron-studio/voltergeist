/* vgrx: the cable receiver's logic, with no platform in it. Serial bytes in (PROTOCOL.md 1.1), MCP4728 Multi-Write and
 * gate pins out, PONG, REPORT and a status HELLO back. main.c binds it to a Pico, host-test.c to fakes.
 * No allocation: everything lives in the vgrx struct, which the caller places (static on the Pico). */
#ifndef VGRX_H
#define VGRX_H

#include <stddef.h>
#include <stdint.h>
#include "../../c/voltergeist.h"

#ifndef VGRX_STREAMS
#define VGRX_STREAMS 4 /* streams followed at once; a slot idle for VGRX_IDLE_US is reused */
#endif
#ifndef VGRX_DELAY_US
#define VGRX_DELAY_US 20000.0 /* fixed playout delay D (PROTOCOL.md 6); the page can add to it through CLOCK */
#endif
#define VGRX_IDLE_US 5000000u /* a full table reuses a slot silent this long; a slot alone is dropped at forget_us */
#define VGRX_DAC_QUIET_US 500000.0 /* a samples stream silent this long yields the DAC to one heard lately; alone it keeps it */
#define VGRX_CHANNELS 8   /* channels of a samples stream this receiver plays; a wider one is counted unsupported */
#define VGRX_SAMPLES 512  /* playout slots per stream: 512 ms at 1 kHz */
#define VGRX_EVENTS 64
#define VGRX_FRAME_MAX 2048 /* longer frames are skipped and counted (oversize) */
#define VGRX_WINDOW 1024  /* seqs remembered per stream to drop repeats; src/stats.mjs keeps 65536 */
#define VGRX_DACS 4
#define VGRX_GATES 4
#define VGRX_DUE_MAX 32   /* events fired per tick; more wait for the next tick */
#define VGRX_OPEN 16      /* gates and notes held open per events stream, for closing on loss (PROTOCOL.md 6.4) */
#define VGRX_GAPS 8       /* seq gaps per events stream waiting for a repair */
#define VGRX_MARKS 8      /* moments of loss per events stream not yet played */
#define VGRX_FIRE (VGRX_DUE_MAX + 2 * VGRX_OPEN) /* events and closes fired in one tick */

enum { VGRX_FB_HOLD = 0, VGRX_FB_REST = 1, VGRX_FB_VALUE = 2 };
/* What a DAC channel does after its stream has been silent after_us (0: the stale timeout), PROTOCOL.md 6.3. */
typedef struct { int kind; double value, after_us; } vgrx_fallback;
/* The receiver's own limit for a DAC channel, in the channel's unit (PROTOCOL.md 6.1): it replaces the map's clamp and
 * slew. has_start: the channel's output before the first sample, so the first sample slews from it. */
typedef struct { int on, has_clamp; double lo, hi, slew; int has_start; double start; } vgrx_limit;

typedef struct {
  void *ctx;
  uint64_t (*now_us)(void *ctx);
  int (*i2c_write)(void *ctx, uint8_t addr, const uint8_t *bytes, size_t len); /* returns len when the chip took it */
  void (*serial_write)(void *ctx, const uint8_t *bytes, size_t len);           /* one whole wrapped frame */
  void (*gate)(void *ctx, unsigned index, int on);                             /* index 0..VGRX_GATES-1 */
  void (*lock)(void *ctx);   /* held around state shared by vgrx_feed (main loop) and vgrx_tick (timer) */
  void (*unlock)(void *ctx);
} vgrx_io;

typedef struct {
  double delay_us, event_late_us, trigger_us;
  uint8_t addr, vref, gain; /* MCP4728 address; vref 0 gain 0 is VDD full scale, as src/mcp4728.mjs ref=vdd */
  int mode;                 /* VG_MODE_HOLD or VG_MODE_INTERPOLATE */
  /* PROTOCOL.md 6.3 to 6.5, by the names of createReceiver's options in src/receiver.mjs */
  double stale_us;          /* 3 s: silence after which open gates and notes close and the next frame starts afresh */
  double forget_us;         /* 60 s: silence after which the stream is dropped, map and all */
  double restart_back_us;   /* 1 s: a MAP this much older than the newest clock seen is a restarted sender */
  double offset_slew;       /* 1000: a CLOCK correction moves the offset at most this many us per second; 0 at once */
  double offset_step_us;    /* 100 ms: a larger correction applies at once */
  int close_on_loss;        /* 1: lost state closes every open gate and note (PROTOCOL.md 6.4) */
  vgrx_fallback fallback[VGRX_DACS];
  vgrx_limit limit[VGRX_DACS];
} vgrx_config;

/* src/stats.mjs streamStats in C: extended seqs, loss, RFC 3550 jitter, the REPORT body. */
typedef struct {
  int any, has_transit;
  int64_t base, highest;
  uint64_t received, expected_prior, received_prior;
  double jitter, last_transit;
  uint32_t late, late_fired, recovered;
  uint8_t seen[VGRX_WINDOW / 8];
} vgrx_stats;

typedef struct {
  int used, has_map, kind, format, has_offset, has_transit, ref_set, has_last, went_stale, has_last_raw;
  int off_set, off_how;           /* the offset played by, slewed toward offset_of (PROTOCOL.md 6.5) */
  double off_value, off_at;
  double map_clock, latest;       /* the current map's clock, the newest clock seen on the stream */
  float last_raw[VGRX_CHANNELS];  /* the last value played, held through a restart */
  unsigned char hold[VGRX_CHANNELS]; /* interp "hold" per channel */
  int has_rest[VGRX_CHANNELS], map_clamp[VGRX_CHANNELS];
  double rest[VGRX_CHANNELS], map_lo[VGRX_CHANNELS], map_hi[VGRX_CHANNELS], map_slew[VGRX_CHANNELS];
  struct { int64_t lo, hi; double at; } gaps[VGRX_GAPS];
  struct { int channel, kind, note; } open[VGRX_OPEN];
  double marks[VGRX_MARKS];
  unsigned ngaps, nopen, nmarks;
  uint16_t id, map_id;
  unsigned n;
  double rate, offset, min_transit, period, ref_clock, held_arrival;
  uint32_t ref_seq, frames;
  uint64_t last_seen;
  int has_range[VGRX_CHANNELS];
  double min[VGRX_CHANNELS], max[VGRX_CHANNELS];
  size_t held_len; /* map id 0: one regular frame waiting for a second to give the period */
  uint8_t held[VGRX_FRAME_MAX];
  vgrx_stats stats;
  vg_playout play;
  vg_slot slots[VGRX_SAMPLES];
  float values[VGRX_SAMPLES * VGRX_CHANNELS];
  vg_event_playout ev;
  vg_timed_event evbuf[VGRX_EVENTS];
} vgrx_stream;

typedef struct {
  uint32_t bytes, frames, rejected, skipped, stale, unsupported, no_slot, pings, clocks, i2c_writes, i2c_errors,
      link_errors, gate_events, serial_dropped, maps_ignored, restarts, closed;
  int last_reject;
} vgrx_counts;

typedef struct {
  vgrx_io io;
  vgrx_config cfg;
  vg_reader reader;
  uint8_t frame_buf[VGRX_FRAME_MAX];
  vgrx_stream s[VGRX_STREAMS];
  int has_offset_all, sent_valid, i2c_state; /* i2c_state 0 idle, 1 ok, -1 the last write failed */
  double offset_all;
  unsigned nsent;
  uint16_t sent[VGRX_DACS];
  double trig_off[VGRX_GATES];
  uint64_t next_periodic, last_frame_at;
  int dac;                        /* the stream slot driving the DAC, -1 none */
  vg_limit lim[VGRX_DACS];
  int lim_live[VGRX_DACS];
  vg_timed_event due[VGRX_DUE_MAX], fire[VGRX_FIRE]; /* tick's work space, here rather than on the IRQ stack */
  uint32_t report_seq, hello_seq;
  vgrx_counts c;
  uint8_t out[192]; /* one outgoing frame with its prefix: PONG, REPORT or the status HELLO */
} vgrx;

void vgrx_config_default(vgrx_config *cfg);
void vgrx_init(vgrx *r, const vgrx_io *io, const vgrx_config *cfg); /* cfg NULL: the defaults */
void vgrx_feed(vgrx *r, const uint8_t *data, size_t len);            /* serial bytes, any chunking */
void vgrx_reset_link(vgrx *r);  /* the port was opened again: a new byte stream starts (PROTOCOL.md 1.1) */
void vgrx_tick(vgrx *r);        /* 1 kHz: playout, DAC write when a code changed, gates */
void vgrx_periodic(vgrx *r);    /* call often; once a second it sends a REPORT per stream and a status HELLO */
size_t vgrx_status(const vgrx *r, char *out, size_t cap);
unsigned vgrx_dac_code(double x, double min, double max); /* dacCode in src/mcp4728.mjs */

#endif
