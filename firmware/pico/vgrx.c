/* vgrx.c: see vgrx.h. Follows src/receiver.mjs and src/stats.mjs; the differences are listed in README.md. */
#define VOLTERGEIST_IMPLEMENTATION
#include "vgrx.h"

#include <string.h>

static void nolock(void *ctx) { (void)ctx; }

void vgrx_config_default(vgrx_config *cfg) {
  memset(cfg, 0, sizeof *cfg);
  cfg->delay_us = VGRX_DELAY_US;
  cfg->event_late_us = 10000;
  cfg->trigger_us = 5000;
  cfg->addr = 0x60;
  cfg->mode = VG_MODE_HOLD;
}

void vgrx_init(vgrx *r, const vgrx_io *io, const vgrx_config *cfg) {
  memset(r, 0, sizeof *r);
  r->io = *io;
  if (!r->io.lock || !r->io.unlock) { r->io.lock = nolock; r->io.unlock = nolock; }
  if (cfg) r->cfg = *cfg; else vgrx_config_default(&r->cfg);
  vg_reader_init(&r->reader, r->frame_buf, sizeof r->frame_buf);
}

void vgrx_reset_link(vgrx *r) { vg_reader_init(&r->reader, r->frame_buf, sizeof r->frame_buf); }

/* ---- stats ---- */

static int64_t iabs64(int64_t x) { return x < 0 ? -x : x; }
static int seen_get(const vgrx_stats *s, int64_t e) { return (s->seen[(e % VGRX_WINDOW) / 8] >> (e % 8)) & 1; }
static void seen_set(vgrx_stats *s, int64_t e) { s->seen[(e % VGRX_WINDOW) / 8] |= (uint8_t)(1u << (e % 8)); }
static void seen_clear_to(vgrx_stats *s, int64_t to) { /* forget the slots that (highest, to] will reuse */
  int64_t e = s->highest + 1;
  if (to - s->highest > VGRX_WINDOW) e = to - VGRX_WINDOW + 1;
  for (; e <= to; e++) s->seen[(e % VGRX_WINDOW) / 8] &= (uint8_t)~(1u << (e % 8));
}
static int64_t st_extend(const vgrx_stats *s, uint32_t seq) {
  int64_t cyc, best = -1, c;
  if (!s->any) return 4294967296LL + seq;   /* the first seq goes in cycle 1, so a frame from before a wrap sorts earlier (PROTOCOL 6.2) */
  cyc = s->highest >> 32;
  for (c = cyc - 1; c <= cyc + 1; c++) {
    int64_t e = c * 4294967296LL + seq;
    if (e >= 0 && (best < 0 || iabs64(e - s->highest) < iabs64(best - s->highest))) best = e;
  }
  return best;
}
/* The extended seq when new, -1 for a repeat or anything older than the window. */
static int64_t st_add(vgrx_stats *s, uint32_t seq) {
  int64_t e = st_extend(s, seq);
  if (s->any && (e <= s->highest - VGRX_WINDOW || (e <= s->highest && seen_get(s, e)))) return -1;
  if (!s->any) { s->any = 1; s->base = s->highest = e; memset(s->seen, 0, sizeof s->seen); }
  else if (e > s->highest) { seen_clear_to(s, e); s->highest = e; }
  if (e < s->base) s->base = e;
  seen_set(s, e);
  s->received++;
  return e;
}
/* A MAP carries the stream's next seq, so trailing loss is counted. */
static void st_advance(vgrx_stats *s, uint32_t next) {
  int64_t e;
  if (!s->any) return;
  e = st_extend(s, next - 1u);
  if (e > s->highest && e - s->highest < VGRX_WINDOW) { seen_clear_to(s, e); s->highest = e; }
}
static void st_transit(vgrx_stats *s, double arrival, double clock) {
  double t = arrival - clock, d;
  if (s->has_transit) { d = t - s->last_transit; s->jitter += ((d < 0 ? -d : d) - s->jitter) / 16; }
  s->last_transit = t; s->has_transit = 1;
}
static void st_report(vgrx_stats *s, vg_report *out) {
  int64_t expected = s->any ? s->highest - s->base + 1 : 0, ei, ri, li, lost;
  ei = expected - (int64_t)s->expected_prior; ri = (int64_t)s->received - (int64_t)s->received_prior; li = ei - ri;
  s->expected_prior = (uint64_t)expected; s->received_prior = s->received;
  lost = expected - (int64_t)s->received;
  memset(out, 0, sizeof *out);
  out->fraction = (uint8_t)(ei == 0 || li <= 0 ? 0 : (li * 256) / ei > 255 ? 255 : (li * 256) / ei);
  out->lost = (int32_t)(lost > 0x7fffffff ? 0x7fffffff : lost < -0x7fffffff ? -0x7fffffff : lost);
  out->highest = (uint32_t)(s->any ? s->highest : 0);
  out->jitter = (uint32_t)(s->jitter + 0.5);
  out->late = s->late; out->late_fired = (uint16_t)s->late_fired; out->recovered = s->recovered;
}

