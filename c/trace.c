/* Behavioural conformance traces (SPEC.md 8.1) through a minimal receiver written from SPEC.md over the C core:
 * vg_decode, vg_map_info, vg_map_channel, vg_playout, vg_event_playout and vg_limit. The receiver logic here (streams,
 * held frames, seq extension and repeats, map id 0, the MAP lifecycle, offsets and their slew, the late event rule, lost
 * state, stale and forget timeouts, fallbacks, restart) is a test harness, not part of voltergeist.h.
 * Defined and limitation traces are checked against their hand-written expectations; pending traces against what the
 * JavaScript reference observed, reported as agree or differ. Exits 1 on a failed defined or limitation trace.
 * Build: cc -std=c99 -Wall -Wextra -Wpedantic -Werror -O2 -o trace trace.c && ./trace
 * -DTR_SABOTAGE puts the first seq in cycle 0 instead of 1, which the reordered wrap trace must catch.
 * -DTR_SABOTAGE_LOSS never closes lost state, which the lost state traces must catch. */
#define VOLTERGEIST_IMPLEMENTATION
#include "voltergeist.h"
#include "traces.h"

#include <stdio.h>
#include <string.h>

#define TR_STREAMS 8
#define TR_CH 8
#define TR_SLOTS 2048
#define TR_EVSLOTS 512
#define TR_HELD 128
#define TR_FRAME_MAX 2048
#define TR_SEEN 8192
#define TR_WINDOW 65536
#define TR_GAPS 80
#define TR_MARKS 64
#define TR_OPEN 64
#define TR_OUT 128
#define NEG (-1e300) /* no clock yet */

enum { OFF_CLOCK = 1, OFF_TRANSIT = 2 };
typedef struct { size_t len; double arrival; uint8_t bytes[TR_FRAME_MAX]; } tr_held;
typedef struct { int64_t lo, hi; double at; } tr_gap;
typedef struct { int channel, kind, note; } tr_open;
typedef struct { double t; int channel, kind, note; double value; } tr_out;
typedef struct {
  int used; uint16_t id;
  int has_map, kind, format, has_range[TR_CH]; uint16_t map_id; unsigned n; double rate, min[TR_CH], max[TR_CH];
  unsigned char hold[TR_CH]; int has_rest[TR_CH]; double rest[TR_CH];
  int map_clamp[TR_CH]; double map_lo[TR_CH], map_hi[TR_CH], map_slew[TR_CH];
  vg_limit lim[TR_CH]; int lim_live[TR_CH];
  double map_clock, latest;
  double period; int ref_set; uint32_t ref_seq; double ref_clock;
  int any; int64_t highest; int64_t seen[TR_SEEN]; unsigned nseen;
  int has_offset; double offset; int has_transit; double min_transit;
  int off_set, off_how; double off_value, off_at;
  int has_last, went_stale; double last;
  int has_last_raw; float last_raw[TR_CH];
  tr_gap gaps[TR_GAPS]; unsigned ngaps;
  double marks[TR_MARKS]; unsigned nmarks;
  tr_open open[TR_OPEN]; unsigned nopen;
  unsigned nheld, stale; tr_held held[TR_HELD];
  int play_live, ev_live;
  vg_playout play; vg_slot slots[TR_SLOTS]; float values[TR_SLOTS * TR_CH];
  vg_event_playout ev; vg_timed_event evbuf[TR_EVSLOTS];
} tr_stream;

static struct { const tr_trace *cfg; int has_offset; double offset; tr_stream s[TR_STREAMS]; } rx;

static tr_stream *stream_of(uint16_t id, int make) {
  unsigned i;
  for (i = 0; i < TR_STREAMS; i++) if (rx.s[i].used && rx.s[i].id == id) return &rx.s[i];
  if (!make) return NULL;
  for (i = 0; i < TR_STREAMS; i++) if (!rx.s[i].used) {
    tr_stream *s = &rx.s[i];
    memset(s, 0, sizeof *s); s->used = 1; s->id = id; s->map_clock = NEG; s->latest = NEG;
    return s;
  }
  return NULL;
}
static double dmax(double a, double b) { return a > b ? a : b; }

