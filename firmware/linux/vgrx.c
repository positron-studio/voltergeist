/* vgrx: a voltergeist receiver for Linux (a Raspberry Pi) that drives an MCP4728, or GP8413 boards, through /dev/i2c-N.
 * UDP in, PING answered with PONG, CLOCK applied, REPORT back once a second, playout a fixed delay later through
 * c/trace-rx.h (the receiver the 38 traces run through), one write per board per update at a capped rate.
 * No allocation after start: everything is static. Build: firmware/linux/Makefile. Usage: vgrx --help. */
#define _GNU_SOURCE /* ppoll */
#define VOLTERGEIST_IMPLEMENTATION
#include "../../c/voltergeist.h"
#define TR_RX_IMPLEMENTATION
#include "../../c/trace-rx.h"

#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/i2c-dev.h>
#include <linux/i2c.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

#define DACS 4
#define GPS 8 /* GP8413 boards: one per address, 0x58 to 0x5F */
#define WINDOW 65536 /* seqs remembered per stream for loss and repeats, as src/stats.mjs */

static const char *USAGE =
  "vgrx [--port 9100] [--host 0.0.0.0] [--delay 20] [--rate 1000] [--mode hold|interpolate] [--event-late 10]\n"
  "     [--mcp4728 bus=1,addr=0x60,ref=vdd|2.048|4.096,channels=0-3,min=,max=,stream=]\n"
  "     [--gp8413 bus=1,addr=0x58,range=10|5,channels=0-1,write=pair|each,min=,max=,stream=] (once per board)\n"
  "     [--fallback hold|rest|<value>] [--fallback-ch <ch>=hold|rest|<value>[@<ms>]] (once per channel)\n"
  "     [--stale 3000] [--forget 60000] [--i2c-dry] [--i2c-log file] [--seconds 0] [--quiet]\n"
  "A UDP receiver that writes a samples stream to an MCP4728 with one Multi-Write per update, or to GP8413 boards\n"
  "(DFRobot DFR1073, 2 channels, 15 bit, 0 to 10 V) with one write per board per update.\n"
  "--gp8413 again adds a board: addr defaults to the next address and channels to the next two source channels.\n"
  "A GP8413 channel whose map unit is V gets volts as they are (clamped to the range); others map min..max to it.\n"
  "--delay ms of playout delay, --rate the most DAC updates a second, --event-late ms an event may be late and fire.\n"
  "--fallback: what every source channel does once its stream is silent for --stale ms (PROTOCOL.md 6.3): hold the\n"
  "last value (the default), go to the map's rest (hold when the map has none), or go to a value in the channel's unit\n"
  "(volts for unit V). --fallback-ch sets one source channel, after <ms> of silence (default --stale). A fallback goes\n"
  "through the same mapping, clamp and slew as a live sample. --forget ms drops a silent stream; the DAC keeps its code.\n"
  "On exit (SIGINT, SIGTERM or --seconds) a DAC written in this run gets its fallback codes once, unless every fallback\n"
  "is hold: then nothing is written and each output keeps its last code.\n"
  "--i2c-dry opens no device and counts each write as done; --i2c-log appends each write as '<us> <hex>'\n"
  "(a GP8413 write as '<us> @<addr> <hex>').\n"
  "Prints a status line once a second, and a 'vgrx done' line with the totals at the end.\n";

/* ---- options ---- */

static struct {
  int port, rate, quiet, dry, bus, interpolate, nch, ch[DACS], has_min, has_max, has_stream;
  double delay_ms, event_late_ms, seconds, min, max;
  unsigned addr, vref, gain, stream;
  const char *host, *log;
} opt = { 9100, 1000, 0, 0, 1, 0, 4, { 0, 1, 2, 3 }, 0, 0, 0, 20, 10, 0, 0, 0, 0x60, 0, 0, 0, "0.0.0.0", NULL };

static void die(const char *m) { fprintf(stderr, "vgrx: %s\n", m); exit(2); }

/* PROTOCOL.md 6.3, as createReceiver's fallback, fallbacks, stale and forget in src/receiver.mjs. Channels by index. */
static struct { int kind; double value; } fb_all = { TR_FB_HOLD, 0 };
static tr_fallback fbs[TR_CH];
static int nfb, fb_has_after[TR_CH];
static double stale_ms = 3000, forget_ms = 60000;

static void parse_fb_to(const char *s, int *kind, double *value, const char *flag) { /* hold, rest or a finite number */
  char *end;
  if (!strcmp(s, "hold")) { *kind = TR_FB_HOLD; return; }
  if (!strcmp(s, "rest")) { *kind = TR_FB_REST; return; }
  *value = strtod(s, &end);
  if (end == s || *end || !(*value > -1e9 && *value < 1e9)) { fprintf(stderr, "vgrx: %s is hold, rest or a number\n", flag); exit(2); }
  *kind = TR_FB_VALUE;
#ifdef VGRX_SABOTAGE_FB_VALUE
  *value += 0.1; /* the fallback value test must catch it */
#endif
}
static void parse_fb_ch(const char *s) { /* '<ch>=hold|rest|<value>[@<ms>]' */
  char buf[64], *eq, *at, *end;
  long ch;
  int i;
  if (strlen(s) >= sizeof buf) die("--fallback-ch too long");
  strcpy(buf, s);
  if (!(eq = strchr(buf, '='))) die("--fallback-ch is <ch>=hold|rest|<value>[@<ms>]");
  *eq = 0;
  ch = strtol(buf, &end, 10);
  if (end == buf || *end || ch < 0 || ch >= TR_CH) die("--fallback-ch: a source channel 0 to 7");
  for (i = 0; i < nfb && fbs[i].ch != (int)ch; i++) {}
  if (i == nfb) nfb++;
  memset(&fbs[i], 0, sizeof fbs[i]); fbs[i].ch = (int)ch; fb_has_after[i] = 0;
  if ((at = strchr(eq + 1, '@'))) {
    *at = 0;
    fbs[i].after = strtod(at + 1, &end) * 1000;
    if (end == at + 1 || *end || !(fbs[i].after > 0)) die("--fallback-ch: @<ms> is a time over 0");
    fb_has_after[i] = 1;
  }
  parse_fb_to(eq + 1, &fbs[i].kind, &fbs[i].value, "--fallback-ch");
}
/* The fallback a source channel gets, as tr_read picks it. */
static void fb_of(int ch, int *kind, double *value) {
  int i;
  *kind = fb_all.kind; *value = fb_all.value;
  for (i = 0; i < nfb; i++) if (fbs[i].ch == ch) { *kind = fbs[i].kind; *value = fbs[i].value; return; }
}