/* ---- streams ---- */

static vgrx_stream *find(vgrx *r, uint16_t id, int create) {
  unsigned i;
  uint64_t now = r->io.now_us(r->io.ctx);
  vgrx_stream *free_slot = 0;
  for (i = 0; i < VGRX_STREAMS; i++) if (r->s[i].used && r->s[i].id == id) return &r->s[i];
  if (!create) return 0;
  for (i = 0; i < VGRX_STREAMS && !free_slot; i++) if (!r->s[i].used) free_slot = &r->s[i];
  for (i = 0; i < VGRX_STREAMS && !free_slot; i++) if (now - r->s[i].last_seen > VGRX_IDLE_US) free_slot = &r->s[i];
  if (!free_slot) { r->c.no_slot++; return 0; }
  memset(free_slot, 0, sizeof *free_slot);
  free_slot->used = 1; free_slot->id = id; free_slot->last_seen = now;
  return free_slot;
}

static void start_playout(vgrx *r, vgrx_stream *s) {
  if (s->kind == VG_KIND_SAMPLES) vg_playout_init(&s->play, s->slots, s->values, VGRX_SAMPLES, s->n, r->cfg.mode);
  else vg_events_init(&s->ev, s->evbuf, VGRX_EVENTS);
}

/* offset: add to a sender clock to get this receiver's clock. CLOCK first, else the smallest transit seen (PROTOCOL.md 6). */
static int offset_of(const vgrx *r, const vgrx_stream *s, double *off) {
  if (s->has_offset) { *off = s->offset; return 1; }
  if (r->has_offset_all) { *off = r->offset_all; return 1; }
  if (s->has_transit) { *off = s->min_transit; return 1; }
  return 0;
}

static void on_map(vgrx *r, const vg_frame *f) {
  vg_map_info_t mi;
  vg_map_channel_t ch;
  vgrx_stream *s;
  unsigned c;
  int changed;
  if (vg_map_info(f->u.map.json, f->u.map.len, &mi) != VG_OK) return;
  if (!(s = find(r, f->stream, 1))) return;
  if (mi.kind == VG_KIND_SAMPLES && mi.channels > VGRX_CHANNELS) { r->c.unsupported++; s->has_map = 0; return; }
  changed = !s->has_map || s->map_id != f->u.map.map || s->kind != mi.kind || s->n != mi.channels || s->format != mi.format;
  s->has_map = 1; s->map_id = f->u.map.map; s->kind = mi.kind; s->rate = mi.rate; s->format = mi.format; s->n = mi.channels;
  for (c = 0; c < VGRX_CHANNELS; c++) {
    s->has_range[c] = 0;
    if (c < mi.channels && vg_map_channel(f->u.map.json, f->u.map.len, c, &ch) == VG_OK && ch.has_min && ch.has_max) {
      s->has_range[c] = 1; s->min[c] = ch.min; s->max[c] = ch.max;
    }
  }
  if (changed) { s->held_len = 0; start_playout(r, s); }
  st_advance(&s->stats, f->seq);
}