/* SPEC.md 6.2: a seq is extended to the cycle nearest the highest seen; the first goes in cycle 1. */
static int64_t extend(const tr_stream *s, uint32_t seq) {
  int64_t cyc, best = -1, c;
  if (!s->any) {
#ifdef TR_SABOTAGE
    return (int64_t)seq;
#else
    return ((int64_t)1 << 32) + seq;
#endif
  }
  cyc = s->highest >> 32;
  for (c = cyc - 1; c <= cyc + 1; c++) {
    int64_t e = c * ((int64_t)1 << 32) + seq, d = e - s->highest, bd = best - s->highest;
    if (e >= 0 && (best < 0 || (d < 0 ? -d : d) < (bd < 0 ? -bd : bd))) best = e;
  }
  return best;
}
/* The extended seq when new; -1 for a repeat or anything a window or more behind the highest (SPEC.md 4.1, 6.2). */
static int64_t add_seq(tr_stream *s, uint32_t seq) {
  int64_t e = extend(s, seq);
  unsigned i;
  if (s->any && e <= s->highest - TR_WINDOW) return -1;
  for (i = 0; i < s->nseen; i++) if (s->seen[i] == e) return -1;
  if (s->nseen < TR_SEEN) s->seen[s->nseen++] = e;
  if (!s->any || e > s->highest) s->highest = e;
  s->any = 1;
  return e;
}
/* A MAP's seq is the stream's next number: what never came before it is lost (SPEC.md 4.3). */
static void advance(tr_stream *s, uint32_t next) {
  int64_t e;
  if (!s->any) return;
  e = extend(s, next - 1u);
  if (e > s->highest && e - s->highest < TR_WINDOW) s->highest = e;
}

static int offset_of(const tr_stream *s, double *off, int *how) {
  if (s->has_offset) { *off = s->offset; *how = OFF_CLOCK; return 1; }
  if (rx.has_offset) { *off = rx.offset; *how = OFF_CLOCK; return 1; }
  if (s->has_transit) { *off = s->min_transit; *how = OFF_TRANSIT; return 1; }
  return 0;
}
/* SPEC.md 6.5: a CLOCK correction moves the offset at most offset_slew us per second, unless it exceeds offset_step. */
static int off_now(tr_stream *s, double now, double *off) {
  double want, d;
  int how;
  if (!offset_of(s, &want, &how)) return 0;
  d = want - s->off_value;
  if (!s->off_set || how != s->off_how || how != OFF_CLOCK || rx.cfg->offset_slew <= 0 || (d < 0 ? -d : d) > rx.cfg->offset_step) {
    s->off_at = s->off_set ? dmax(now, s->off_at) : now;
    s->off_value = want; s->off_how = how; s->off_set = 1;
  } else if (now > s->off_at) {
    double max = rx.cfg->offset_slew * (now - s->off_at) / 1e6;
    s->off_value += d > max ? max : d < -max ? -max : d;
    s->off_at = now;
  }
  *off = s->off_value;
  return 1;
}

static void fresh_playouts(tr_stream *s) {
  s->play_live = s->kind == VG_KIND_SAMPLES; s->ev_live = s->kind == VG_KIND_EVENTS;
  if (s->play_live) {
    vg_playout_init(&s->play, s->slots, s->values, (size_t)rx.cfg->cap, s->n, rx.cfg->interpolate ? VG_MODE_INTERPOLATE : VG_MODE_HOLD);
    s->play.hold = s->hold;
  }
  if (s->ev_live) vg_events_init(&s->ev, s->evbuf, (size_t)rx.cfg->event_cap);
  s->has_last_raw = 0;
}
/* SPEC.md 6.1: the receiver's own limit for a channel replaces the map's clamp and slew; a limit that stays keeps its
 * last output, a new one starts from the receiver's start value. */