/* One GP8413 board (DFRobot DFR1073): two outputs, VOUT0 and VOUT1, each fed by one source channel. */
typedef struct {
  int bus, range, nch, ch[2], each, has_min, has_max, has_stream, fd, range_ok, sent_valid;
  double min, max;
  unsigned addr, stream;
  uint16_t sent[2], want[2];
} gp_board;
static gp_board gp[GPS];
static int ngp, has_mcp;

static int parse_channels(const char *s, int *out, int most) { /* '0-3', '2,3,0,1' or '1' */
  int n = 0;
  while (*s) {
    char *end;
    long a = strtol(s, &end, 10), b = a;
    if (end == s) return -1;
    if (*end == '-') { s = end + 1; b = strtol(s, &end, 10); if (end == s) return -1; }
    for (; a <= b; a++) { if (n == most || a < 0 || a >= TR_CH) return -1; out[n++] = (int)a; }
    s = end;
    if (*s == ',') s++; else if (*s) return -1;
  }
  return n;
}

/* 'bus=1,addr=0x60,ref=vdd,channels=0-3': a comma not followed by key= stays in channels, as parseMcpOptions. */
static void parse_mcp(const char *s) {
  char buf[256], *p, *q;
  if (strlen(s) >= sizeof buf) die("--mcp4728 too long");
  strcpy(buf, s);
  for (p = buf; p && *p; p = q) {
    char *eq = strchr(p, '='), *v;
    if (!eq) die("--mcp4728 takes key=value pairs");
    *eq = 0; v = eq + 1;
    for (q = v; (q = strchr(q, ',')); q++) { char *k = q + 1; while (*k >= 'a' && *k <= 'z') k++; if (*k == '=' && k > q + 1) break; }
    if (q) *q++ = 0;
    if (!strcmp(p, "bus")) opt.bus = atoi(v);
    else if (!strcmp(p, "addr")) opt.addr = (unsigned)strtoul(v, NULL, 0);
    else if (!strcmp(p, "ref")) {
      if (!strcmp(v, "vdd")) { opt.vref = 0; opt.gain = 0; }
      else if (!strcmp(v, "2.048")) { opt.vref = 1; opt.gain = 0; }
      else if (!strcmp(v, "4.096")) { opt.vref = 1; opt.gain = 1; }
      else die("--mcp4728 ref is vdd, 2.048 or 4.096");
    } else if (!strcmp(p, "channels")) { if ((opt.nch = parse_channels(v, opt.ch, DACS)) < 1) die("--mcp4728 channels: up to four source channels 0 to 7"); }
    else if (!strcmp(p, "min")) { opt.min = atof(v); opt.has_min = 1; }
    else if (!strcmp(p, "max")) { opt.max = atof(v); opt.has_max = 1; }
    else if (!strcmp(p, "stream")) { opt.stream = (unsigned)strtoul(v, NULL, 0); opt.has_stream = 1; }
    else if (!strcmp(p, "rate")) opt.rate = atoi(v);
    else { fprintf(stderr, "vgrx: --mcp4728: unknown option %s\n", p); exit(2); }
  }
  if (opt.addr < 0x60 || opt.addr > 0x67) die("--mcp4728 addr is 0x60 to 0x67");
}

/* 'bus=1,addr=0x58,range=10,channels=0-1': one board. A board left without addr or channels takes the address after
 * the previous board's and the next two source channels, so '--gp8413 addr=0x58 --gp8413 addr=0x59' gives 0-1, 2-3. */
static void parse_gp(const char *s) {
  char buf[256], *p, *q;
  gp_board *b;
  int i;
  if (ngp == GPS) die("--gp8413: at most 8 boards, one per address 0x58 to 0x5F");
  b = &gp[ngp];
  memset(b, 0, sizeof *b);
  b->bus = ngp ? gp[ngp - 1].bus : 1;
  b->addr = ngp ? gp[ngp - 1].addr + 1 : 0x58;
  b->range = 10; b->nch = 2; b->ch[0] = 2 * ngp; b->ch[1] = 2 * ngp + 1; b->fd = -1;
  if (strlen(s) >= sizeof buf) die("--gp8413 too long");
  strcpy(buf, s);
  for (p = buf; p && *p; p = q) {
    char *eq = strchr(p, '='), *v;
    if (!eq) die("--gp8413 takes key=value pairs");
    *eq = 0; v = eq + 1;
    for (q = v; (q = strchr(q, ',')); q++) { char *k = q + 1; while (*k >= 'a' && *k <= 'z') k++; if (*k == '=' && k > q + 1) break; }
    if (q) *q++ = 0;
    if (!strcmp(p, "bus")) b->bus = atoi(v);
    else if (!strcmp(p, "addr")) b->addr = (unsigned)strtoul(v, NULL, 0);
    else if (!strcmp(p, "range")) { b->range = atoi(v); if (b->range != 5 && b->range != 10) die("--gp8413 range is 5 or 10 (volts)"); }
    else if (!strcmp(p, "channels")) { if ((b->nch = parse_channels(v, b->ch, 2)) < 1) die("--gp8413 channels: one or two source channels 0 to 7, for VOUT0 and VOUT1"); }
    else if (!strcmp(p, "write")) { if (strcmp(v, "pair") && strcmp(v, "each")) die("--gp8413 write is pair or each"); b->each = !strcmp(v, "each"); }
    else if (!strcmp(p, "min")) { b->min = atof(v); b->has_min = 1; }
    else if (!strcmp(p, "max")) { b->max = atof(v); b->has_max = 1; }
    else if (!strcmp(p, "stream")) { b->stream = (unsigned)strtoul(v, NULL, 0); b->has_stream = 1; }
    else if (!strcmp(p, "rate")) opt.rate = atoi(v);
    else { fprintf(stderr, "vgrx: --gp8413: unknown option %s\n", p); exit(2); }
  }
  if (b->addr < 0x58 || b->addr > 0x5f) die("--gp8413 addr is 0x58 to 0x5F");
  if (b->ch[b->nch - 1] >= TR_CH) die("--gp8413: no source channels left for this board, give channels=");
  if (b->bus < 0 || b->bus > 99) die("--gp8413 bus is 0 to 99");
  for (i = 0; i < ngp; i++) if (gp[i].bus == b->bus && gp[i].addr == b->addr) die("--gp8413: two boards on one address");
  ngp++;
}

