/* Behavioural conformance traces (SPEC.md 8.1) through a minimal receiver written from SPEC.md over the C core:
 * vg_decode, vg_map_info, vg_playout and vg_event_playout. The receiver logic here (streams, held frames, seq
 * extension and repeats, map id 0, offsets, the late event rule) is a test harness, not part of voltergeist.h.
 * Defined and limitation traces are checked against their hand-written expectations; pending traces against what the
 * JavaScript reference observed, reported as agree or differ. Exits 1 on a failed defined or limitation trace.
 * Build: cc -std=c99 -Wall -Wextra -Wpedantic -Werror -O2 -o trace trace.c && ./trace
 * -DTR_SABOTAGE puts the first seq in cycle 0 instead of 1, which the reordered wrap trace must catch. */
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

typedef struct { size_t len; double arrival; uint8_t bytes[TR_FRAME_MAX]; } tr_held;
typedef struct {
  int used; uint16_t id;
  int has_map, kind, format, has_range[TR_CH]; uint16_t map_id; unsigned n; double rate, min[TR_CH], max[TR_CH];
  double period; int ref_set; uint32_t ref_seq; double ref_clock;
  int any; int64_t highest; int64_t seen[TR_SEEN]; unsigned nseen;
  int has_offset; double offset; int has_transit; double min_transit;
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
  for (i = 0; i < TR_STREAMS; i++) if (!rx.s[i].used) { memset(&rx.s[i], 0, sizeof rx.s[i]); rx.s[i].used = 1; rx.s[i].id = id; return &rx.s[i]; }
  return NULL;
}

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

static int offset_of(const tr_stream *s, double *off) {
  if (s->has_offset) { *off = s->offset; return 1; }
  if (rx.has_offset) { *off = rx.offset; return 1; }
  if (s->has_transit) { *off = s->min_transit; return 1; }
  return 0;
}