static void set_limits(tr_stream *s) {
  unsigned c, k;
  for (c = 0; c < s->n && c < TR_CH; c++) {
    const tr_limit *own = NULL;
    int clamp; double lo, hi, slew;
    for (k = 0; k < rx.cfg->nlimits; k++) if (rx.cfg->limits[k].ch == (int)c) own = &rx.cfg->limits[k];
    clamp = own ? own->has_clamp : s->map_clamp[c]; lo = own ? own->lo : s->map_lo[c]; hi = own ? own->hi : s->map_hi[c];
    slew = own ? own->slew : s->map_slew[c];
    if (!clamp && !(slew > 0)) { s->lim_live[c] = 0; continue; }
    if (s->lim_live[c]) vg_limit_set(&s->lim[c], clamp, lo, hi, slew);
    else { vg_limit_init(&s->lim[c], clamp, lo, hi, slew); if (own && own->has_start) vg_limit_start(&s->lim[c], own->start); }
    s->lim_live[c] = 1;
  }
}

/* SPEC.md 6.4: lost state. A mark is a sender clock at which every open gate and note closes. */
static void push_mark(tr_stream *s, double t) {
#ifdef TR_SABOTAGE_LOSS
  (void)s; (void)t;
#else
  if (s->nmarks < TR_MARKS) s->marks[s->nmarks++] = t;
#endif
}
static void mark_loss(tr_stream *s, double now) {
  double off;
  if (!rx.cfg->close_on_loss || !s->has_map || s->kind != VG_KIND_EVENTS) return;
  if (off_now(s, now, &off)) push_mark(s, now - off - rx.cfg->delay);
}
static void gap(tr_stream *s, int64_t lo, int64_t hi, double at) {
#ifdef TR_SABOTAGE_LOSS
  return;
#endif
  if (!rx.cfg->close_on_loss || hi < lo) return;
  if (s->ngaps == TR_GAPS) { memmove(&s->gaps[0], &s->gaps[1], (s->ngaps - 1) * sizeof s->gaps[0]); s->ngaps--; }
  s->gaps[s->ngaps].lo = lo; s->gaps[s->ngaps].hi = hi; s->gaps[s->ngaps].at = at; s->ngaps++;
  if (s->ngaps > 64) { memmove(&s->gaps[0], &s->gaps[1], (s->ngaps - 1) * sizeof s->gaps[0]); s->ngaps--; }
}
static void filled(tr_stream *s, int64_t e) {
  unsigned i;
  for (i = 0; i < s->ngaps; i++) {
    tr_gap g = s->gaps[i];
    if (e < g.lo || e > g.hi) continue;
    memmove(&s->gaps[i], &s->gaps[i + 1], (s->ngaps - i - 1) * sizeof g); s->ngaps--;
    if (e < g.hi && s->ngaps < TR_GAPS) { /* the part after e, then the part before it, both at i */
      memmove(&s->gaps[i + 1], &s->gaps[i], (s->ngaps - i) * sizeof g); s->ngaps++;
      s->gaps[i].lo = e + 1; s->gaps[i].hi = g.hi; s->gaps[i].at = g.at;
    }
    if (e > g.lo && s->ngaps < TR_GAPS) {
      memmove(&s->gaps[i + 1], &s->gaps[i], (s->ngaps - i) * sizeof g); s->ngaps++;
      s->gaps[i].lo = g.lo; s->gaps[i].hi = e - 1; s->gaps[i].at = g.at;
    }
    return;
  }
}
static void track(tr_stream *s, const vg_event *e) {
  unsigned i;
  int kind = e->kind == VG_GATE ? VG_GATE : VG_NOTE_ON, note = e->kind == VG_GATE ? 0 : e->note;
  if (e->kind != VG_GATE && e->kind != VG_NOTE_ON && e->kind != VG_NOTE_OFF) return;
  for (i = 0; i < s->nopen; i++) if (s->open[i].channel == e->channel && s->open[i].kind == kind && s->open[i].note == note) break;
  if ((e->kind == VG_GATE && e->value != 0) || e->kind == VG_NOTE_ON) {
    if (i == s->nopen && s->nopen < TR_OPEN) { s->open[i].channel = e->channel; s->open[i].kind = kind; s->open[i].note = note; s->nopen++; }
  } else if (i < s->nopen) {
    memmove(&s->open[i], &s->open[i + 1], (s->nopen - i - 1) * sizeof s->open[0]); s->nopen--;
  }
}
/* Every open gate and note closed at t, by channel, gates before notes, then note number. */
static size_t closes(tr_stream *s, double t, tr_out *out, size_t n) {
  unsigned i, j;
  for (i = 1; i < s->nopen; i++) {
    tr_open x = s->open[i];
    for (j = i; j > 0; j--) {
      const tr_open *y = &s->open[j - 1];
      if (y->channel < x.channel || (y->channel == x.channel && (y->kind < x.kind || (y->kind == x.kind && y->note <= x.note)))) break;
      s->open[j] = s->open[j - 1];
    }
    s->open[j] = x;
  }
  for (i = 0; i < s->nopen && n < TR_OUT; i++, n++) {
    out[n].t = t; out[n].channel = s->open[i].channel; out[n].kind = s->open[i].kind == VG_GATE ? VG_GATE : VG_NOTE_OFF;
    out[n].note = s->open[i].note; out[n].value = 0;
  }
  s->nopen = 0;
  return n;
}