static double sample_clock(const vg_frame *f, unsigned i, double period) {
  return f->clock + (f->u.samples.offsets ? (double)vg_offset(f, i) : i * period);
}

static void apply_samples(vgrx *r, vgrx_stream *s, const vg_frame *f, double arrival) {
  unsigned k = f->u.samples.count, n = f->u.samples.channels, i, c;
  double period = s->map_id == 0 ? s->period : 1e6 / s->rate, last = sample_clock(f, k - 1, period), off = 0;
  float v[VGRX_CHANNELS];
  if (!s->has_transit || arrival - last < s->min_transit) { s->min_transit = arrival - last; s->has_transit = 1; }
  st_transit(&s->stats, arrival, last);
  offset_of(r, s, &off);
  for (i = 0; i < k; i++) {
    int64_t e = st_add(&s->stats, f->seq + i);
    double t;
    if (e < 0) continue;
    if (i < f->u.samples.redundant) s->stats.recovered++;
    t = sample_clock(f, i, period);
    if (arrival - (t + off) > r->cfg.delay_us) s->stats.late++;
    for (c = 0; c < n; c++)
      v[c] = (float)vg_to_unit(vg_sample(f, i, c), f->u.samples.format, s->has_range[c], s->min[c], s->max[c]);
    vg_playout_push(&s->play, e, t, v);
  }
  s->frames++;
}

static void apply_events(vgrx *r, vgrx_stream *s, const vg_frame *f, double arrival) {
  unsigned m = f->u.events.count, i;
  vg_event ev;
  double off = 0, last;
  vg_event_at(f, m - 1, &ev);
  last = f->clock + ev.offset;
  if (!s->has_transit || arrival - last < s->min_transit) { s->min_transit = arrival - last; s->has_transit = 1; }
  st_transit(&s->stats, arrival, last);
  offset_of(r, s, &off);
  for (i = 0; i < m; i++) {
    int64_t e = st_add(&s->stats, f->seq + i);
    double t, d;
    if (e < 0) continue;
    if (i < f->u.events.redundant) s->stats.recovered++;
    vg_event_at(f, i, &ev);
    t = f->clock + ev.offset; d = arrival - (t + off);
    if (d - r->cfg.delay_us > r->cfg.event_late_us) { s->stats.late++; continue; }
    if (d > r->cfg.delay_us) s->stats.late_fired++;
    vg_events_push(&s->ev, e, t, &ev);
  }
  s->frames++;
}

static void apply(vgrx *r, vgrx_stream *s, const vg_frame *f, double arrival) {
  if (f->type == VG_SAMPLES) apply_samples(r, s, f, arrival); else apply_events(r, s, f, arrival);
}

static int timed(const vgrx_stream *s, const vg_frame *f) {
  return f->type != VG_SAMPLES || f->u.samples.offsets || f->u.samples.count == 1 || s->period > 0;
}