static void fresh_playouts(tr_stream *s) {
  s->play_live = s->kind == VG_KIND_SAMPLES; s->ev_live = s->kind == VG_KIND_EVENTS;
  if (s->play_live) vg_playout_init(&s->play, s->slots, s->values, (size_t)rx.cfg->cap, s->n, rx.cfg->interpolate ? VG_MODE_INTERPOLATE : VG_MODE_HOLD);
  if (s->ev_live) vg_events_init(&s->ev, s->evbuf, (size_t)rx.cfg->event_cap);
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
    transit(s, arrival, CLOCK_AT(k - 1));
    offset_of(s, &off);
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
    transit(s, arrival, f->clock + e0.offset);
    offset_of(s, &off);
    for (i = 0; i < m; i++) {
      vg_event e;
      int64_t q = add_seq(s, f->seq + i);
      double t;
      if (q < 0) continue;
      vg_event_at(f, i, &e);
      t = f->clock + e.offset;
      if (arrival - (t + off) - rx.cfg->delay > rx.cfg->event_late) continue; /* SPEC.md 6: too late, dropped */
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
  if (f.type == VG_MAP) {
    vg_map_info_t mi;
    unsigned c;
    int changed;
    vg_map_info(f.u.map.json, f.u.map.len, &mi);
    changed = !s->has_map || s->map_id != f.u.map.map || s->kind != mi.kind;
    s->has_map = 1; s->map_id = f.u.map.map; s->kind = mi.kind; s->rate = mi.rate; s->format = mi.format; s->n = mi.channels;
    for (c = 0; c < mi.channels && c < TR_CH; c++) {
      vg_map_channel_t ch;
      vg_map_channel(f.u.map.json, f.u.map.len, c, &ch);
      s->has_range[c] = ch.has_min && ch.has_max; s->min[c] = ch.min; s->max[c] = ch.max;
    }
    if (changed || (!s->play_live && !s->ev_live)) fresh_playouts(s); /* SPEC.md 4.3 Lifecycle */
    advance(s, f.seq);
    release(s, 0);
    return "map";
  }
  if ((f.type == VG_SAMPLES ? f.u.samples.map : f.u.events.map) == 0) {
    int kind = f.type == VG_SAMPLES ? VG_KIND_SAMPLES : VG_KIND_EVENTS;
    unsigned n = f.type == VG_SAMPLES ? f.u.samples.channels : 0, fmt = f.type == VG_SAMPLES ? f.u.samples.format : 0, c;
    if (!(s->has_map && s->map_id == 0 && s->kind == kind && s->n == n && (unsigned)s->format == fmt)) {
      s->has_map = 1; s->map_id = 0; s->kind = kind; s->n = n; s->format = (int)fmt; s->period = 0; s->ref_set = 0;
      for (c = 0; c < TR_CH; c++) s->has_range[c] = 0;
      fresh_playouts(s);
    }
    if (f.type == VG_SAMPLES && !f.u.samples.offsets && s->period <= 0) { /* SPEC.md 4.1: the period from two frames */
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

static const char *state_name(int st) {
  return st == VG_PLAY_OK ? "ok" : st == VG_PLAY_HOLD ? "hold" : st == VG_PLAY_GAP ? "gap" : "empty";
}
static int near(double a, double b) { double d = a - b; return d <= 1e-6 && d >= -1e-6; }

static unsigned checks, failed, pending_agree, pending_differ;

/* 1 when the step's output matches; prints the first difference of a trace. */
static int step(const tr_step *p, const char *trace, unsigned i) {
  char got[160] = "";
  int ok = 1;
  if (p->op == TR_FRAME) {
    const char *r = handle(p->bytes, p->len, p->at);
    ok = strcmp(r, p->result) == 0;
    if (!ok) snprintf(got, sizeof got, "expected %s, got %s", p->result, r);
  } else if (p->op == TR_READ) {
    tr_stream *s = stream_of((uint16_t)p->id, 0);
    float out[TR_CH];
    double off;
    int st = VG_PLAY_EMPTY, c;
    if (s && s->play_live && offset_of(s, &off)) st = vg_playout_read(&s->play, p->at - off - rx.cfg->delay, out);
    if (strcmp(state_name(st), p->state) != 0) { ok = 0; snprintf(got, sizeof got, "expected state %s, got %s", p->state, state_name(st)); }
    else if ((st == VG_PLAY_EMPTY) != (p->nvals < 0)) { ok = 0; snprintf(got, sizeof got, "values null differ"); }
    else for (c = 0; st != VG_PLAY_EMPTY && c < p->nvals; c++)
      if (!near(out[c], p->vals[c])) { ok = 0; snprintf(got, sizeof got, "channel %d: expected %g, got %g", c, p->vals[c], (double)out[c]); break; }
  } else if (p->op == TR_DUE) {
    tr_stream *s = stream_of((uint16_t)p->id, 0);
    vg_timed_event evs[64];
    size_t n = 0;
    double off;
    int k;
    if (s && s->ev_live && offset_of(s, &off)) n = vg_events_due(&s->ev, p->at - off - rx.cfg->delay, evs, 64);
    if ((int)n != p->nfired) { ok = 0; snprintf(got, sizeof got, "expected %d events, got %u", p->nfired, (unsigned)n); }
    else for (k = 0; k < p->nfired; k++) {
      const tr_fired *e = &p->fired[k];
      if (!near(evs[k].t, e->t) || evs[k].ev.channel != e->channel || evs[k].ev.kind != e->kind || evs[k].ev.note != e->note || !near(evs[k].ev.value, e->value)) {
        ok = 0; snprintf(got, sizeof got, "event %d: expected t %.1f ch %d kind %d, got t %.1f ch %d kind %d", k, e->t, e->channel, e->kind, evs[k].t, evs[k].ev.channel, evs[k].ev.kind); break;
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
  unsigned t, defined_ok = 0, defined_n = 0;
  for (t = 0; t < TR_COUNT; t++) {
    const tr_trace *tr = &tr_traces[t];
    unsigned i, bad = 0;
    memset(&rx, 0, sizeof rx);
    rx.cfg = tr;
    for (i = 0; i < tr->nsteps; i++) { checks++; if (!step(&tr->steps[i], tr->name, i)) { bad++; if (!tr->from_js) failed++; } }
    if (tr->from_js) { if (bad) pending_differ++; else pending_agree++; }
    else { defined_n++; if (!bad) defined_ok++; }
    printf("%-32s %-10s %s\n", tr->name, tr->status, tr->from_js ? (bad ? "C differs from JS" : "C agrees with JS") : (bad ? "FAIL" : "pass"));
  }
  printf("\n%u of %u defined and limitation traces pass; pending: %u agree with JS, %u differ; %u steps, %u failed\n",
         defined_ok, defined_n, pending_agree, pending_differ, checks, failed);
  return failed ? 1 : 0;
}
