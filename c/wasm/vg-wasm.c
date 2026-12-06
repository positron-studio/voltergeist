/* voltergeist.h and the trace receiver (trace-rx.h) as a freestanding wasm32 module with no imports, for src/wasm.mjs.
 * Buffers are static: JS writes into input/numbers, calls an export, reads output/encoded. One decoded frame and one
 * receiver at a time per instance. Build: see c/wasm/build.sh (clang --target=wasm32 -nostdlib -mbulk-memory). */
#define VOLTERGEIST_IMPLEMENTATION
#include "../voltergeist.h"
#define TR_RX_IMPLEMENTATION
#include "../trace-rx.h"

#define EXPORT(name) __attribute__((export_name(name)))

/* With -mbulk-memory these builtins lower to memory.copy and memory.fill, not to calls back into themselves. */
void *memcpy(void *d, const void *s, size_t n) { return __builtin_memcpy(d, s, n); }
void *memmove(void *d, const void *s, size_t n) { return __builtin_memmove(d, s, n); }
void *memset(void *d, int c, size_t n) { return __builtin_memset(d, c, n); }
int memcmp(const void *a, const void *b, size_t n) {
  const unsigned char *x = a, *y = b;
  for (; n; n--, x++, y++) if (*x != *y) return *x - *y;
  return 0;
}
size_t strlen(const char *s) { size_t n = 0; while (s[n]) n++; return n; }
/* clang turns strchr on a constant string into memchr, so that is needed too. */
void *memchr(const void *s, int c, size_t n) {
  const unsigned char *p = s;
  for (; n; n--, p++) if (*p == (unsigned char)c) return (void *)p;
  return NULL;
}
char *strchr(const char *s, int c) {
  for (;; s++) { if (*s == (char)c) return (char *)s; if (!*s) return NULL; }
}

enum { W_NUMS = 16384, W_OUT = TR_OUT * 5 };
static uint8_t in_buf[VG_FRAME_MAX], enc_buf[VG_FRAME_MAX];
static double nums[W_NUMS], out[W_OUT];
static float f32[W_NUMS];
static int32_t ints[W_NUMS];
static vg_event evs[255];
static vg_frame frame;
static tr_config cfg;
static tr_fallback fbs[TR_CH];
static tr_limit lims[TR_CH];
static int nvals;

EXPORT("input") uint8_t *w_input(void) { return in_buf; }
EXPORT("encoded") uint8_t *w_encoded(void) { return enc_buf; }
EXPORT("numbers") double *w_numbers(void) { return nums; }
EXPORT("output") double *w_output(void) { return out; }

EXPORT("decode") int w_decode(size_t len) { return vg_decode(in_buf, len, &frame); }
EXPORT("status_name") const char *w_status_name(int st) { return vg_status_name(st); }
/* The decoded frame's fields into output, by type: header, then samples (map n format k r irregular), events
 * (map m r), map (map len json-offset), clock (offset rtt). Returns how many numbers were written. */
EXPORT("frame_info") int w_frame_info(void) {
  int n = 5;
  out[0] = frame.type; out[1] = frame.flags; out[2] = frame.stream; out[3] = frame.seq; out[4] = frame.clock;
  if (frame.type == VG_SAMPLES) {
    out[5] = frame.u.samples.map; out[6] = frame.u.samples.channels; out[7] = frame.u.samples.format;
    out[8] = frame.u.samples.count; out[9] = frame.u.samples.redundant; out[10] = frame.u.samples.offsets != NULL; n = 11;
  } else if (frame.type == VG_EVENTS) {
    out[5] = frame.u.events.map; out[6] = frame.u.events.count; out[7] = frame.u.events.redundant; n = 8;
  } else if (frame.type == VG_MAP) {
    out[5] = frame.u.map.map; out[6] = frame.u.map.len; out[7] = (double)(frame.u.map.json - in_buf); n = 8;
  } else if (frame.type == VG_CLOCK) {
    out[5] = frame.u.clock.offset; out[6] = frame.u.clock.rtt; n = 7;
  }
  return n;
}
/* Every sample of the decoded SAMPLES frame into numbers: k x n raw values, sample major,
 * then k offsets when the I flag is set. Returns the count of values. */
EXPORT("samples") int w_samples(void) {
  unsigned k = frame.u.samples.count, ch = frame.u.samples.channels, i, c, j = 0;
  for (i = 0; i < k; i++) for (c = 0; c < ch; c++) nums[j++] = vg_sample(&frame, i, c);
  if (frame.u.samples.offsets) for (i = 0; i < k; i++) nums[j + i] = vg_offset(&frame, i);
  return (int)j;
}
/* Every event of the decoded EVENTS frame into numbers, five per event: offset channel kind note value. */
EXPORT("events") int w_events(void) {
  unsigned i;
  for (i = 0; i < frame.u.events.count; i++) {
    vg_event e;
    vg_event_at(&frame, i, &e);
    nums[5 * i] = e.offset; nums[5 * i + 1] = e.channel; nums[5 * i + 2] = e.kind; nums[5 * i + 3] = e.note; nums[5 * i + 4] = e.value;
  }
  return (int)frame.u.events.count;
}
EXPORT("to_unit") double w_to_unit(double raw, int format, int has_range, double min, double max) {
  return vg_to_unit(raw, format, has_range, min, max);
}