/* Map id 0 (PROTOCOL.md 4.1): the frame says its own shape; a regular frame of k > 1 waits for a second to time it. */
static void on_raw(vgrx *r, vgrx_stream *s, const vg_frame *f, const uint8_t *b, size_t len, double arrival) {
  int kind = f->type == VG_SAMPLES ? VG_KIND_SAMPLES : VG_KIND_EVENTS;
  if (!(s->has_map && s->map_id == 0 && s->kind == kind &&
        (kind == VG_KIND_EVENTS || (s->n == f->u.samples.channels && s->format == f->u.samples.format)))) {
    if (kind == VG_KIND_SAMPLES && f->u.samples.channels > VGRX_CHANNELS) { r->c.unsupported++; return; }
    s->has_map = 1; s->map_id = 0; s->kind = kind; s->rate = 0; s->period = 0; s->ref_set = 0; s->held_len = 0;
    s->n = kind == VG_KIND_SAMPLES ? f->u.samples.channels : 0; s->format = kind == VG_KIND_SAMPLES ? f->u.samples.format : 0;
    memset(s->has_range, 0, sizeof s->has_range);
    start_playout(r, s);
  }
  if (f->type == VG_SAMPLES && !f->u.samples.offsets && s->period <= 0) {
    if (!s->ref_set) { s->ref_set = 1; s->ref_seq = f->seq; s->ref_clock = f->clock; }
    else {
      uint32_t ds = f->seq - s->ref_seq;
      double p = ds ? (f->clock - s->ref_clock) / ds : 0;
      if (ds > 0 && ds < 0x80000000u && p > 0) s->period = p;
    }
  }
  if (s->held_len && timed(s, f)) {
    vg_frame h;
    if (vg_decode(s->held, s->held_len, &h) == VG_OK && timed(s, &h)) apply(r, s, &h, s->held_arrival);
    s->held_len = 0;
  }
  if (timed(s, f)) { apply(r, s, f, arrival); return; }
  if (s->held_len || len > sizeof s->held) r->c.stale++;
  if (len <= sizeof s->held) { memcpy(s->held, b, len); s->held_len = len; s->held_arrival = arrival; }
}

static int fits(const vgrx_stream *s, const vg_frame *f) {
  if (!s->has_map || s->map_id != (f->type == VG_SAMPLES ? f->u.samples.map : f->u.events.map)) return 0;
  if (f->type == VG_SAMPLES)
    return s->kind == VG_KIND_SAMPLES && s->n == f->u.samples.channels && s->format == f->u.samples.format;
  return s->kind == VG_KIND_EVENTS;
}

static void on_data(vgrx *r, const vg_frame *f, const uint8_t *b, size_t len, double arrival) {
  vgrx_stream *s = find(r, f->stream, 1);
  if (!s) return;
  s->last_seen = (uint64_t)arrival;
  if ((f->type == VG_SAMPLES ? f->u.samples.map : f->u.events.map) == 0) { on_raw(r, s, f, b, len, arrival); return; }
  /* src/receiver.mjs holds up to 64 frames for a map; a serial line delivers the MAP first, so these are dropped. */
  if (!fits(s, f)) { r->c.stale++; return; }
  apply(r, s, f, arrival);
}

/* ---- serial out ---- */

static void send_wrapped(vgrx *r, size_t len) {
  if (!len || !vg_stream_wrap(r->out, sizeof r->out, r->out + 2, len)) return;
  r->io.serial_write(r->io.ctx, r->out, len + 2);
}

static void pong(vgrx *r, const vg_frame *f, double arrival) {
  vg_head h;
  h.stream = f->stream; h.seq = f->seq; h.clock = (double)r->io.now_us(r->io.ctx); h.ext = 0;
  r->c.pings++;
  send_wrapped(r, vg_encode_pong(r->out + 2, sizeof r->out - 2, &h, f->clock, arrival));
}

static void on_frame(vgrx *r, const uint8_t *b, size_t len, double arrival) {
  vg_frame f;
  int st = vg_decode(b, len, &f);
  r->c.frames++;
  if (st < 0) { r->c.rejected++; r->c.last_reject = st; return; }
  if (st == VG_SKIP) { r->c.skipped++; return; }
  r->last_frame_at = (uint64_t)arrival;
  switch (f.type) {
    case VG_PING: pong(r, &f, arrival); return;
    case VG_CLOCK: {
      vgrx_stream *s;
      r->c.clocks++;
      r->io.lock(r->io.ctx);
      if (f.stream == 0) { r->has_offset_all = 1; r->offset_all = f.u.clock.offset; }
      else if ((s = find(r, f.stream, 1))) { s->has_offset = 1; s->offset = f.u.clock.offset; }
      r->io.unlock(r->io.ctx);
      return;
    }
    case VG_MAP: r->io.lock(r->io.ctx); on_map(r, &f); r->io.unlock(r->io.ctx); return;
    case VG_SAMPLES: case VG_EVENTS: r->io.lock(r->io.ctx); on_data(r, &f, b, len, arrival); r->io.unlock(r->io.ctx); return;
    default: return; /* HELLO, PONG, REPORT: nothing for a receiver to do */
  }
}