/* Starts a stream afresh (SPEC.md 4.3, 6.3): seqs, buffers, held frames and the period go; the map, the limits, the
 * open gates and notes and the last values played stay. */
static void restart(tr_stream *s) {
  int keep = s->has_last_raw;
  float raw[TR_CH];
  memcpy(raw, s->last_raw, sizeof raw);
  s->any = 0; s->nseen = 0; s->highest = 0; s->nheld = 0; s->period = 0; s->ref_set = 0; s->ngaps = 0; s->has_transit = 0;
  s->latest = NEG; s->map_clock = NEG;
  if (s->has_map) fresh_playouts(s);
  s->has_last_raw = keep; memcpy(s->last_raw, raw, sizeof raw);
}
/* A stream silent for forget is dropped; one silent for stale closes its open state, once (SPEC.md 6.3). */
static int alive(tr_stream *s, double now) {
  if (!s->has_last) return 1;
  if (now - s->last >= rx.cfg->forget) { s->used = 0; return 0; }
  if (now - s->last >= rx.cfg->stale && !s->went_stale) { s->went_stale = 1; mark_loss(s, s->last + rx.cfg->stale); }
  return 1;
}

static void transit(tr_stream *s, double arrival, double last) {
  double t = arrival - last;
  if (!s->has_transit || t < s->min_transit) s->min_transit = t;
  s->has_transit = 1;
}

static void apply(tr_stream *s, const vg_frame *f, double arrival) {
  unsigned i, c;
  double off = 0;
  if (f->type == VG_SAMPLES) {
    unsigned k = f->u.samples.count;
    double period = s->map_id == 0 ? s->period : 1e6 / s->rate;
#define CLOCK_AT(i) (f->clock + (f->u.samples.offsets ? (double)vg_offset(f, (i)) : (double)(i) * period))
    s->latest = dmax(s->latest, CLOCK_AT(k - 1));
    transit(s, arrival, CLOCK_AT(k - 1));
    off_now(s, arrival, &off);
    for (i = 0; i < k; i++) {
      float v[TR_CH];
      int64_t e = add_seq(s, f->seq + i);
      if (e < 0) continue;
      for (c = 0; c < s->n && c < TR_CH; c++) v[c] = (float)vg_to_unit(vg_sample(f, i, c), s->format, s->has_range[c], s->min[c], s->max[c]);
      vg_playout_push(&s->play, e, CLOCK_AT(i), v);
    }
#undef CLOCK_AT
  } else {
    unsigned m = f->u.events.count;
    vg_event e0;
    vg_event_at(f, m - 1, &e0);
    s->latest = dmax(s->latest, f->clock + e0.offset);
    transit(s, arrival, f->clock + e0.offset);
    off_now(s, arrival, &off);
    for (i = 0; i < m; i++) {
      vg_event e;
      int had = s->any;
      int64_t before = s->highest, q = add_seq(s, f->seq + i);
      double t;
      if (q < 0) continue;
      vg_event_at(f, i, &e);
      t = f->clock + e.offset;
      if (had && q > before + 1) gap(s, before + 1, q - 1, t); else if (had && q < before) filled(s, q);
      if (arrival - (t + off) - rx.cfg->delay > rx.cfg->event_late) { /* SPEC.md 6: too late, dropped; 6.4: lost state */
        if (rx.cfg->close_on_loss && (e.kind == VG_GATE || e.kind == VG_NOTE_ON || e.kind == VG_NOTE_OFF)) push_mark(s, t);
        continue;
      }
      vg_events_push(&s->ev, q, t, &e);
    }
  }
}