/* numbers holds k x n values (sample major), then k offsets when irregular. Returns the frame length in encoded, or 0. */
EXPORT("encode_samples") size_t w_encode_samples(int stream, double seq, double clock, int map, int channels, int format,
                                                 int count, int redundant, int irregular) {
  vg_head h;
  vg_samples_in s;
  size_t i, kn = (size_t)count * (size_t)channels;
  if (count < 1 || channels < 1 || kn + (size_t)count > W_NUMS) return 0;
  h.stream = (uint16_t)stream; h.seq = (uint32_t)seq; h.clock = clock; h.ext = NULL;
  memset(&s, 0, sizeof s);
  s.map = (uint16_t)map; s.channels = (uint8_t)channels; s.format = (uint8_t)format; s.count = (uint8_t)count;
  s.redundant = (uint8_t)redundant;
  if (format == VG_F32) { for (i = 0; i < kn; i++) f32[i] = (float)nums[i]; s.f32 = f32; }
  else { for (i = 0; i < kn; i++) ints[i] = (int32_t)nums[i]; s.ints = ints; }
  if (irregular) { for (i = 0; i < (size_t)count; i++) ints[W_NUMS - count + i] = (int32_t)nums[kn + i]; s.offsets = ints + W_NUMS - count; }
  return vg_encode_samples(enc_buf, sizeof enc_buf, &h, &s);
}
/* numbers holds count events, five numbers each: offset channel kind note value. */
EXPORT("encode_events") size_t w_encode_events(int stream, double seq, double clock, int map, int count, int redundant) {
  vg_head h;
  int i;
  if (count < 1 || count > 255) return 0;
  h.stream = (uint16_t)stream; h.seq = (uint32_t)seq; h.clock = clock; h.ext = NULL;
  for (i = 0; i < count; i++) {
    evs[i].offset = (int32_t)nums[5 * i]; evs[i].channel = (uint8_t)nums[5 * i + 1]; evs[i].kind = (uint8_t)nums[5 * i + 2];
    evs[i].note = (uint16_t)nums[5 * i + 3]; evs[i].value = (float)nums[5 * i + 4];
  }
  return vg_encode_events(enc_buf, sizeof enc_buf, &h, (uint16_t)map, (uint8_t)redundant, evs, (size_t)count);
}

/* The receiver. rx_fallback and rx_limit fill slots i; rx_reset then takes the first nfallbacks and nlimits. */
EXPORT("rx_fallback") void w_rx_fallback(int i, int ch, int kind, double value, double after) {
  if (i < 0 || i >= TR_CH) return;
  fbs[i].ch = ch; fbs[i].kind = kind; fbs[i].value = value; fbs[i].after = after;
}
EXPORT("rx_limit") void w_rx_limit(int i, int ch, int has_clamp, double lo, double hi, double slew, int has_start, double start) {
  if (i < 0 || i >= TR_CH) return;
  lims[i].ch = ch; lims[i].has_clamp = has_clamp; lims[i].lo = lo; lims[i].hi = hi; lims[i].slew = slew;
  lims[i].has_start = has_start; lims[i].start = start;
}
EXPORT("rx_reset") void w_rx_reset(double delay, double event_late, int interpolate, int max_pending, int cap, int event_cap,
                                   int close_on_loss, double stale, double forget, double restart_back, double offset_slew,
                                   double offset_step, int fallback_kind, double fallback_value, int nfallbacks, int nlimits) {
  cfg.delay = delay; cfg.event_late = event_late; cfg.interpolate = interpolate; cfg.max_pending = max_pending;
  cfg.cap = cap < 1 ? 1 : cap > TR_SLOTS ? TR_SLOTS : cap;  /* the receiver's buffers are fixed: TR_SLOTS, TR_EVSLOTS */
  cfg.event_cap = event_cap < 1 ? 1 : event_cap > TR_EVSLOTS ? TR_EVSLOTS : event_cap;
  cfg.close_on_loss = close_on_loss; cfg.stale = stale; cfg.forget = forget; cfg.restart_back = restart_back;
  cfg.offset_slew = offset_slew; cfg.offset_step = offset_step; cfg.fallback_kind = fallback_kind; cfg.fallback_value = fallback_value;
  cfg.nfallbacks = nfallbacks < 0 ? 0 : nfallbacks > TR_CH ? TR_CH : (size_t)nfallbacks; cfg.fallbacks = fbs;
  cfg.nlimits = nlimits < 0 ? 0 : nlimits > TR_CH ? TR_CH : (size_t)nlimits; cfg.limits = lims;
  tr_reset(&cfg);
}
EXPORT("rx_handle") const char *w_rx_handle(size_t len, double at) { return tr_handle(in_buf, len, at); }
/* A read's state; its values (rx_nvals of them, -1 for none) are in output. */
EXPORT("rx_read") const char *w_rx_read(int id, double now) { return tr_read((uint16_t)id, now, out, &nvals); }
EXPORT("rx_nvals") int w_rx_nvals(void) { return nvals; }
/* The events due into output, five numbers each: t channel kind note value. */
EXPORT("rx_due") int w_rx_due(int id, double now) {
  tr_out e[TR_OUT];
  size_t n = tr_due((uint16_t)id, now, e), i;
  for (i = 0; i < n; i++) { out[5 * i] = e[i].t; out[5 * i + 1] = e[i].channel; out[5 * i + 2] = e[i].kind; out[5 * i + 3] = e[i].note; out[5 * i + 4] = e[i].value; }
  return (int)n;
}
EXPORT("rx_probe") void w_rx_probe(int id) {
  int v[4];
  tr_probe((uint16_t)id, v);
  out[0] = v[0]; out[1] = v[1]; out[2] = v[2]; out[3] = v[3];
}