void vgrx_feed(vgrx *r, const uint8_t *data, size_t len) {
  double arrival = (double)r->io.now_us(r->io.ctx);
  r->c.bytes += (uint32_t)len;
  while (len && !r->reader.error) {
    const uint8_t *fr; size_t fl;
    size_t used = vg_reader_feed(&r->reader, data, len, &fr, &fl);
    data += used; len -= used;
    if (fr) on_frame(r, fr, fl, arrival);
    if (r->reader.error) r->c.link_errors++;
    if (!used) break;
  }
}

/* ---- playout ---- */

unsigned vgrx_dac_code(double x, double min, double max) {
  double t = max == min ? 0 : (x - min) / (max - min);
  if (t >= 1) return 4095;
  return t > 0 ? (unsigned)(t * 4095 + 0.5) : 0; /* Math.round for t > 0; NaN lands at 0 */
}

void vgrx_tick(vgrx *r) {
  double now = (double)r->io.now_us(r->io.ctx), off;
  float out[VGRX_CHANNELS];
  uint16_t codes[VGRX_DACS];
  unsigned ncodes = 0, i, c;
  int have = 0, dac = -1;
  vg_timed_event due[VGRX_DUE_MAX];
  size_t ndue = 0;
  r->io.lock(r->io.ctx);
  for (i = 0; i < VGRX_STREAMS; i++) {
    vgrx_stream *s = &r->s[i];
    double T;
    if (s->used && now - (double)s->last_seen > VGRX_IDLE_US) { s->used = 0; continue; }
    if (!s->used || !s->has_map || !offset_of(r, s, &off)) continue;
    T = now - off - r->cfg.delay_us;
    if (s->kind == VG_KIND_SAMPLES) {
      /* The first samples stream heard lately drives the DAC; others are still read so their buffers drain. */
      if (vg_playout_read(&s->play, T, out) != VG_PLAY_EMPTY && dac < 0 && now - (double)s->last_seen < VGRX_DAC_QUIET_US) {
        dac = (int)i; have = 1;
        ncodes = s->n < VGRX_DACS ? s->n : VGRX_DACS;
        for (c = 0; c < ncodes; c++)
          codes[c] = (uint16_t)vgrx_dac_code(out[c], s->has_range[c] ? s->min[c] : -1, s->has_range[c] ? s->max[c] : 1);
      }
    } else ndue += vg_events_due(&s->ev, T, due + ndue, VGRX_DUE_MAX - ndue);
  }
  r->io.unlock(r->io.ctx);

  for (c = 0; c < VGRX_GATES; c++)
    if (r->trig_off[c] > 0 && now >= r->trig_off[c]) { r->io.gate(r->io.ctx, c, 0); r->trig_off[c] = 0; }
  for (i = 0; i < ndue; i++) {
    const vg_event *e = &due[i].ev;
    if (e->channel >= VGRX_GATES) continue;
    r->c.gate_events++;
    if (e->kind == VG_TRIGGER) { r->io.gate(r->io.ctx, e->channel, 1); r->trig_off[e->channel] = now + r->cfg.trigger_us; continue; }
    if (e->kind == VG_GATE) r->io.gate(r->io.ctx, e->channel, e->value != 0);
    else if (e->kind == VG_NOTE_ON) r->io.gate(r->io.ctx, e->channel, 1);
    else if (e->kind == VG_NOTE_OFF) r->io.gate(r->io.ctx, e->channel, 0);
    else continue;
    r->trig_off[e->channel] = 0;
  }

  if (have) {
    int changed = !r->sent_valid || r->nsent != ncodes;
    uint8_t b[3 * VGRX_DACS];
    for (c = 0; c < ncodes && !changed; c++) changed = codes[c] != r->sent[c];
    if (!changed) return;
    /* Multi-Write (DS22187E 5.6.2): 0b01000 DAC1 DAC0 UDAC, VREF PD1 PD0 GX D11..D8, D7..D0; UDAC 0 needs no LDAC. */
    for (c = 0; c < ncodes; c++) {
      b[3 * c] = (uint8_t)(0x40 | (c << 1));
      b[3 * c + 1] = (uint8_t)((r->cfg.vref << 7) | (r->cfg.gain << 4) | (codes[c] >> 8));
      b[3 * c + 2] = (uint8_t)(codes[c] & 0xff);
    }
    if (r->io.i2c_write(r->io.ctx, r->cfg.addr, b, 3 * ncodes) == (int)(3 * ncodes)) {
      memcpy(r->sent, codes, sizeof codes); r->nsent = ncodes; r->sent_valid = 1;
      r->c.i2c_writes++; r->i2c_state = 1;
    } else { r->c.i2c_errors++; r->i2c_state = -1; } /* sent stays stale, so the next tick tries again */
  }
}