static void parse_args(int argc, char **argv) {
  int i;
  for (i = 1; i < argc; i++) {
    const char *a = argv[i], *v = i + 1 < argc ? argv[i + 1] : NULL;
#define TAKE (v ? (i++, v) : (die("a flag is missing its value"), ""))
    if (!strcmp(a, "--help") || !strcmp(a, "-h")) { fputs(USAGE, stdout); exit(0); }
    else if (!strcmp(a, "--port")) opt.port = atoi(TAKE);
    else if (!strcmp(a, "--host")) opt.host = TAKE;
    else if (!strcmp(a, "--delay")) opt.delay_ms = atof(TAKE);
    else if (!strcmp(a, "--rate")) opt.rate = atoi(TAKE);
    else if (!strcmp(a, "--event-late")) opt.event_late_ms = atof(TAKE);
    else if (!strcmp(a, "--mode")) { const char *m = TAKE; if (strcmp(m, "hold") && strcmp(m, "interpolate")) die("--mode is hold or interpolate"); opt.interpolate = !strcmp(m, "interpolate"); }
    else if (!strcmp(a, "--mcp4728")) { has_mcp = 1; if (v && v[0] != '-') parse_mcp(TAKE); }
    else if (!strcmp(a, "--gp8413")) parse_gp(v && v[0] != '-' ? TAKE : "");
    else if (!strcmp(a, "--fallback")) parse_fb_to(TAKE, &fb_all.kind, &fb_all.value, "--fallback");
    else if (!strcmp(a, "--fallback-ch")) parse_fb_ch(TAKE);
    else if (!strcmp(a, "--stale")) stale_ms = atof(TAKE);
    else if (!strcmp(a, "--forget")) forget_ms = atof(TAKE);
    else if (!strcmp(a, "--i2c-dry")) opt.dry = 1;
    else if (!strcmp(a, "--i2c-log")) opt.log = TAKE;
    else if (!strcmp(a, "--seconds")) opt.seconds = atof(TAKE);
    else if (!strcmp(a, "--quiet")) opt.quiet = 1;
    else { fprintf(stderr, "vgrx: unknown flag %s\n%s", a, USAGE); exit(2); }
#undef TAKE
  }
  if (has_mcp && ngp) die("--mcp4728 and --gp8413 together: one kind of DAC a run");
  if (opt.port < 1 || opt.port > 65535) die("--port is 1 to 65535");
  if (opt.rate < 1 || opt.rate > 20000) die("--rate is 1 to 20000 updates a second");
  if (!(opt.delay_ms >= 0 && opt.delay_ms <= 10000)) die("--delay is 0 to 10000 ms");
  if (!(stale_ms >= 10 && stale_ms <= 3600e3)) die("--stale is 10 to 3600000 ms");
  if (!(forget_ms > stale_ms && forget_ms <= 86400e3)) die("--forget is over --stale and at most 86400000 ms");
  for (i = 0; i < nfb; i++) {
#ifdef VGRX_SABOTAGE_FB_AFTER
    fb_has_after[i] = 0; /* @<ms> ignored: the fallback timeout test must catch it */
#endif
    if (!fb_has_after[i]) fbs[i].after = stale_ms * 1000;
    if (fbs[i].after >= forget_ms * 1000) die("--fallback-ch: @<ms> must be under --forget, which drops the stream");
  }
}

/* ---- time ---- */

static double now_us(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (double)t.tv_sec * 1e6 + (double)t.tv_nsec / 1e3;
}

/* ---- per stream: loss, late and jitter for the REPORT (src/stats.mjs streamStats), and where it came from ---- */

typedef struct {
  int used, any, has_transit, has_peer;
  uint16_t id;
  int64_t base, highest;
  uint64_t received, expected_prior, received_prior, frames;
  double jitter, last_transit;
  uint32_t late, late_fired, recovered;
  uint8_t seen[WINDOW / 8];
  struct sockaddr_in peer;
  unsigned char unit_v[TR_CH]; /* the map gives this channel unit "V" */
} stats;
static stats st[TR_STREAMS];

static stats *stats_of(uint16_t id) {
  unsigned i;
  for (i = 0; i < TR_STREAMS; i++) if (st[i].used && st[i].id == id) return &st[i];
  for (i = 0; i < TR_STREAMS; i++) if (!st[i].used || !stream_of(st[i].id, 0)) {
    memset(&st[i], 0, sizeof st[i]); st[i].used = 1; st[i].id = id; return &st[i];
  }
  return NULL;
}
static stats *stats_find(uint16_t id) {
  unsigned i;
  for (i = 0; i < TR_STREAMS; i++) if (st[i].used && st[i].id == id) return &st[i];
  return NULL;
}