static int fits(const tr_stream *s, const vg_frame *f) {
  if (!s->has_map) return 0;
  if (f->type == VG_SAMPLES) return s->map_id == f->u.samples.map && s->kind == VG_KIND_SAMPLES && s->n == f->u.samples.channels && s->format == f->u.samples.format;
  return s->map_id == f->u.events.map && s->kind == VG_KIND_EVENTS;
}
static int timed(const tr_stream *s, const vg_frame *f) {
  return f->type != VG_SAMPLES || f->u.samples.offsets || f->u.samples.count == 1 || s->period > 0;
}
static void hold(tr_stream *s, const uint8_t *b, size_t len, double arrival) {
  if (len > TR_FRAME_MAX) return;
  if (s->nheld == TR_HELD || (int)s->nheld >= rx.cfg->max_pending) {
    memmove(&s->held[0], &s->held[1], (s->nheld - 1) * sizeof s->held[0]); s->nheld--; s->stale++;
  }
  s->held[s->nheld].len = len; s->held[s->nheld].arrival = arrival; memcpy(s->held[s->nheld].bytes, b, len); s->nheld++;
}
/* Plays every held frame that now fits its map (or, with map0_only, every map id 0 frame now timed), in arrival order. */
static void release(tr_stream *s, int map0_only) {
  unsigned i, kept = 0, n = s->nheld;
  for (i = 0; i < n; i++) {
    vg_frame g;
    int use;
    vg_decode(s->held[i].bytes, s->held[i].len, &g);
    use = map0_only ? ((g.type == VG_SAMPLES ? g.u.samples.map : g.u.events.map) == 0 && timed(s, &g)) : fits(s, &g);
    if (use) apply(s, &g, s->held[i].arrival);
    else { if (kept != i) s->held[kept] = s->held[i]; kept++; }
  }
  s->nheld = kept;
}

/* SPEC.md 4.3 Lifecycle. */
static const char *on_map(tr_stream *s, const vg_frame *f, double arrival) {
  vg_map_info_t mi;
  unsigned c;
  int same, had = s->any;
  int64_t before = s->highest;
  if (s->latest > NEG && f->clock < s->latest - rx.cfg->restart_back) { mark_loss(s, arrival); restart(s); }
  else if (f->clock < s->map_clock) return "ignored";
  vg_map_info(f->u.map.json, f->u.map.len, &mi);
  same = s->has_map && s->kind == mi.kind && (mi.kind != VG_KIND_SAMPLES || (s->n == mi.channels && s->format == mi.format));
  s->has_map = 1; s->map_id = f->u.map.map; s->kind = mi.kind; s->rate = mi.rate; s->format = mi.format; s->n = mi.channels;
  s->map_clock = f->clock; s->latest = dmax(s->latest, f->clock);
  for (c = 0; c < mi.channels && c < TR_CH; c++) {
    vg_map_channel_t ch;
    vg_map_channel(f->u.map.json, f->u.map.len, c, &ch);
    s->has_range[c] = ch.has_min && ch.has_max; s->min[c] = ch.min; s->max[c] = ch.max;
    s->hold[c] = (unsigned char)ch.interp_hold; s->has_rest[c] = ch.has_rest; s->rest[c] = ch.rest;
    s->map_clamp[c] = ch.has_clamp; s->map_lo[c] = ch.clamp_lo; s->map_hi[c] = ch.clamp_hi; s->map_slew[c] = ch.has_slew ? ch.slew : 0;
  }
  set_limits(s);
  if (!same || (!s->play_live && !s->ev_live)) fresh_playouts(s);
  had = had && s->any; before = s->any ? s->highest : before;
  advance(s, f->seq);
  if (s->ev_live && had && s->highest > before) gap(s, before + 1, s->highest, f->clock);
  release(s, 0);
  return "map";
}