/* ---- status ---- */

static size_t put(char *o, size_t at, size_t cap, const char *s) {
  while (*s && at + 1 < cap) o[at++] = *s++;
  o[at < cap ? at : cap - 1] = 0;
  return at;
}
static size_t putu(char *o, size_t at, size_t cap, uint32_t v) {
  char d[11]; int n = 0;
  do { d[n++] = (char)('0' + v % 10); v /= 10; } while (v);
  while (n && at + 1 < cap) o[at++] = d[--n];
  o[at < cap ? at : cap - 1] = 0;
  return at;
}

/* key=value pairs, for the page to show: vgrx 1 i2c=ok writes=10 i2cerr=0 ... */
size_t vgrx_status(const vgrx *r, char *o, size_t cap) {
  size_t at = 0;
  if (!cap) return 0;
  o[0] = 0;
  at = put(o, at, cap, "vgrx 1 i2c=");
  at = put(o, at, cap, r->i2c_state > 0 ? "ok" : r->i2c_state < 0 ? "error" : "idle");
  at = put(o, at, cap, " writes="); at = putu(o, at, cap, r->c.i2c_writes);
  at = put(o, at, cap, " i2cerr="); at = putu(o, at, cap, r->c.i2c_errors);
  at = put(o, at, cap, " frames="); at = putu(o, at, cap, r->c.frames);
  at = put(o, at, cap, " rejected="); at = putu(o, at, cap, r->c.rejected);
  at = put(o, at, cap, " skipped="); at = putu(o, at, cap, r->c.skipped);
  at = put(o, at, cap, " stale="); at = putu(o, at, cap, r->c.stale);
  at = put(o, at, cap, " oversize="); at = putu(o, at, cap, r->reader.oversize);
  at = put(o, at, cap, " link="); at = put(o, at, cap, r->reader.error ? "stopped" : "ok");
  at = put(o, at, cap, " delay="); at = putu(o, at, cap, (uint32_t)(r->cfg.delay_us / 1000));
  return at;
}

void vgrx_periodic(vgrx *r) {
  uint64_t now = r->io.now_us(r->io.ctx);
  unsigned i;
  vg_head h;
  vg_report rep;
  char text[sizeof r->out - 2 - VG_HEAD - 4];
  size_t n;
  if (now < r->next_periodic) return;
  r->next_periodic = now + 1000000u;
  h.clock = (double)now; h.ext = 0;
  for (i = 0; i < VGRX_STREAMS; i++) {
    vgrx_stream *s = &r->s[i];
    if (!s->used || !s->frames) continue;
    st_report(&s->stats, &rep);
    h.stream = s->id; h.seq = r->report_seq++;
    send_wrapped(r, vg_encode_report(r->out + 2, sizeof r->out - 2, &h, &rep));
  }
  n = vgrx_status(r, text, sizeof text);
  h.stream = 0; h.seq = r->hello_seq++;
  send_wrapped(r, vg_encode_hello(r->out + 2, sizeof r->out - 2, &h, VG_ROLE_RECEIVER, (const uint8_t *)text, n));
}