/* The map JSON is validated by vg_decode before this runs, so a small scanner is enough: skip one value. */
static const uint8_t *js_ws(const uint8_t *p, const uint8_t *e) { while (p < e && (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r')) p++; return p; }
static const uint8_t *js_skip(const uint8_t *p, const uint8_t *e) {
  int depth = 0;
  do {
    if (p >= e) return e;
    if (*p == '"') { for (p++; p < e && *p != '"'; p++) if (*p == '\\' && p + 1 < e) p++; if (p < e) p++; }
    else if (*p == '{' || *p == '[') { depth++; p++; }
    else if (*p == '}' || *p == ']') { depth--; p++; }
    else if (depth && (*p == ',' || *p == ':' || *p == ' ' || *p == '\t' || *p == '\n' || *p == '\r')) p++;
    else { while (p < e && *p != ',' && *p != '}' && *p != ']' && *p != ' ' && *p != '\t' && *p != '\n' && *p != '\r') p++; }
  } while (depth > 0);
  return p;
}
/* The value of key in the object at p, or NULL. */
static const uint8_t *js_key(const uint8_t *p, const uint8_t *e, const char *key) {
  size_t kl = strlen(key);
  p = js_ws(p, e);
  if (p >= e || *p != '{') return NULL;
  for (p++;;) {
    const uint8_t *k;
    int match;
    p = js_ws(p, e);
    if (p >= e || *p != '"') return NULL;
    k = p + 1; p = js_skip(p, e);
    match = p > k && (size_t)(p - 1 - k) == kl && !memcmp(k, key, kl); /* raw bytes, escapes as written */
    p = js_ws(p, e);
    if (p >= e || *p != ':') return NULL;
    p = js_ws(p + 1, e);
    if (match) return p;
    p = js_ws(js_skip(p, e), e);
    if (p >= e || *p != ',') return NULL;
    p++;
  }
}
/* Which channels of a samples map have unit "V", as VoltergeistRX does (plugins/vcv/src/core/core.cpp, unitV). */
static void map_units(const uint8_t *json, size_t len, unsigned char *unit_v) {
  const uint8_t *e = json + len, *p = js_key(json, e, "channels");
  unsigned c;
  memset(unit_v, 0, TR_CH);
  if (!p || *p != '[') return;
  p = js_ws(p + 1, e);
  for (c = 0; p < e && *p != ']'; c++) {
    const uint8_t *u = *p == '{' ? js_key(p, e, "unit") : NULL;
    if (c < TR_CH) unit_v[c] = u && e - u >= 3 && u[0] == '"' && u[1] == 'V' && u[2] == '"';
    p = js_ws(js_skip(p, e), e);
    if (p < e && *p == ',') p = js_ws(p + 1, e);
  }
}

static int64_t st_extend(const stats *s, uint32_t seq) {
  int64_t cyc, best = -1, c;
  if (!s->any) return 4294967296LL + seq;
  cyc = s->highest >> 32;
  for (c = cyc - 1; c <= cyc + 1; c++) {
    int64_t e = c * 4294967296LL + seq, d = e - s->highest, bd = best - s->highest;
    if (e >= 0 && (best < 0 || (d < 0 ? -d : d) < (bd < 0 ? -bd : bd))) best = e;
  }
  return best;
}
static void st_clear(stats *s, int64_t to) {
  int64_t e = to - s->highest > WINDOW ? to - WINDOW + 1 : s->highest + 1;
  for (; e <= to; e++) s->seen[(e % WINDOW) >> 3] &= (uint8_t)~(1u << (e & 7));
}
static int st_add(stats *s, uint32_t seq) { /* 1 when new */
  int64_t e = st_extend(s, seq);
  if (s->any && (e <= s->highest - WINDOW || (e <= s->highest && ((s->seen[(e % WINDOW) >> 3] >> (e & 7)) & 1)))) return 0;
  if (!s->any) { s->any = 1; s->base = s->highest = e; memset(s->seen, 0, sizeof s->seen); }
  else if (e > s->highest) { st_clear(s, e); s->highest = e; }
  if (e < s->base) s->base = e;
  s->seen[(e % WINDOW) >> 3] |= (uint8_t)(1u << (e & 7));
  s->received++;
  return 1;
}
static void st_advance(stats *s, uint32_t next) { /* a MAP carries the next seq, so trailing loss is counted */
  int64_t e;
  if (!s->any) return;
  e = st_extend(s, next - 1u);
  if (e > s->highest && e - s->highest < WINDOW) { st_clear(s, e); s->highest = e; }
}
static int64_t st_lost(const stats *s) { return s->any ? s->highest - s->base + 1 - (int64_t)s->received : 0; }
static void st_report(stats *s, vg_report *out) {
  int64_t expected = s->any ? s->highest - s->base + 1 : 0, ei, li, lost = st_lost(s);
  ei = expected - (int64_t)s->expected_prior; li = ei - ((int64_t)s->received - (int64_t)s->received_prior);
  s->expected_prior = (uint64_t)expected; s->received_prior = s->received;
  memset(out, 0, sizeof *out);
  out->fraction = (uint8_t)(ei == 0 || li <= 0 ? 0 : (li * 256) / ei > 255 ? 255 : (li * 256) / ei);
  out->lost = (int32_t)(lost > 0x7fffffff ? 0x7fffffff : lost < -0x7fffffff ? -0x7fffffff : lost);
  out->highest = (uint32_t)(s->any ? s->highest : 0);
  out->jitter = (uint32_t)(s->jitter + 0.5);
  out->late = s->late; out->late_fired = (uint16_t)s->late_fired; out->recovered = s->recovered;
}

/* The offset the receiver plays this stream by, as trace-rx.h last set it. */
static int stream_offset(uint16_t id, double *off) {
  tr_stream *t = stream_of(id, 0);
  int how;
  if (!t) return 0;
  if (t->off_set) { *off = t->off_value; return 1; }
  return offset_of(t, off, &how);
}

/* Counts a data frame trace-rx.h took: new seqs, repeats recovered, late against the delay, RFC 3550 jitter. */
static void count_frame(const vg_frame *f, double arrival, const struct sockaddr_in *from) {
  stats *s = stats_of(f->stream);
  tr_stream *t = stream_of(f->stream, 0);
  double off = 0, delay = opt.delay_ms * 1000, late_ev = opt.event_late_ms * 1000, last, tr, d;
  unsigned i, k;
  if (!s || !t) return;
  s->peer = *from; s->has_peer = 1;
  if (f->type == VG_MAP) { st_advance(s, f->seq); return; }
  stream_offset(f->stream, &off);
  s->frames++;
  if (f->type == VG_SAMPLES) {
    double period = t->map_id == 0 ? t->period : t->rate > 0 ? 1e6 / t->rate : 0;
    k = f->u.samples.count;
    for (i = 0; i < k; i++) {
      double at = f->clock + (f->u.samples.offsets ? (double)vg_offset(f, i) : i * period);
      if (!st_add(s, f->seq + i)) continue;
      if (i < f->u.samples.redundant) s->recovered++;
      if (arrival - (at + off) > delay) s->late++;
    }
    last = f->clock + (f->u.samples.offsets ? (double)vg_offset(f, k - 1) : (k - 1) * period);
  } else {
    vg_event e;
    k = f->u.events.count;
    for (i = 0; i < k; i++) {
      vg_event_at(f, i, &e);
      if (!st_add(s, f->seq + i)) continue;
      if (i < f->u.events.redundant) s->recovered++;
      d = arrival - (f->clock + e.offset + off);
      if (d - delay > late_ev) s->late++; else if (d > delay) s->late_fired++;
    }
    vg_event_at(f, k - 1, &e);
    last = f->clock + e.offset;
  }
  tr = arrival - last;
  if (s->has_transit) { d = tr - s->last_transit; s->jitter += ((d < 0 ? -d : d) - s->jitter) / 16; }
  s->last_transit = tr; s->has_transit = 1;
}

/* ---- the DAC ---- */

static int i2c_fd = -1;
static FILE *i2c_log;
static struct { uint64_t writes, errors, ticks, events, overruns, ranges; int last_errno; } dac;
static uint16_t sent[DACS], want[DACS]; /* last written, last computed */
static int sent_valid;

/* dacCode in src/mcp4728.mjs: a value in min..max to 0..4095, clamped; NaN lands at 0. */
static unsigned dac_code(double x, double min, double max) {
  double t = max == min ? 0 : (x - min) / (max - min);
  if (t >= 1) return 4095;
#ifdef VGRX_SABOTAGE_ROUND
  return t > 0 ? (unsigned)(t * 4095) : 0; /* truncates: the known-values test must catch it */
#else
  return t > 0 ? (unsigned)(t * 4095 + 0.5) : 0;
#endif
}

/* One write to addr on fd. tag: log as '<us> @<addr> <hex>' (GP8413), else '<us> <hex>' (MCP4728, as before). */
static int i2c_write_to(int fd, unsigned addr, int tag, const uint8_t *b, size_t len, double now) {
  if (i2c_log) {
    size_t i;
    fprintf(i2c_log, "%.0f", now);
    if (tag) fprintf(i2c_log, " @%02x", addr);
    for (i = 0; i < len; i++) fprintf(i2c_log, " %02x", b[i]);
    fputc('\n', i2c_log);
  }
  if (opt.dry) return 1;
  {
    struct i2c_msg m;
    struct i2c_rdwr_ioctl_data d;
    m.addr = (uint16_t)addr; m.flags = 0; m.len = (uint16_t)len; m.buf = (uint8_t *)b;
    d.msgs = &m; d.nmsgs = 1;
    if (ioctl(fd, I2C_RDWR, &d) == 1) return 1;
    dac.last_errno = errno;
    return 0;
  }
}
static int i2c_write(const uint8_t *b, size_t len, double now) { return i2c_write_to(i2c_fd, opt.addr, 0, b, len, now); }

/* GP8413, from DFRobot_GP8XXX (github.com/DFRobot/DFRobot_GP8XXX at 0fcd909, DFRobot_GP8XXX.cpp and .h):
 * - range: register 0x01 (GP8XXX_CONFIG_CURRENT_REG >> 1, .h:61, .cpp:26 and :30), one byte 0x00 for 0 to 5 V or
 *   0x11 for 0 to 10 V (.cpp:23 and :29).
 * - a code: 15 bit (RESOLUTION_15_BIT 0x7FFF, .h:59; the GP8413 default, .h:224), clamped (.cpp:39 to 40),
 *   shifted left by one (.cpp:45), sent low byte then high byte (.cpp:66).
 * - VOUT0 at register 0x02 (.cpp:68), VOUT1 at 0x04 (GP8XXX_CONFIG_CURRENT_REG << 1, .cpp:70). Both: 4 bytes from
 *   0x02 (.cpp:72), so the chip steps from 0x02 to 0x04 in one transfer. The library sends the same code twice there;
 *   two different codes in that one transfer (write=pair) is INFERRED from the layout, write=each is the library's
 *   own two single channel writes.
 * - writeRegister (.cpp:76 to 90) is one plain transfer: address, register, data. store() (.cpp:92) is a bit banged
 *   sequence that saves to the chip's memory; vgrx never sends it. */
static unsigned gp_code(double x, double min, double max) { /* dacCode's map onto 0..32767 */
  double t = max == min ? 0 : (x - min) / (max - min);
  if (t >= 1) return 32767;
  return t > 0 ? (unsigned)(t * 32767 + 0.5) : 0;
}
static size_t gp_data(uint8_t reg, const uint16_t *codes, int n, uint8_t *out) {
  int i;
  out[0] = reg;
  for (i = 0; i < n; i++) {
#ifdef VGRX_SABOTAGE_GP_SHIFT
    unsigned v = codes[i]; /* not shifted: the known-values test must catch it */
#else
    unsigned v = (unsigned)codes[i] << 1;
#endif
    out[1 + 2 * i] = (uint8_t)(v & 0xff); out[2 + 2 * i] = (uint8_t)(v >> 8);
  }
  return 1 + 2 * (size_t)n;
}

/* The samples stream the DAC follows: stream= when given, else the first samples stream playing. */
static tr_stream *stream_for(int has_stream, unsigned stream) {
  unsigned i;
  if (has_stream) { tr_stream *t = stream_of((uint16_t)stream, 0); return t && t->play_live ? t : NULL; }
  for (i = 0; i < TR_STREAMS; i++) if (rx.s[i].used && rx.s[i].play_live) return &rx.s[i];
  return NULL;
}
static tr_stream *dac_stream(void) { return ngp ? stream_for(gp[0].has_stream, gp[0].stream) : stream_for(opt.has_stream, opt.stream); }

/* What an output last mapped with, so the exit write needs no stream (a forgotten one is gone). */
typedef struct { int ok, src, has_rest, clamp; double lo, hi, rest, clo, chi; } out_map;
static out_map mcp_map[DACS], gp_map[GPS][2];
static void remember(out_map *m, const tr_stream *t, int src, int n, double lo, double hi) {
  m->ok = 1; m->src = src; m->lo = lo; m->hi = hi;
  m->has_rest = src < n && t->has_rest[src]; m->rest = m->has_rest ? t->rest[src] : 0;
  m->clamp = src < n && t->map_clamp[src]; m->clo = t->map_lo[src]; m->chi = t->map_hi[src];
}
/* The value an output goes to on exit, in the channel's unit; 0 for hold (keep the code). Clamped, not slewed: one write. */
static int exit_value(const out_map *m, double *x) {
  int kind;
  fb_of(m->src, &kind, x);
  if (kind == TR_FB_HOLD || (kind == TR_FB_REST && !m->has_rest)) return 0;
  if (kind == TR_FB_REST) *x = m->rest;
  if (m->clamp) *x = *x < m->clo ? m->clo : *x > m->chi ? m->chi : *x;
  return 1;
}
static int fb_any(void) {
  int i;
  if (fb_all.kind != TR_FB_HOLD) return 1;
  for (i = 0; i < nfb; i++) if (fbs[i].kind != TR_FB_HOLD) return 1;
  return 0;
}

/* The range once, then one data write (or two, write=each). */
static int gp_write(gp_board *b, const uint16_t *codes, double now) {
  uint8_t buf[5];
  int c, ok = 1;
  if (!b->range_ok) {
    buf[0] = 0x01; buf[1] = b->range == 10 ? 0x11 : 0x00;
    if (!i2c_write_to(b->fd, b->addr, 1, buf, 2, now)) { dac.errors++; return 0; }
    b->range_ok = 1; dac.ranges++;
  }
  if (b->nch == 2 && !b->each) ok = i2c_write_to(b->fd, b->addr, 1, buf, gp_data(0x02, codes, 2, buf), now);
  else for (c = 0; c < b->nch && ok; c++) ok = i2c_write_to(b->fd, b->addr, 1, buf, gp_data(c ? 0x04 : 0x02, &codes[c], 1, buf), now);
  if (ok) { memcpy(b->sent, codes, sizeof b->sent); b->sent_valid = 1; dac.writes++; }
  else { dac.errors++; b->range_ok = 0; } /* a board that went away may come back at its power-on range */
  return ok;
}

/* Each board: its codes from its stream, then, when any changed, the range once and one data write (or two). */
static void tick_gp(double now) {
  tr_stream *seen[GPS];
  double vals[GPS][TR_CH];
  int nv[GPS], k, ns = 0, i, c;
  for (i = 0; i < ngp; i++) {
    gp_board *b = &gp[i];
    tr_stream *t = stream_for(b->has_stream, b->stream);
    stats *su;
    uint16_t codes[2] = { 0, 0 };
    int changed = !b->sent_valid;
    if (!t) continue;
    for (k = 0; k < ns && seen[k] != t; k++) {}
    if (k == ns) { seen[ns] = t; tr_read(t->id, now, vals[ns], &nv[ns]); ns++; } /* one read per stream a tick */
    if (nv[k] < 1) continue;
    su = stats_find(t->id);
    for (c = 0; c < b->nch; c++) {
      int src = b->ch[c];
      double lo, hi;
      if (b->has_min || b->has_max) {
        lo = b->has_min ? b->min : src < nv[k] && t->has_range[src] ? t->min[src] : -1;
        hi = b->has_max ? b->max : src < nv[k] && t->has_range[src] ? t->max[src] : 1;
      } else if (su && src < nv[k] && su->unit_v[src]) { lo = 0; hi = b->range; } /* volts as they are */
      else { lo = src < nv[k] && t->has_range[src] ? t->min[src] : -1; hi = src < nv[k] && t->has_range[src] ? t->max[src] : 1; }
      codes[c] = (uint16_t)gp_code(src < nv[k] ? vals[k][src] : lo, lo, hi);
      remember(&gp_map[i][c], t, src, nv[k], lo, hi);
      if (codes[c] != b->sent[c]) changed = 1;
    }
#ifdef VGRX_SABOTAGE_GP_SWAP
    if (b->nch == 2) { uint16_t x = codes[0]; codes[0] = codes[1]; codes[1] = x; } /* the known-values test must catch it */
#endif
    memcpy(b->want, codes, sizeof codes);
    if (changed) gp_write(b, codes, now);
  }
}

static int mcp_write(const uint16_t *codes, double now);
static void tick(double now) {
  double v[TR_CH];
  tr_out due[TR_OUT];
  int n = 0;
  unsigned i, c, changed;
  uint16_t codes[DACS] = { 0, 0, 0, 0 };
  tr_stream *t;
  dac.ticks++;
  for (i = 0; i < TR_STREAMS; i++) /* events drain, so their buffers never fill; gates have no pin on this receiver */
    if (rx.s[i].used && rx.s[i].ev_live) dac.events += tr_due(rx.s[i].id, now, due);
  if (ngp) { tick_gp(now); return; }
  if (!(t = dac_stream())) return;
  tr_read(t->id, now, v, &n);
  if (n < 1) return;
  for (c = 0, changed = !sent_valid; c < (unsigned)opt.nch; c++) {
    int src = opt.ch[c];
    double lo = opt.has_min ? opt.min : src < n && t->has_range[src] ? t->min[src] : -1;
    double hi = opt.has_max ? opt.max : src < n && t->has_range[src] ? t->max[src] : 1;
    codes[c] = (uint16_t)dac_code(src < n ? v[src] : lo, lo, hi);
    remember(&mcp_map[c], t, src, n, lo, hi);
    if (codes[c] != sent[c]) changed = 1;
  }
  memcpy(want, codes, sizeof codes);
  if (changed) mcp_write(codes, now);
}

/* On exit: each output written in this run goes to its fallback once (a hold output keeps its code). */
static int exit_fallbacks(double now) {
  int i, c, n = 0;
  double x;
  if (!fb_any()) return 0;
  if (!ngp && sent_valid) {
    uint16_t codes[DACS];
    memcpy(codes, sent, sizeof codes);
    for (c = 0; c < opt.nch; c++) if (mcp_map[c].ok && exit_value(&mcp_map[c], &x)) codes[c] = (uint16_t)dac_code(x, mcp_map[c].lo, mcp_map[c].hi);
    memcpy(want, codes, sizeof codes);
    n += mcp_write(codes, now);
  }
  for (i = 0; i < ngp; i++) {
    gp_board *b = &gp[i];
    uint16_t codes[2];
    if (!b->sent_valid) continue;
    memcpy(codes, b->sent, sizeof codes);
    for (c = 0; c < b->nch; c++) if (gp_map[i][c].ok && exit_value(&gp_map[i][c], &x)) codes[c] = (uint16_t)gp_code(x, gp_map[i][c].lo, gp_map[i][c].hi);
    memcpy(b->want, codes, sizeof codes);
    n += gp_write(b, codes, now);
  }
  return n;
}

static int mcp_write(const uint16_t *codes, double now) {
  uint8_t b[3 * DACS];
  unsigned c;
  /* Multi-Write (DS22187E 5.6.2): 0b01000 DAC1 DAC0 UDAC, VREF PD1 PD0 GX D11..D8, D7..D0; UDAC 0 needs no LDAC. */
  for (c = 0; c < (unsigned)opt.nch; c++) {
    b[3 * c] = (uint8_t)(0x40 | (c << 1));
    b[3 * c + 1] = (uint8_t)((opt.vref << 7) | (opt.gain << 4) | (codes[c] >> 8));
    b[3 * c + 2] = (uint8_t)(codes[c] & 0xff);
  }
  if (i2c_write(b, 3 * (size_t)opt.nch, now)) { memcpy(sent, codes, sizeof sent); sent_valid = 1; dac.writes++; return 1; }
  dac.errors++; /* sent stays stale, so the next update tries again */
  return 0;
}

/* ---- network ---- */

static int sock = -1;
static uint8_t inbuf[VG_FRAME_MAX], outbuf[256];
static struct { uint64_t frames, rejected, skipped, ignored, pings, clocks, hellos; } net;
static uint32_t report_seq;
static volatile sig_atomic_t stop;
static void on_signal(int s) { (void)s; stop = 1; }

static void send_to(const struct sockaddr_in *to, size_t len) {
  if (len) (void)sendto(sock, outbuf, len, 0, (const struct sockaddr *)to, sizeof *to);
}

static void on_datagram(size_t len, const struct sockaddr_in *from, double arrival) {
  vg_frame f;
  int r = vg_decode(inbuf, len, &f);
  net.frames++;
  if (r < 0) { net.rejected++; return; }
  if (r == VG_SKIP) { net.skipped++; return; }
  if (f.type == VG_PING) {
    vg_head h;
    h.stream = f.stream; h.seq = f.seq; h.clock = now_us(); h.ext = NULL;
    net.pings++;
    send_to(from, vg_encode_pong(outbuf, sizeof outbuf, &h, f.clock, arrival));
    return;
  }
  if (f.type == VG_HELLO) {
    if (!net.hellos++ && !opt.quiet) printf("hello from %s:%d: role %u\n", inet_ntoa(from->sin_addr), ntohs(from->sin_port), f.u.hello.role);
    return;
  }
  if (f.type == VG_CLOCK) net.clocks++;
  if (f.type != VG_CLOCK && f.type != VG_MAP && f.type != VG_SAMPLES && f.type != VG_EVENTS) { net.ignored++; return; }
  {
    const char *what = tr_handle(inbuf, len, arrival);
    if (!strcmp(what, "data") || !strcmp(what, "map")) count_frame(&f, arrival, from);
    if (!strcmp(what, "map")) { stats *s = stats_find(f.stream); if (s) map_units(f.u.map.json, f.u.map.len, s->unit_v); }
    else if (!strncmp(what, "reject", 6)) net.rejected++;
  }
}

static void reports(void) {
  unsigned i;
  for (i = 0; i < TR_STREAMS; i++) {
    stats *s = &st[i];
    vg_head h;
    vg_report rep;
    if (!s->used || !s->has_peer || !s->frames) continue;
    st_report(s, &rep);
    h.stream = s->id; h.seq = report_seq++; h.clock = now_us(); h.ext = NULL;
    send_to(&s->peer, vg_encode_report(outbuf, sizeof outbuf, &h, &rep));
  }
}

static void totals(int64_t *lost, uint64_t *late, unsigned *nstreams) {
  unsigned i;
  *lost = 0; *late = 0; *nstreams = 0;
  for (i = 0; i < TR_STREAMS; i++) if (st[i].used && st[i].frames) { *lost += st_lost(&st[i]); *late += st[i].late; ++*nstreams; }
}

/* For the status line: each stale samples stream and what each of its channels falls back to now. */
static char stale_buf[TR_STREAMS * (48 + TR_CH * 40)];
static void app(size_t *at, const char *fmt, ...) { /* appends, and stops at the end of stale_buf */
  va_list ap;
  int n;
  if (*at >= sizeof stale_buf - 1) return;
  va_start(ap, fmt);
  n = vsnprintf(stale_buf + *at, sizeof stale_buf - *at, fmt, ap);
  va_end(ap);
  if (n > 0) *at = *at + (size_t)n < sizeof stale_buf ? *at + (size_t)n : sizeof stale_buf - 1;
}
static void stale_line(double now) {
  size_t at = 0;
  unsigned i, c;
  stale_buf[0] = 0;
  for (i = 0; i < TR_STREAMS; i++) {
    tr_stream *t = &rx.s[i];
    double silent = now - t->last;
    if (!t->used || !t->play_live || !t->has_last || silent < rx.cfg->stale) continue;
    app(&at, ", stream %u stale %.1f s:", t->id, silent / 1e6);
    for (c = 0; c < t->n && c < TR_CH; c++) {
      int kind, k;
      double value, after = rx.cfg->stale;
      fb_of((int)c, &kind, &value);
      for (k = 0; k < nfb; k++) if (fbs[k].ch == (int)c) after = fbs[k].after;
      if (silent < after) app(&at, " ch%u waits %.1f s", c, (after - silent) / 1e6);
      else if (kind == TR_FB_VALUE) app(&at, " ch%u to %g", c, value);
      else if (kind == TR_FB_REST && t->has_rest[c]) app(&at, " ch%u rest %g", c, t->rest[c]);
      else app(&at, kind == TR_FB_REST ? " ch%u hold (no rest)" : " ch%u hold", c);
      if (c + 1 < t->n && c + 1 < TR_CH) app(&at, ",");
    }
  }
}

int main(int argc, char **argv) {
  static tr_config cfg;
  struct sockaddr_in a;
  struct sigaction sa;
  double start, next_tick, next_second, period;
  uint64_t w0 = 0, e0 = 0, f0 = 0;
  int i;
  parse_args(argc, argv);

  memset(&cfg, 0, sizeof cfg); /* createReceiver's defaults in src/receiver.mjs, with this build's buffer sizes */
  cfg.delay = opt.delay_ms * 1000; cfg.event_late = opt.event_late_ms * 1000; cfg.interpolate = opt.interpolate;
  cfg.max_pending = 64; cfg.cap = TR_SLOTS; cfg.event_cap = TR_EVSLOTS; cfg.close_on_loss = 1;
  cfg.stale = stale_ms * 1000; cfg.forget = forget_ms * 1000; cfg.restart_back = 1e6; cfg.offset_slew = 1000; cfg.offset_step = 1e5;
  cfg.fallback_kind = fb_all.kind; cfg.fallback_value = fb_all.value; cfg.nfallbacks = (size_t)nfb; cfg.fallbacks = fbs;
  tr_reset(&cfg);

  if (opt.log && !(i2c_log = fopen(opt.log, "a"))) { perror("vgrx: --i2c-log"); return 2; }
  if (!opt.dry && !ngp) {
    char dev[32];
    snprintf(dev, sizeof dev, "/dev/i2c-%d", opt.bus);
    if ((i2c_fd = open(dev, O_RDWR)) < 0) { fprintf(stderr, "vgrx: %s: %s (enable I2C, or add the user to the i2c group)\n", dev, strerror(errno)); return 2; }
  }
  for (i = 0; i < ngp && !opt.dry; i++) { /* one descriptor per bus, shared by the boards on it */
    char dev[32];
    int j;
    for (j = 0; j < i && gp[j].bus != gp[i].bus; j++) {}
    if (j < i) { gp[i].fd = gp[j].fd; continue; }
    snprintf(dev, sizeof dev, "/dev/i2c-%d", gp[i].bus);
    if ((gp[i].fd = open(dev, O_RDWR)) < 0) { fprintf(stderr, "vgrx: %s: %s (enable I2C, or add the user to the i2c group)\n", dev, strerror(errno)); return 2; }
  }
  if ((sock = socket(AF_INET, SOCK_DGRAM, 0)) < 0) { perror("vgrx: socket"); return 2; }
  memset(&a, 0, sizeof a);
  a.sin_family = AF_INET; a.sin_port = htons((uint16_t)opt.port);
  if (inet_pton(AF_INET, opt.host, &a.sin_addr) != 1) die("--host is an IPv4 address");
  if (bind(sock, (struct sockaddr *)&a, sizeof a) < 0) { perror("vgrx: bind"); return 2; }
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = on_signal;
  sigaction(SIGINT, &sa, NULL); sigaction(SIGTERM, &sa, NULL);

  if (!opt.quiet && !ngp)
    printf("vgrx: udp %s:%d, delay %g ms, %s, %d updates/s, mcp4728 %s bus %d addr 0x%02x, %d channels\n", opt.host, opt.port,
           opt.delay_ms, opt.interpolate ? "interpolate" : "hold", opt.rate, opt.dry ? "dry" : "on", opt.bus, opt.addr, opt.nch);
  if (!opt.quiet && ngp) {
    printf("vgrx: udp %s:%d, delay %g ms, %s, %d updates/s, gp8413 %s\n", opt.host, opt.port, opt.delay_ms,
           opt.interpolate ? "interpolate" : "hold", opt.rate, opt.dry ? "dry" : "on");
    for (i = 0; i < ngp; i++) {
      printf("vgrx: gp8413 bus %d addr 0x%02x, 0 to %d V, VOUT0 from channel %d", gp[i].bus, gp[i].addr, gp[i].range, gp[i].ch[0]);
      if (gp[i].nch > 1) printf(", VOUT1 from channel %d, %s", gp[i].ch[1], gp[i].each ? "one write a channel" : "one write a board");
      putchar('\n');
    }
  }
  fflush(stdout);
  period = 1e6 / opt.rate;
  start = now_us(); next_tick = start + period; next_second = start + 1e6;

  while (!stop) {
    double now = now_us(), wait = next_tick - now;
    struct pollfd p;
    struct timespec ts;
    p.fd = sock; p.events = POLLIN; p.revents = 0;
    if (wait < 0) wait = 0;
    ts.tv_sec = (time_t)(wait / 1e6); ts.tv_nsec = (long)((wait - (double)ts.tv_sec * 1e6) * 1e3);
    if (ppoll(&p, 1, &ts, NULL) > 0 && (p.revents & POLLIN)) {
      int k;
      for (k = 0; k < 256; k++) {
        struct sockaddr_in from;
        socklen_t fl = sizeof from;
        ssize_t got = recvfrom(sock, inbuf, sizeof inbuf, MSG_DONTWAIT, (struct sockaddr *)&from, &fl);
        if (got < 0) break;
        on_datagram((size_t)got, &from, now_us());
      }
    }
    now = now_us();
    if (now >= next_tick) {
      tick(now);
      next_tick += period;
      if (now - next_tick > 10 * period) { dac.overruns++; next_tick = now + period; }
    }
    if (now >= next_second) {
      int64_t lost; uint64_t late; unsigned ns;
      reports();
      totals(&lost, &late, &ns);
      if (!opt.quiet) {
        char cs[8 * GPS * 16 + 64];
        size_t at = 0;
        if (!ngp) snprintf(cs, sizeof cs, "%u %u %u %u", want[0], want[1], want[2], want[3]);
        else for (i = 0, cs[0] = 0; i < ngp; i++)
          at += (size_t)snprintf(cs + at, sizeof cs - at, gp[i].nch > 1 ? "%s%02x:%u,%u" : "%s%02x:%u", i ? " " : "", gp[i].addr, gp[i].want[0], gp[i].want[1]);
        stale_line(now);
        printf("vgrx %.0f s: %u streams, %llu frames/s, lost %lld, late %llu, writes %llu/s, i2c errors %llu/s (%llu total%s%s), "
               "rejected %llu, events %llu, codes %s%s\n",
               (now - start) / 1e6, ns, (unsigned long long)(net.frames - f0), (long long)lost, (unsigned long long)late,
               (unsigned long long)(dac.writes - w0), (unsigned long long)(dac.errors - e0), (unsigned long long)dac.errors,
               dac.last_errno ? ", " : "", dac.last_errno ? strerror(dac.last_errno) : "", (unsigned long long)net.rejected,
               (unsigned long long)dac.events, cs, stale_buf);
        fflush(stdout);
      }
      w0 = dac.writes; e0 = dac.errors; f0 = net.frames;
      next_second += 1e6;
      if (opt.seconds > 0 && now - start >= opt.seconds * 1e6) break;
    }
  }
  {
    int64_t lost; uint64_t late; unsigned ns;
    int held[4] = { 0, 0, 0, 0 }, exits = exit_fallbacks(now_us());
    tr_stream *t = dac_stream();
    if (exits && !opt.quiet) {
      printf("vgrx exit: fallback written, codes");
      if (!ngp) printf(" %u %u %u %u", want[0], want[1], want[2], want[3]);
      for (i = 0; i < ngp; i++) printf(gp[i].nch > 1 ? " %02x:%u,%u" : " %02x:%u", gp[i].addr, gp[i].want[0], gp[i].want[1]);
      putchar('\n');
    }
    if (t) tr_probe(t->id, held);
    totals(&lost, &late, &ns);
    printf("vgrx done seconds=%.1f streams=%u frames=%llu rejected=%llu pings=%llu clocks=%llu lost=%lld late=%llu "
           "writes=%llu i2cerr=%llu events=%llu ticks=%llu overruns=%llu held=%d exitwrites=%d",
           (now_us() - start) / 1e6, ns, (unsigned long long)net.frames, (unsigned long long)net.rejected,
           (unsigned long long)net.pings, (unsigned long long)net.clocks, (long long)lost, (unsigned long long)late,
           (unsigned long long)dac.writes, (unsigned long long)dac.errors, (unsigned long long)dac.events,
           (unsigned long long)dac.ticks, (unsigned long long)dac.overruns, held[2], exits);
    if (ngp) printf(" ranges=%llu", (unsigned long long)dac.ranges);
    putchar('\n');
  }
  if (i2c_log) fclose(i2c_log);
  if (i2c_fd >= 0) close(i2c_fd);
  for (i = 0; i < ngp; i++) { int j; for (j = 0; j < i && gp[j].fd != gp[i].fd; j++) {} if (j == i && gp[i].fd >= 0) close(gp[i].fd); }
  close(sock);
  return 0;
}