static const char *handle(const uint8_t *b, size_t len, double arrival) {
  static char why[32];
  vg_frame f;
  tr_stream *s;
  int st = vg_decode(b, len, &f);
  if (st < 0) { snprintf(why, sizeof why, "reject:%s", vg_status_name(st)); return why; }
  if (st == VG_SKIP) return "ignored";
  if (f.type == VG_CLOCK) {
    if (f.stream == 0) { rx.has_offset = 1; rx.offset = f.u.clock.offset; }
    else if ((s = stream_of(f.stream, 1))) { s->has_offset = 1; s->offset = f.u.clock.offset; }
    return "clock";
  }
  if (f.type != VG_SAMPLES && f.type != VG_EVENTS && f.type != VG_MAP) return "ignored";
  if (!(s = stream_of(f.stream, 1))) return "ignored";
  if (s->has_last) {
    if (!alive(s, arrival)) { if (!(s = stream_of(f.stream, 1))) return "ignored"; }
    else if (arrival - s->last >= rx.cfg->stale) restart(s);
  }
  s->last = arrival; s->has_last = 1; s->went_stale = 0;
  if (f.type == VG_MAP) return on_map(s, &f, arrival);
  if ((f.type == VG_SAMPLES ? f.u.samples.map : f.u.events.map) == 0) {
    int kind = f.type == VG_SAMPLES ? VG_KIND_SAMPLES : VG_KIND_EVENTS;
    unsigned n = f.type == VG_SAMPLES ? f.u.samples.channels : 0, fmt = f.type == VG_SAMPLES ? f.u.samples.format : 0, c;
    if (!(s->has_map && s->map_id == 0 && s->kind == kind && s->n == n && (unsigned)s->format == fmt)) {
      s->has_map = 1; s->map_id = 0; s->kind = kind; s->n = n; s->format = (int)fmt; s->period = 0; s->ref_set = 0;
      for (c = 0; c < TR_CH; c++) { s->has_range[c] = 0; s->hold[c] = 0; s->has_rest[c] = 0; s->map_clamp[c] = 0; s->map_slew[c] = 0; }
      set_limits(s);
      fresh_playouts(s);
    }
    if (f.type == VG_SAMPLES && !f.u.samples.offsets && s->period <= 0) { /* SPEC.md 4.1: the period from two frames, deprecated */
      if (!s->ref_set) { s->ref_set = 1; s->ref_seq = f.seq; s->ref_clock = f.clock; }
      else {
        uint32_t ds = f.seq - s->ref_seq;
        double p = ds ? (f.clock - s->ref_clock) / ds : 0;
        if (ds > 0 && ds < 0x80000000u && p > 0) s->period = p;
      }
    }
    release(s, 1);
    if (timed(s, &f)) { apply(s, &f, arrival); return "data"; }
    hold(s, b, len, arrival);
    return "held";
  }
  if (!fits(s, &f)) { hold(s, b, len, arrival); return "held"; }
  apply(s, &f, arrival);
  return "data";
}

/* A samples read at receiver time now (SPEC.md 6, 6.1, 6.3): state "empty" with no values when nothing plays. */
static const char *read_at(uint16_t id, double now, double *out, int *nout) {
  tr_stream *s = stream_of(id, 0);
  float v[TR_CH];
  double off, silent;
  int st;
  unsigned c, k;
  const char *state;
  *nout = -1;
  if (!s || !s->play_live || !alive(s, now) || !off_now(s, now, &off)) return "empty";
  st = vg_playout_read(&s->play, now - off - rx.cfg->delay, v);
  if (st == VG_PLAY_EMPTY && s->has_last_raw) { memcpy(v, s->last_raw, sizeof v); st = VG_PLAY_HOLD; }
  if (st == VG_PLAY_EMPTY) return "empty";
  memcpy(s->last_raw, v, sizeof v); s->has_last_raw = 1;
  silent = s->has_last ? now - s->last : 0;
  for (c = 0; c < s->n && c < TR_CH; c++) {
    int kind = rx.cfg->fallback_kind; double value = rx.cfg->fallback_value, after = rx.cfg->stale;
    out[c] = v[c];
    for (k = 0; k < rx.cfg->nfallbacks; k++)
      if (rx.cfg->fallbacks[k].ch == (int)c) { kind = rx.cfg->fallbacks[k].kind; value = rx.cfg->fallbacks[k].value; after = rx.cfg->fallbacks[k].after; break; }
    if (silent > 0 && silent >= after) {
      if (kind == TR_FB_REST && s->has_rest[c]) out[c] = s->rest[c];
      else if (kind == TR_FB_VALUE) out[c] = value;
    }
    if (s->lim_live[c]) out[c] = vg_limit_apply(&s->lim[c], out[c], now);
  }
  *nout = (int)s->n;
  state = st == VG_PLAY_OK ? "ok" : st == VG_PLAY_HOLD ? "hold" : "gap";
  return silent >= rx.cfg->stale ? "stale" : state;
}

/* The events due by receiver time now, with lost state closed (SPEC.md 6.4). */
static size_t due_at(uint16_t id, double now, tr_out *out) {
  tr_stream *s = stream_of(id, 0);
  vg_timed_event evs[TR_OUT];
  double off, T, marks[TR_MARKS + TR_GAPS];
  size_t n, k, r = 0;
  unsigned nm = 0, i, j, kept = 0;
  if (!s || !s->ev_live || !alive(s, now) || !off_now(s, now, &off)) return 0;
  T = now - off - rx.cfg->delay;
  n = vg_events_due(&s->ev, T, evs, TR_OUT);
  if (rx.cfg->close_on_loss && s->kind == VG_KIND_EVENTS) {
    for (i = 0; i < s->nmarks; i++) marks[nm++] = s->marks[i];
    s->nmarks = 0;
    for (i = 0; i < s->ngaps; i++) { if (s->gaps[i].at <= T) marks[nm++] = s->gaps[i].at; else s->gaps[kept++] = s->gaps[i]; }
    s->ngaps = kept;
    for (i = 1; i < nm; i++) { double x = marks[i]; for (j = i; j > 0 && marks[j - 1] > x; j--) marks[j] = marks[j - 1]; marks[j] = x; }
  }
  for (i = 0, k = 0; k < n && r < TR_OUT; k++) {
    while (i < nm && marks[i] <= evs[k].t) r = closes(s, marks[i++], out, r);
    if (rx.cfg->close_on_loss && s->kind == VG_KIND_EVENTS) track(s, &evs[k].ev);
    out[r].t = evs[k].t; out[r].channel = evs[k].ev.channel; out[r].kind = evs[k].ev.kind; out[r].note = evs[k].ev.note;
    out[r].value = evs[k].ev.value; r++;
  }
  while (i < nm) r = closes(s, marks[i++], out, r);
  return r;
}

static int near(double a, double b) { double d = a - b; return d <= 1e-6 && d >= -1e-6; }

static unsigned checks, failed, pending_agree, pending_differ;

/* 1 when the step's output matches; prints the first difference of a trace. */
static int step(const tr_step *p, const char *trace, unsigned i) {
  char got[200] = "";
  int ok = 1;
  if (p->op == TR_FRAME) {
    const char *r = handle(p->bytes, p->len, p->at);
    ok = strcmp(r, p->result) == 0;
    if (!ok) snprintf(got, sizeof got, "expected %s, got %s", p->result, r);
  } else if (p->op == TR_READ) {
    double out[TR_CH];
    int n, c;
    const char *st = read_at((uint16_t)p->id, p->at, out, &n);
    if (strcmp(st, p->state) != 0) { ok = 0; snprintf(got, sizeof got, "expected state %s, got %s (%g)", p->state, st, n > 0 ? out[0] : 0.0); }
    else if ((n < 0) != (p->nvals < 0) || (n >= 0 && n != p->nvals)) { ok = 0; snprintf(got, sizeof got, "values null or count differ"); }
    else for (c = 0; c < p->nvals; c++)
      if (!near(out[c], p->vals[c])) { ok = 0; snprintf(got, sizeof got, "channel %d: expected %.9g, got %.9g", c, p->vals[c], out[c]); break; }
  } else if (p->op == TR_DUE) {
    tr_out evs[TR_OUT];
    size_t n = due_at((uint16_t)p->id, p->at, evs);
    int k;
    if ((int)n != p->nfired) { ok = 0; snprintf(got, sizeof got, "expected %d events, got %u", p->nfired, (unsigned)n); }
    else for (k = 0; k < p->nfired; k++) {
      const tr_fired *e = &p->fired[k];
      if (!near(evs[k].t, e->t) || evs[k].channel != e->channel || evs[k].kind != e->kind || evs[k].note != e->note || !near(evs[k].value, e->value)) {
        ok = 0; snprintf(got, sizeof got, "event %d: expected t %.1f ch %d kind %d, got t %.1f ch %d kind %d", k, e->t, e->channel, e->kind, evs[k].t, evs[k].channel, evs[k].kind); break;
      }
    }
  } else {
    tr_stream *s = stream_of((uint16_t)p->id, 0);
    int v[4] = { 0, 0, 0, 0 };
    if (s) { v[0] = s->play_live ? (int)s->play.size : 0; v[1] = s->ev_live ? (int)s->ev.size : 0; v[2] = (int)s->nheld; v[3] = (int)s->stale; }
    ok = !memcmp(v, p->probe, sizeof v);
    if (!ok) snprintf(got, sizeof got, "expected %d %d %d %d, got %d %d %d %d", p->probe[0], p->probe[1], p->probe[2], p->probe[3], v[0], v[1], v[2], v[3]);
  }
  if (!ok) printf("  %s step %u at %.0f: %s\n", trace, i, p->at, got);
  return ok;
}

int main(void) {
  unsigned t, defined_ok = 0, defined_n = 0, core_ok = 0, core_n = 0;
  for (t = 0; t < TR_COUNT; t++) {
    const tr_trace *tr = &tr_traces[t];
    unsigned i, bad = 0;
    memset(&rx, 0, sizeof rx);
    rx.cfg = tr;
    for (i = 0; i < tr->nsteps; i++) { checks++; if (!step(&tr->steps[i], tr->name, i)) { bad++; if (!tr->from_js) failed++; } }
    if (tr->from_js) { if (bad) pending_differ++; else pending_agree++; }
    else { defined_n++; if (!bad) defined_ok++; }
    if (!strcmp(tr->profile, "core")) { core_n++; if (!bad) core_ok++; }
    printf("%-32s %-10s %-6s %s\n", tr->name, tr->status, tr->profile, tr->from_js ? (bad ? "C differs from JS" : "C agrees with JS") : (bad ? "FAIL" : "pass"));
  }
  printf("\n%u of %u defined and limitation traces pass (%u of %u core); pending: %u agree with JS, %u differ; %u steps, %u failed\n",
         defined_ok, defined_n, core_ok, core_n, pending_agree, pending_differ, checks, failed);
  return failed ? 1 : 0;
}
