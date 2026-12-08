/* The C core against the golden vectors and the JavaScript reference's answers (c/vectors.h).
 * Prints a tally; exits 1 on any failure. Build: make test */
#define VOLTERGEIST_IMPLEMENTATION
#include "voltergeist.h"
#include "vectors.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned pass, fail;
static const char *where = "";

static void check(int ok, const char *what) {
  if (ok) { pass++; return; }
  fail++;
  if (fail <= 40) printf("FAIL %s: %s\n", where, what);
}
#define CHECK(x) check((x) != 0, #x)

static uint8_t buf[270000], buf2[270000]; /* a SAMPLES frame of 255 x 255 f32 is 260,124 bytes */

/* ---- valid vectors: decode every field, then encode from the expected fields and compare bytes ---- */

static void valid_one(const tv_valid *v) {
  vg_frame f;
  vg_head h;
  vg_ext ext;
  size_t n = 0;
  unsigned i, c;
  where = v->name;
  CHECK(vg_decode(v->bytes, v->len, &f) == VG_OK);
  CHECK(f.type == v->type);
  CHECK(f.stream == v->stream);
  CHECK(f.seq == v->seq);
  CHECK(f.clock == v->clock);
  CHECK(f.has_ext == v->has_ext);
  if (v->has_ext) {
    CHECK(f.ext.type == v->ext_type);
    CHECK((size_t)f.ext.words * 4 == v->ext_len);
    CHECK(v->ext_len == 0 || memcmp(f.ext.data, v->ext, v->ext_len) == 0);
  }
  h.stream = (uint16_t)v->stream; h.seq = v->seq; h.clock = v->clock; h.ext = 0;
  if (v->has_ext) { ext.type = (uint16_t)v->ext_type; ext.words = (uint16_t)(v->ext_len / 4); ext.data = v->ext; h.ext = &ext; }
  switch (v->type) {
    case VG_SAMPLES: {
      static float f32[65536]; static int32_t ints[65536]; static int32_t offs[256];
      vg_samples_in s;
      CHECK(f.u.samples.channels == v->channels);
      CHECK(f.u.samples.format == v->format);
      CHECK(f.u.samples.map == v->map);
      CHECK(f.u.samples.redundant == v->redundant);
      CHECK(f.u.samples.count == v->count);
      CHECK((f.u.samples.offsets != 0) == (v->offsets != 0));
      for (i = 0; v->offsets && i < (unsigned)v->count; i++) CHECK(vg_offset(&f, i) == v->offsets[i]);
      {
        int same = 1;
        for (i = 0; i < (unsigned)v->count; i++)
          for (c = 0; c < (unsigned)v->channels; c++) {
            double want = v->values[i * v->channels + c];
            if (vg_sample(&f, i, c) != want) same = 0;
            f32[i * v->channels + c] = (float)want; ints[i * v->channels + c] = (int32_t)want;
          }
        CHECK(same);
      }
      for (i = 0; v->offsets && i < (unsigned)v->count; i++) offs[i] = v->offsets[i];
      s.map = (uint16_t)v->map; s.channels = (uint8_t)v->channels; s.format = (uint8_t)v->format;
      s.count = (uint8_t)v->count; s.redundant = (uint8_t)v->redundant;
      s.offsets = v->offsets ? offs : 0; s.f32 = f32; s.ints = ints;
      n = vg_encode_samples(buf, sizeof buf, &h, &s);
      break;
    }
    case VG_EVENTS: {
      vg_event ev[255];
      int same = 1;
      CHECK(f.u.events.map == v->map);
      CHECK(f.u.events.redundant == v->redundant);
      CHECK(f.u.events.count == v->count);
      for (i = 0; i < (unsigned)v->count; i++) {
        const tv_event *w = &v->events[i];
        vg_event_at(&f, i, &ev[i]);
        if (ev[i].offset != w->offset || ev[i].channel != w->channel || ev[i].kind != w->kind || ev[i].note != w->note ||
            ev[i].value != w->value) same = 0;
      }
      CHECK(same);
      n = vg_encode_events(buf, sizeof buf, &h, (uint16_t)v->map, (uint8_t)v->redundant, ev, (size_t)v->count);
      break;
    }
    case VG_MIDI: {
      static vg_midi_msg msgs[255];
      int same = 1;
      CHECK(f.u.midi.redundant == v->redundant);
      CHECK(f.u.midi.count == v->count);
      for (i = 0; i < (unsigned)v->count; i++) {
        const tv_midi *w = &v->midi[i];
        vg_midi_at(&f, i, &msgs[i]);
        if (msgs[i].offset != w->offset || msgs[i].len != w->len || memcmp(msgs[i].bytes, w->bytes, w->len)) same = 0;
        if (vg_midi_check(w->bytes, w->len) != VG_OK) same = 0;
      }
      CHECK(same);
      n = vg_encode_midi(buf, sizeof buf, &h, (uint8_t)v->redundant, msgs, (size_t)v->count);
      break;
    }
    case VG_MAP:
      CHECK(f.u.map.map == v->map);
      CHECK(f.u.map.len == v->json_len);
      CHECK(memcmp(f.u.map.json, v->json, v->json_len) == 0);
      n = vg_encode_map(buf, sizeof buf, &h, (uint16_t)v->map, v->json, v->json_len);
      break;
    case VG_HELLO:
      CHECK(f.u.hello.role == v->role);
      CHECK(f.u.hello.len == v->text_len);
      CHECK(v->text_len == 0 || memcmp(f.u.hello.name, v->text, v->text_len) == 0);
      n = vg_encode_hello(buf, sizeof buf, &h, (uint8_t)v->role, v->text, v->text_len);
      break;
    case VG_PING: n = vg_encode_ping(buf, sizeof buf, &h); break;
    case VG_PONG:
      CHECK(f.u.pong.t0 == v->a);
      CHECK(f.u.pong.t1 == v->b);
      n = vg_encode_pong(buf, sizeof buf, &h, v->a, v->b);
      break;
    case VG_CLOCK:
      CHECK(f.u.clock.offset == v->a);
      CHECK(f.u.clock.rtt == v->b);
      n = vg_encode_clock(buf, sizeof buf, &h, v->a, v->b);
      break;
    case VG_REPORT: {
      vg_report r;
      CHECK(f.u.report.fraction == v->fraction);
      CHECK(f.u.report.late_fired == v->late_fired);
      CHECK(f.u.report.lost == v->lost);
      CHECK(f.u.report.highest == v->highest);
      CHECK(f.u.report.jitter == v->jitter);
      CHECK(f.u.report.late == v->late);
      CHECK(f.u.report.recovered == v->recovered);
      r.fraction = (uint8_t)v->fraction; r.late_fired = (uint16_t)v->late_fired; r.lost = v->lost; r.highest = v->highest;
      r.jitter = v->jitter; r.late = v->late; r.recovered = v->recovered;
      n = vg_encode_report(buf, sizeof buf, &h, &r);
      break;
    }
    default: CHECK(0 && "a valid vector of a type this test does not know");
  }
  check(n == v->len && memcmp(buf, v->bytes, n) == 0, "encode gives the vector's bytes");
}

/* ---- the byte stream reader over every split point ---- */

static size_t stream_frames(const uint8_t *s, size_t len, const size_t *cuts, unsigned ncuts, vg_reader *r,
                            const uint8_t **outs, size_t *lens, uint8_t *store) {
  size_t got = 0, at = 0, kept = 0;
  unsigned k;
  for (k = 0; k <= ncuts; k++) {
    size_t end = k < ncuts ? cuts[k] : len;
    while (at < end) {
      const uint8_t *fr; size_t fl;
      size_t used = vg_reader_feed(r, s + at, end - at, &fr, &fl);
      at += used;
      if (fr) { memcpy(store + kept, fr, fl); outs[got] = store + kept; lens[got++] = fl; kept += fl; }
      if (r->error || (!used && !fr)) return got;
    }
  }
  return got;
}

static void stream_tests(void) {
  static uint8_t s[20000], rbuf[70000], store[20000];
  const uint8_t *outs[64]; size_t lens[64];
  size_t total = 0, cut, cuts[3];
  unsigned i, splits_ok = 0, splits = 0;
  vg_reader r;
  where = "stream";
  for (i = 0; i < TV_VALID; i++) total += vg_stream_wrap(s + total, sizeof s - total, tv_valid_list[i].bytes, tv_valid_list[i].len);
  CHECK(total > 0);
  for (cut = 0; cut <= total; cut++) {
    size_t got, k; int ok;
    vg_reader_init(&r, rbuf, sizeof rbuf);
    cuts[0] = cut;
    got = stream_frames(s, total, cuts, 1, &r, outs, lens, store);
    ok = got == TV_VALID && !r.error && r.got == 0;
    for (k = 0; ok && k < got; k++) ok = lens[k] == tv_valid_list[k].len && memcmp(outs[k], tv_valid_list[k].bytes, lens[k]) == 0;
    splits++; splits_ok += ok;
    check(ok, "every frame back, whole and in order, at one split point");
  }
  printf("stream: %u of %u split points whole (stream of %lu bytes, %d frames)\n", splits_ok, splits, (unsigned long)total, TV_VALID);
  { /* one byte at a time */
    size_t got = 0, at, k; int ok = 1;
    vg_reader_init(&r, rbuf, sizeof rbuf);
    for (at = 0; at < total; at++) {
      const uint8_t *fr; size_t fl;
      CHECK(vg_reader_feed(&r, s + at, 1, &fr, &fl) == 1);
      if (fr) { ok = ok && got < TV_VALID && fl == tv_valid_list[got].len && memcmp(fr, tv_valid_list[got].bytes, fl) == 0; got++; }
    }
    check(ok && got == TV_VALID, "one byte at a time");
    (void)k;
  }
  { /* three chunks at many places */
    size_t a, b; int all = 1;
    for (a = 0; a < total; a += 37)
      for (b = a; b <= total; b += 53) {
        size_t got, k; int ok;
        vg_reader_init(&r, rbuf, sizeof rbuf);
        cuts[0] = a; cuts[1] = b;
        got = stream_frames(s, total, cuts, 2, &r, outs, lens, store);
        ok = got == TV_VALID;
        for (k = 0; ok && k < got; k++) ok = memcmp(outs[k], tv_valid_list[k].bytes, lens[k]) == 0;
        all = all && ok;
      }
    check(all, "three chunks");
  }
  { /* a buffer smaller than some frames: those are skipped and counted, the rest still arrive */
    size_t got, k, expect = 0; unsigned big = 0;
    vg_reader_init(&r, rbuf, 100);
    cuts[0] = total / 2;
    got = stream_frames(s, total, cuts, 1, &r, outs, lens, store);
    for (k = 0; k < TV_VALID; k++) { if (tv_valid_list[k].len > 100) big++; else expect++; }
    CHECK(big > 0);
    CHECK(got == expect);
    CHECK(r.oversize == big);
    CHECK(!r.error);
  }
  { /* a length under 16 stops the reader for good */
    static const uint8_t bad[] = { 15, 0, 1, 2, 3 };
    const uint8_t *fr; size_t fl;
    vg_reader_init(&r, rbuf, sizeof rbuf);
    CHECK(vg_reader_feed(&r, bad, sizeof bad, &fr, &fl) == 2);
    CHECK(r.error == VG_E_LENGTH);
    CHECK(fr == 0);
    CHECK(vg_reader_feed(&r, s, total, &fr, &fl) == 0 && fr == 0);
  }
  { /* wrap refuses a frame under 16 bytes or without room */
    CHECK(vg_stream_wrap(buf, sizeof buf, tv_valid_list[0].bytes, 15) == 0);
    CHECK(vg_stream_wrap(buf, tv_valid_list[0].len + 1, tv_valid_list[0].bytes, tv_valid_list[0].len) == 0);
  }
}

/* ---- random round trips ---- */

static uint32_t rs = 12345u;
static uint32_t rnd(void) { rs ^= rs << 13; rs ^= rs >> 17; rs ^= rs << 5; return rs; }
static unsigned rint_(unsigned n) { return n ? rnd() % n : 0; }
static double rclock(void) { return (double)(rnd() % 2000000000u) * 1000.0 + (double)rint_(1000) / 4.0 - 5e11; }

/* Decode, re-encode from the decoded fields, compare bytes: the frame survives both ways. */
static size_t encode_from(const vg_frame *f, uint8_t *out, size_t cap) {
  static float f32[65536]; static int32_t ints[65536], offs[256];
  vg_head h; vg_event ev[255]; size_t m = 0; unsigned i, c;
  h.stream = f->stream; h.seq = f->seq; h.clock = f->clock; h.ext = f->has_ext ? &f->ext : 0;
  switch (f->type) {
    case VG_SAMPLES: {
      vg_samples_in s;
      for (i = 0; i < f->u.samples.count; i++) {
        offs[i] = vg_offset(f, i);
        for (c = 0; c < f->u.samples.channels; c++) {
          size_t at = (size_t)i * f->u.samples.channels + c;
          if (f->u.samples.format == VG_F32) f32[at] = vg_sample_f32(f, i, c); else ints[at] = vg_sample_int(f, i, c);
        }
      }
      s.map = f->u.samples.map; s.channels = f->u.samples.channels; s.format = f->u.samples.format;
      s.count = f->u.samples.count; s.redundant = f->u.samples.redundant;
      s.offsets = f->u.samples.offsets ? offs : 0; s.f32 = f32; s.ints = ints;
      m = vg_encode_samples(out, cap, &h, &s);
      break;
    }
    case VG_EVENTS:
      for (i = 0; i < f->u.events.count; i++) vg_event_at(f, i, &ev[i]);
      m = vg_encode_events(out, cap, &h, f->u.events.map, f->u.events.redundant, ev, f->u.events.count);
      break;
    case VG_MIDI: {
      static vg_midi_msg msgs[255];
      for (i = 0; i < f->u.midi.count; i++) vg_midi_at(f, i, &msgs[i]);
      m = vg_encode_midi(out, cap, &h, f->u.midi.redundant, msgs, f->u.midi.count);
      break;
    }
    case VG_MAP: m = vg_encode_map(out, cap, &h, f->u.map.map, f->u.map.json, f->u.map.len); break;
    case VG_HELLO: m = vg_encode_hello(out, cap, &h, f->u.hello.role, f->u.hello.name, f->u.hello.len); break;
    case VG_PING: m = vg_encode_ping(out, cap, &h); break;
    case VG_PONG: m = vg_encode_pong(out, cap, &h, f->u.pong.t0, f->u.pong.t1); break;
    case VG_CLOCK: m = vg_encode_clock(out, cap, &h, f->u.clock.offset, f->u.clock.rtt); break;
    case VG_REPORT: m = vg_encode_report(out, cap, &h, &f->u.report); break;
    default: m = vg_encode_raw(out, cap, &h, f->type, f->u.unknown.data, f->u.unknown.len); break;
  }
  return m;
}

/* Decode, re-encode from the decoded fields, compare bytes: the frame survives both ways. */
static int reencode(const uint8_t *a, size_t n, vg_frame *f) {
  size_t m;
  if (vg_decode(a, n, f) < 0) return 0;
  m = encode_from(f, buf2, sizeof buf2);
  return m == n && memcmp(a, buf2, n) == 0;
}

static void random_tests(void) {
  static float f32[65536]; static int32_t ints[65536], offs[256];
  static uint8_t extdata[64], body[300];
  static const char *maps[] = {
    "{\"name\":\"desk\",\"kind\":\"samples\",\"rate\":1000,\"format\":\"f32\",\"channels\":[{\"name\":\"a\"}]}",
    "{\"name\":\"v\\u00f5re\",\"kind\":\"events\",\"channels\":[{\"name\":\"gate\",\"min\":0,\"max\":1}]}",
  };
  unsigned t, ok = 0;
  for (t = 0; t < 500; t++) {
    vg_head h; vg_ext ext; vg_frame f;
    size_t n = 0; unsigned i, type = rint_(10);
    h.stream = (uint16_t)rnd(); h.seq = rnd(); h.clock = rclock(); h.ext = 0;
    if (rint_(4) == 0) {
      ext.type = (uint16_t)rnd(); ext.words = (uint16_t)rint_(16);
      for (i = 0; i < 64; i++) extdata[i] = (uint8_t)rnd();
      ext.data = extdata; h.ext = &ext;
    }
    switch (type) {
      case 0: {
        vg_samples_in s;
        s.channels = (uint8_t)(1 + rint_(rint_(4) ? 8 : 255)); s.format = (uint8_t)(1 + rint_(3));
        s.count = (uint8_t)(1 + rint_(rint_(4) ? 12 : 255)); s.redundant = (uint8_t)(rint_(2) ? rint_(s.count / 2 + 1u) : 0);
        s.map = (uint16_t)rnd(); s.offsets = 0;
        /* stay within VG_FRAME_MAX: 16 + 4 + 60 extension bytes + 8 + 4k offsets + k x n x size */
        while (s.count > 1 && 88u + 4u * s.count + (unsigned)s.count * s.channels * vg__fmt_size(s.format) > VG_FRAME_MAX) s.count--;
        if (2u * s.redundant > s.count) s.redundant = (uint8_t)(s.count / 2);
        if (rint_(3) == 0) { offs[0] = 0; for (i = 1; i < s.count; i++) offs[i] = offs[i - 1] + (int32_t)rint_(5000); s.offsets = offs; }
        for (i = 0; i < (unsigned)s.count * s.channels; i++) {
          f32[i] = (float)((int32_t)rnd()) / 65536.0f;
          ints[i] = s.format == VG_I16 ? (int32_t)(int16_t)rnd() : ((int32_t)(rnd() << 8) >> 8);
        }
        s.f32 = f32; s.ints = ints;
        n = vg_encode_samples(buf, sizeof buf, &h, &s);
        if (n && vg_decode(buf, n, &f) == VG_OK) {
          int same = f.u.samples.channels == s.channels && f.u.samples.count == s.count && f.u.samples.format == s.format &&
                     f.u.samples.map == s.map && f.u.samples.redundant == s.redundant && f.seq == h.seq && f.clock == h.clock;
          for (i = 0; same && i < (unsigned)s.count * s.channels; i++)
            same = s.format == VG_F32 ? vg_sample_f32(&f, i / s.channels, i % s.channels) == f32[i]
                                      : vg_sample_int(&f, i / s.channels, i % s.channels) == ints[i];
          for (i = 0; same && s.offsets && i < s.count; i++) same = vg_offset(&f, i) == offs[i];
          if (!same) n = 0;
        }
        break;
      }
      case 1: {
        vg_event ev[255]; unsigned m = 1 + rint_(rint_(4) ? 6 : 255); int32_t at = 0;
        for (i = 0; i < m; i++) {
          at += (int32_t)rint_(3000);
          ev[i].offset = at; ev[i].channel = (uint8_t)rnd(); ev[i].kind = (uint8_t)(1 + rint_(255));
          ev[i].note = (uint16_t)rnd(); ev[i].value = (float)rint_(1000) / 1000.0f;
        }
        n = vg_encode_events(buf, sizeof buf, &h, (uint16_t)rnd(), (uint8_t)(rint_(2) ? rint_(m / 2 + 1) : 0), ev, m);
        if (n && vg_decode(buf, n, &f) == VG_OK) {
          int same = f.u.events.count == m;
          for (i = 0; same && i < m; i++) {
            vg_event e; vg_event_at(&f, i, &e);
            same = e.offset == ev[i].offset && e.channel == ev[i].channel && e.kind == ev[i].kind && e.note == ev[i].note && e.value == ev[i].value;
          }
          if (!same) n = 0;
        }
        break;
      }
      case 2: {
        const char *j = maps[rint_(2)];
        n = vg_encode_map(buf, sizeof buf, &h, (uint16_t)(1 + rint_(65535)), (const uint8_t *)j, strlen(j));
        if (n && (vg_decode(buf, n, &f) != VG_OK || f.u.map.len != strlen(j) || memcmp(f.u.map.json, j, strlen(j)))) n = 0;
        break;
      }
      case 3: {
        static const char *names[] = { "", "laptop", "p\xc3\xb5ld", "\xf0\x9f\x8e\xb9 keys" };
        const char *nm = names[rint_(4)];
        n = vg_encode_hello(buf, sizeof buf, &h, (uint8_t)(1 + rint_(3)), (const uint8_t *)nm, strlen(nm));
        if (n && (vg_decode(buf, n, &f) != VG_OK || f.u.hello.len != strlen(nm))) n = 0;
        break;
      }
      case 4:
        n = vg_encode_ping(buf, sizeof buf, &h);
        if (n && vg_decode(buf, n, &f) != VG_OK) n = 0;
        break;
      case 5: {
        double a = rclock(), b = rclock();
        n = vg_encode_pong(buf, sizeof buf, &h, a, b);
        if (n && (vg_decode(buf, n, &f) != VG_OK || f.u.pong.t0 != a || f.u.pong.t1 != b)) n = 0;
        break;
      }
      case 6: {
        double a = (double)(int32_t)rnd() / 8.0, b = (double)rint_(100000) / 4.0;
        n = vg_encode_clock(buf, sizeof buf, &h, a, b);
        if (n && (vg_decode(buf, n, &f) != VG_OK || f.u.clock.offset != a || f.u.clock.rtt != b)) n = 0;
        break;
      }
      case 7: {
        vg_report r;
        r.fraction = (uint8_t)rnd(); r.late_fired = (uint16_t)rnd(); r.lost = (int32_t)rnd(); r.highest = rnd();
        r.jitter = rnd(); r.late = rnd(); r.recovered = rnd();
        n = vg_encode_report(buf, sizeof buf, &h, &r);
        if (n && (vg_decode(buf, n, &f) != VG_OK || f.u.report.lost != r.lost || f.u.report.recovered != r.recovered ||
                  f.u.report.late_fired != r.late_fired || f.u.report.highest != r.highest)) n = 0;
        break;
      }
      case 8: { /* MIDI: channel messages, real time, and now and then a SysEx */
        static uint8_t store[255 * 40]; vg_midi_msg ms[255];
        unsigned m = 1 + rint_(rint_(4) ? 6 : 255), used = 0, k; int32_t at = 0;
        for (i = 0; i < m; i++) {
          uint8_t *p = store + used; unsigned kind = rint_(4), len;
          if (kind == 0) { p[0] = (uint8_t)(0x80 | rint_(0x70)); len = (unsigned)(((p[0] & 0xe0) == 0xc0) ? 2 : 3); }
          else if (kind == 1) { static const uint8_t rt[] = { 0xf8, 0xfa, 0xfb, 0xfc, 0xfe, 0xff, 0xf6 }; p[0] = rt[rint_(7)]; len = 1; }
          else if (kind == 2) { p[0] = 0xf0; len = 2 + rint_(30); p[len - 1] = 0xf7; }
          else { p[0] = (uint8_t)(0xe0 | rint_(16)); len = 3; }
          for (k = 1; k < len && !(p[0] == 0xf0 && k == len - 1); k++) p[k] = (uint8_t)(rnd() & 0x7f);
          at += (int32_t)rint_(3000);
          ms[i].offset = at; ms[i].len = (uint16_t)len; ms[i].bytes = p; used += len;
        }
        n = vg_encode_midi(buf, sizeof buf, &h, (uint8_t)(rint_(2) ? rint_(m / 2 + 1) : 0), ms, m);
        if (n && vg_decode(buf, n, &f) == VG_OK && f.u.midi.count == m) {
          for (i = 0; i < m; i++) {
            vg_midi_msg g; vg_midi_at(&f, i, &g);
            if (g.offset != ms[i].offset || g.len != ms[i].len || memcmp(g.bytes, ms[i].bytes, g.len)) { n = 0; break; }
          }
        } else n = 0;
        break;
      }
      default: {
        static const uint8_t unknown[] = { 0, 5, 9, 15, 21, 100, 255 };
        size_t len = rint_(300);
        for (i = 0; i < len; i++) body[i] = (uint8_t)rnd();
        n = vg_encode_raw(buf, sizeof buf, &h, unknown[rint_(7)], body, len);
        if (n && (vg_decode(buf, n, &f) != VG_SKIP || f.u.unknown.len != len)) n = 0;
        break;
      }
    }
    if (n && f.stream == h.stream && f.seq == h.seq && f.clock == h.clock && f.has_ext == (h.ext != 0) &&
        (!h.ext || (f.ext.type == ext.type && f.ext.words == ext.words && memcmp(f.ext.data, extdata, 4u * ext.words) == 0)) &&
        reencode(buf, n, &f))
      ok++;
    else if (fail < 40)
      printf("FAIL random %u: type case %u\n", t, type);
  }
  pass += ok; /* one check per round trip */
  if (ok < 500) fail += 500 - ok;
  printf("random: %u of 500 round trips\n", ok);
}

/* ---- the encoder refuses what a reader would reject ---- */

static void encoder_tests(void) {
  vg_head h = { 1, 0, 0, 0 };
  vg_event ev = { 0, 0, 1, 0, 1.0f };
  float x = 0.5f; int32_t offs[2] = { 5, 10 }; int32_t one = 0;
  vg_samples_in s = { 1, 1, VG_F32, 1, 0, 0, 0, 0 };
  static const char good[] = "{\"name\":\"x\",\"kind\":\"events\",\"channels\":[{\"name\":\"a\"}]}";
  float nan_ = 0.0f; uint32_t nb = 0x7fc00000u;
  where = "encoder";
  memcpy(&nan_, &nb, 4);
  s.f32 = &x;
  CHECK(vg_encode_samples(buf, sizeof buf, &h, &s) == 16 + 8 + 4);
  CHECK(vg_encode_samples(0, 0, &h, &s) == 28);
  CHECK(vg_encode_samples(buf, 27, &h, &s) == 0);
  s.f32 = &nan_; CHECK(vg_encode_samples(buf, sizeof buf, &h, &s) == 0); s.f32 = &x;
  s.redundant = 1; CHECK(vg_encode_samples(buf, sizeof buf, &h, &s) == 0); s.redundant = 0;
  s.format = 4; CHECK(vg_encode_samples(buf, sizeof buf, &h, &s) == 0); s.format = VG_F32;
  s.channels = 0; CHECK(vg_encode_samples(buf, sizeof buf, &h, &s) == 0); s.channels = 1;
  s.offsets = offs; CHECK(vg_encode_samples(buf, sizeof buf, &h, &s) == 0);
  s.offsets = &one; CHECK(vg_encode_samples(buf, sizeof buf, &h, &s) == 32);
  s.offsets = 0;
  s.format = VG_I16; s.ints = offs; offs[0] = 40000; CHECK(vg_encode_samples(buf, sizeof buf, &h, &s) == 26);
  { vg_frame f; CHECK(vg_decode(buf, 26, &f) == VG_OK && vg_sample_int(&f, 0, 0) == 32767); }
  h.clock = (double)nan_; CHECK(vg_encode_ping(buf, sizeof buf, &h) == 0); h.clock = 0;
  CHECK(vg_encode_events(buf, sizeof buf, &h, 1, 0, &ev, 1) == 32);
  CHECK(vg_encode_events(buf, sizeof buf, &h, 1, 1, &ev, 1) == 0);
  ev.kind = 0; CHECK(vg_encode_events(buf, sizeof buf, &h, 1, 0, &ev, 1) == 0); ev.kind = 1;
  ev.offset = -1; CHECK(vg_encode_events(buf, sizeof buf, &h, 1, 0, &ev, 1) == 0); ev.offset = 0;
  CHECK(vg_encode_events(buf, sizeof buf, &h, 1, 0, &ev, 0) == 0);
  CHECK(vg_encode_map(buf, sizeof buf, &h, 1, (const uint8_t *)good, strlen(good)) == 20 + strlen(good));
  CHECK(vg_encode_map(buf, sizeof buf, &h, 0, (const uint8_t *)good, strlen(good)) == 0);
  CHECK(vg_encode_map(buf, sizeof buf, &h, 1, (const uint8_t *)"{}", 2) == 0);
  CHECK(vg_encode_hello(buf, sizeof buf, &h, 0, 0, 0) == 0);
  CHECK(vg_encode_hello(buf, sizeof buf, &h, 1, (const uint8_t *)"\xc3\x28", 2) == 0);
  CHECK(vg_encode_pong(buf, sizeof buf, &h, (double)nan_, 0) == 0);
  CHECK(vg_encode_raw(buf, sizeof buf, &h, VG_SAMPLES, 0, 0) == 0);
  CHECK(vg_encode_raw(buf, sizeof buf, &h, VG_MIDI, 0, 0) == 0);
  { /* MIDI: the encoder refuses a message a reader would reject */
    static uint8_t big[VG_SYSEX_MAX + 1];
    static const uint8_t note[] = { 0x90, 60, 100 }, running[] = { 60, 100 }, sx[] = { 0xf0, 1, 2 };
    vg_midi_msg mm = { 0, 3, note };
    CHECK(vg_encode_midi(buf, sizeof buf, &h, 0, &mm, 1) == 16 + 4 + 6 + 3);
    mm.bytes = running; mm.len = 2; CHECK(vg_encode_midi(buf, sizeof buf, &h, 0, &mm, 1) == 0);
    mm.bytes = sx; mm.len = 3; CHECK(vg_encode_midi(buf, sizeof buf, &h, 0, &mm, 1) == 0);
    memset(big, 1, sizeof big); big[0] = 0xf0; big[VG_SYSEX_MAX - 1] = 0xf7;
    mm.bytes = big; mm.len = VG_SYSEX_MAX; CHECK(vg_encode_midi(buf, sizeof buf, &h, 0, &mm, 1) == 16 + 4 + 6 + VG_SYSEX_MAX);
    big[VG_SYSEX_MAX - 1] = 1; big[VG_SYSEX_MAX] = 0xf7;
    mm.len = VG_SYSEX_MAX + 1; CHECK(vg_encode_midi(buf, sizeof buf, &h, 0, &mm, 1) == 0);
    CHECK(vg_midi_check(big, VG_SYSEX_MAX + 1) == VG_E_SYSEX);
    CHECK(vg_midi_check(running, 2) == VG_E_STATUS);
    CHECK(vg_midi_check(note, 2) == VG_E_MIDI);
    mm.bytes = note; mm.len = 3; mm.offset = -1; CHECK(vg_encode_midi(buf, sizeof buf, &h, 0, &mm, 1) == 0);
    mm.offset = 0; CHECK(vg_encode_midi(buf, sizeof buf, &h, 1, &mm, 1) == 0);
  }
  CHECK(vg_encode_raw(buf, sizeof buf, &h, 9, 0, 0) == 16);
  { /* PROTOCOL.md 1.2: a frame is at most 65535 bytes, on encode and on decode */
    static float big[255 * 255];
    vg_samples_in b = { 1, 255, VG_F32, 255, 0, 0, 0, 0 };
    vg_frame f;
    b.f32 = big;
    CHECK(vg_encode_samples(0, 0, &h, &b) == 0);
    CHECK(vg_encode_samples(buf, sizeof buf, &h, &b) == 0);
    memset(buf, 0, 260124);
    buf[0] = 0x10; buf[1] = VG_SAMPLES; buf[16] = 255; buf[17] = VG_F32; buf[18] = 1; buf[20] = 255;
    CHECK(vg_decode(buf, 260124, &f) == VG_E_LENGTH);
    CHECK(vg_encode_raw(buf, sizeof buf, &h, 9, buf2, 65519) == 65535);
    CHECK(vg_decode(buf, 65535, &f) == VG_SKIP);
    CHECK(vg_encode_raw(buf, sizeof buf, &h, 9, buf2, 65520) == 0);
    CHECK(vg_decode(buf, 65536, &f) == VG_E_LENGTH);
  }
}

/* ---- the map reader, the scaling, and JSON cases answered by the JS decoder ---- */

static void map_tests(void) {
  unsigned i, agree = 0;
  vg_map_info_t info; vg_map_channel_t ch;
  where = "map";
  for (i = 0; i < TV_VALID; i++) {
    const tv_valid *v = &tv_valid_list[i];
    if (v->type != VG_MAP) continue;
    CHECK(vg_map_info(v->json, v->json_len, &info) == VG_OK);
    if (!strcmp(v->name, "map-samples")) {
      CHECK(info.kind == VG_KIND_SAMPLES && info.rate == 1000 && info.format == VG_F32 && info.channels == 2);
      CHECK(vg_map_channel(v->json, v->json_len, 0, &ch) == VG_OK);
      CHECK(ch.name_len == 5 && !memcmp(ch.name, "pitch", 5));
      CHECK(ch.has_min && ch.min == -5 && ch.has_max && ch.max == 5 && ch.has_voct && ch.voct == 1);
      CHECK(vg_map_channel(v->json, v->json_len, 1, &ch) == VG_OK && ch.min == 0 && ch.max == 10 && !ch.has_voct);
      CHECK(vg_map_channel(v->json, v->json_len, 2, &ch) == VG_E_MAP);
    } else if (!strcmp(v->name, "map-limits")) { /* clamp and slew read from the map */
      CHECK(info.kind == VG_KIND_SAMPLES && info.channels == 3);
      CHECK(vg_map_channel(v->json, v->json_len, 0, &ch) == VG_OK);
      CHECK(ch.has_clamp && ch.clamp_lo == 0 && ch.clamp_hi == 4 && ch.has_slew && ch.slew == 20);
      CHECK(vg_map_channel(v->json, v->json_len, 1, &ch) == VG_OK && ch.has_clamp && ch.clamp_lo == -1.5 && ch.clamp_hi == 10 && !ch.has_slew);
      CHECK(vg_map_channel(v->json, v->json_len, 2, &ch) == VG_OK && !ch.has_clamp && !ch.has_slew);
    } else if (!strcmp(v->name, "map-interp-rest")) { /* interp hold only for "hold"; rest read as a number */
      CHECK(info.kind == VG_KIND_SAMPLES && info.channels == 3);
      CHECK(vg_map_channel(v->json, v->json_len, 0, &ch) == VG_OK && ch.interp_hold && ch.has_rest && ch.rest == 0);
      CHECK(vg_map_channel(v->json, v->json_len, 1, &ch) == VG_OK && !ch.interp_hold && ch.has_rest && ch.rest == -1.5);
      CHECK(vg_map_channel(v->json, v->json_len, 2, &ch) == VG_OK && !ch.interp_hold && !ch.has_rest);
    } else if (!strcmp(v->name, "map-duplicate-keys")) { /* the last of each key, inside the channel too */
      CHECK(info.kind == VG_KIND_EVENTS && info.channels == 1);
      CHECK(vg_map_channel(v->json, v->json_len, 0, &ch) == VG_OK && ch.name_len == 4 && !memcmp(ch.name, "gate", 4));
    } else if (!strcmp(v->name, "map-depth-32")) { /* the deepest JSON a MAP may nest, the outer object counting 1 */
      CHECK(info.kind == VG_KIND_EVENTS && info.channels == 1);
    } else {
      CHECK(info.kind == VG_KIND_EVENTS && info.channels == 3);
    }
  }
  for (i = 0; i < TV_JSON; i++) {
    vg_frame f;
    int st = vg_decode(tv_json[i].bytes, tv_json[i].len, &f);
    int ok = !strcmp(vg_status_name(st), tv_json[i].error);
    agree += ok;
    if (!ok && fail < 40) printf("FAIL json case %u: C says %s, JS says %s\n", i, vg_status_name(st), tv_json[i].error);
    check(ok, "a JSON edge case answered as the JS decoder answers it");
  }
  printf("json: %u of %d edge cases agree with the JS decoder\n", agree, TV_JSON);
  for (agree = 0, i = 0; i < TV_UTF8; i++) {
    vg_frame f;
    int st = vg_decode(tv_utf8[i].bytes, tv_utf8[i].len, &f);
    int ok = !strcmp(vg_status_name(st), tv_utf8[i].error) &&
             (st != VG_OK || (f.u.hello.len == tv_utf8[i].name_len && (!f.u.hello.len || !memcmp(f.u.hello.name, tv_utf8[i].name, f.u.hello.len))));
    agree += ok;
    if (!ok && fail < 40) printf("FAIL utf8 case %u: C says %s, JS says %s\n", i, vg_status_name(st), tv_utf8[i].error);
    check(ok, "a HELLO name's UTF-8 answered as the JS decoder answers it");
  }
  printf("utf8: %u of %d HELLO names agree with the JS decoder\n", agree, TV_UTF8);
  where = "scale";
  CHECK(vg_to_unit(32767, VG_I16, 0, 0, 0) == 1.0);
  CHECK(vg_to_unit(-32768, VG_I16, 0, 0, 0) == -1.0);
  CHECK(vg_to_unit(8388607, VG_I24, 1, -5, 5) == 5.0);
  CHECK(vg_to_unit(0, VG_I16, 1, 0, 10) == 5.0);
  CHECK(vg_to_unit(0.25, VG_F32, 1, 0, 10) == 0.25);
  CHECK(vg_from_unit(5, VG_I24, 1, -5, 5) == 8388607);
  CHECK(vg_from_unit(-7, VG_I16, 1, -5, 5) == -32767);
  CHECK(vg_from_unit(0.5, VG_I16, 0, 0, 0) == 16384);
  CHECK(vg_from_unit(-0.5 / 32767, VG_I16, 0, 0, 0) == 0);
}

/* ---- the clock estimator and playout against the JS reference's answers ---- */

static void clock_tests(void) {
  static vg_clock_est e;
  unsigned i, same = 0;
  vg_clock_best b;
  where = "clock";
  vg_clock_init(&e, TV_CLOCK_KEEP);
  CHECK(vg_clock_get(&e, &b) == 0);
  for (i = 0; i < TV_CLOCK_PONGS; i++) {
    const double *p = tv_clock_in + 4 * i, *w = tv_clock_out + 4 * i;
    vg_clock_add(&e, p[0], p[1], p[2], p[3]);
    vg_clock_get(&e, &b);
    same += b.offset == w[0] && b.rtt == w[1] && b.n == (unsigned)w[2] && b.used == (unsigned)w[3];
  }
  check(same == TV_CLOCK_PONGS, "every estimate equals the JS estimator's, exactly");
  printf("clock: %u of %d estimates equal the JS estimator's\n", same, TV_CLOCK_PONGS);
  { /* vg_clock_pong takes a decoded PONG */
    vg_frame f; vg_head h = { 7, 3, 2000, 0 };
    size_t n = vg_encode_pong(buf, sizeof buf, &h, 1000, 1500);
    vg_clock_init(&e, 0);
    CHECK(n && vg_decode(buf, n, &f) == VG_OK);
    vg_clock_pong(&e, &f, 2600);
    CHECK(vg_clock_get(&e, &b) && b.rtt == 1100 && b.offset == -50 && b.used == 1);
  }
}

#define PLAY_CHECK(OPS, OUT, N, MODE, LABEL) do { \
  static vg_slot slots[512]; static float vals[1024]; \
  vg_playout p; unsigned i, same = 0; float o[2]; \
  vg_playout_init(&p, slots, vals, 512, 2, MODE); \
  for (i = 0; i < N; i++) { \
    if (OPS[i].op == 0) { float v[2]; v[0] = (float)OPS[i].v0; v[1] = (float)OPS[i].v1; \
      same += vg_playout_push(&p, OPS[i].seq, OPS[i].t, v) == OUT[i].result; } \
    else { int st = vg_playout_read(&p, OPS[i].t, o); \
      same += st == OUT[i].result && (st == VG_PLAY_EMPTY || \
        ((o[0] - OUT[i].v0) < 1e-5 && (OUT[i].v0 - o[0]) < 1e-5 && (o[1] - OUT[i].v1) < 1e-5 && (OUT[i].v1 - o[1]) < 1e-5)); } \
  } \
  check(same == N, LABEL); \
  printf("playout %s: %u of %d steps agree with the JS playout\n", #MODE, same, N); \
} while (0)

static void playout_tests(void) {
  where = "playout";
  PLAY_CHECK(tv_play_hold_ops, tv_play_hold_out, TV_PLAY_HOLD_N, VG_MODE_HOLD, "sample playout, hold, as JS");
  PLAY_CHECK(tv_play_interpolate_ops, tv_play_interpolate_out, TV_PLAY_INTERP_N, VG_MODE_INTERPOLATE, "sample playout, interpolate, as JS");
  { /* interp hold per channel, and a read behind the playhead holds instead of reading empty (PROTOCOL.md 4.3, 6.5) */
    vg_slot sl[8]; float v[16], o[2], a[2] = { 0, 0 }, b[2] = { 4, 4 }; vg_playout p; const unsigned char hold[2] = { 1, 0 };
    vg_playout_init(&p, sl, v, 8, 2, VG_MODE_HOLD);
    p.hold = hold;
    vg_playout_push(&p, 0, 0, a); vg_playout_push(&p, 1, 1000, b);
    CHECK(vg_playout_read(&p, 500, o) == VG_PLAY_OK && o[0] == 0 && o[1] == 2);
    CHECK(vg_playout_read(&p, 1000, o) == VG_PLAY_OK && o[0] == 4 && o[1] == 4);
    CHECK(vg_playout_read(&p, 200, o) != VG_PLAY_EMPTY && o[0] == 4 && o[1] == 4);
  }
  { /* a full buffer drops its oldest and counts it */
    vg_slot sl[4]; float v[4], one = 1; vg_playout p; int64_t s;
    vg_playout_init(&p, sl, v, 4, 1, VG_MODE_HOLD);
    for (s = 10; s < 16; s++) vg_playout_push(&p, s, (double)s, &one);
    CHECK(p.size == 4 && p.overflow == 2 && p.slot[0].seq == 12);
    CHECK(vg_playout_push(&p, 5, 5, &one) == 0 && p.overflow == 3);
  }
  {
    static vg_timed_event eb[512];
    static vg_timed_event due[512];
    vg_event_playout p; vg_event ev = { 0, 0, 1, 0, 1 };
    unsigned i, same = 0;
    vg_events_init(&p, eb, 512);
    for (i = 0; i < TV_EVENTS_N; i++) {
      if (tv_events_ops[i].op == 0) same += vg_events_push(&p, tv_events_ops[i].seq, tv_events_ops[i].t, &ev) == tv_events_out[i].result;
      else {
        size_t n = vg_events_due(&p, tv_events_ops[i].t, due, 512), k; int ok = (int)n == tv_events_out[i].result;
        for (k = 0; ok && k < n; k++) ok = due[k].seq == tv_events_seqs[tv_events_out[i].first + k];
        same += ok;
      }
    }
    check(same == TV_EVENTS_N, "event playout, as JS");
    printf("events: %u of %d steps agree with the JS playout\n", same, TV_EVENTS_N);
  }
}

/* ---- COBS and CRC-16 (PROTOCOL.md 1.1): byte for byte as JS, any split, resynchronised after damage ---- */

static void cobs_tests(void) {
  static uint8_t s[40000], rb[70000];
  size_t total = 0, at, step;
  unsigned i;
  vg_cobs_reader r;
  where = "cobs";
  CHECK(vg_crc16((const uint8_t *)"123456789", 9) == 0x29B1);
  for (i = 0; i < TV_VALID; i++) {
    size_t n = vg_cobs_wrap(s + total, sizeof s - total, tv_valid_list[i].bytes, tv_valid_list[i].len);
    CHECK(n > 0 && n <= VG_COBS_MAX(tv_valid_list[i].len) && s[total + n - 1] == 0 && memchr(s + total, 0, n - 1) == NULL);
    total += n;
  }
  check(total == TV_COBS_LEN && !memcmp(s, tv_cobs, total), "every packet equals the JS encodeCobs bytes");
  for (step = 1; step <= total; step = step < 8 ? step + 1 : step * 3) {
    unsigned got = 0; int ok = 1;
    vg_cobs_init(&r, rb, sizeof rb);
    for (at = 0; at < total; ) {
      size_t len = total - at < step ? total - at : step, used = 0;
      while (used < len) {
        const uint8_t *fr; size_t fl;
        used += vg_cobs_feed(&r, s + at + used, len - used, &fr, &fl);
        if (fr) { ok = ok && got < TV_VALID && fl == tv_valid_list[got].len && !memcmp(fr, tv_valid_list[got].bytes, fl); got++; }
      }
      at += len;
    }
    check(ok && got == TV_VALID && r.bad_crc == 0 && r.bad_cobs == 0, "every frame back at this chunk size");
  }
  { /* a flipped byte in the first packet costs that frame only */
    unsigned got = 0;
    vg_cobs_init(&r, rb, sizeof rb);
    s[3] ^= 0x40;
    for (at = 0; at < total; ) { const uint8_t *fr; size_t fl; at += vg_cobs_feed(&r, s + at, total - at, &fr, &fl); if (fr) got++; }
    s[3] ^= 0x40;
    check(got == TV_VALID - 1 && r.bad_crc + r.bad_cobs == 1, "a damaged packet is dropped and the rest read");
  }
  { /* a packet longer than the reader's buffer is skipped to its zero */
    static uint8_t small[64]; unsigned got = 0;
    vg_cobs_init(&r, small, sizeof small);
    for (at = 0; at < total; ) { const uint8_t *fr; size_t fl; at += vg_cobs_feed(&r, s + at, total - at, &fr, &fl); if (fr) got++; }
    CHECK(r.oversize > 0 && got + r.oversize == TV_VALID);
  }
  printf("cobs: %d frames, %lu bytes, equal to JS, resynchronised after damage\n", TV_VALID, (unsigned long)total);
}

/* ---- safety limits: the JS answers, then each behaviour on its own ---- */

static void limit_tests(void) {
  static const struct { int has_clamp; double lo, hi, slew; } set[4] = { { 0, 0, 0, 0 }, { 1, -2, 3, 0 }, { 1, -2, 3, 50 }, { 0, 0, 0, 7.5 } };
  unsigned k, i, same;
  vg_limit l, own;
  where = "limit";
  for (k = 0; k < 4; k++) {
    vg_limit_init(&l, set[k].has_clamp, set[k].lo, set[k].hi, set[k].slew);
    for (same = 0, i = 0; i < TV_LIMIT_N; i++) same += vg_limit_apply(&l, tv_limit_in[i].x, tv_limit_in[i].now) == tv_limit_out[k][i];
    check(same == TV_LIMIT_N, "every limited value equals the JS limit's, exactly");
    printf("limit %u: %u of %d values equal the JS limit's\n", k, same, TV_LIMIT_N);
  }
  vg_limit_init(&l, 1, 0, 4, 0); /* clamp both ends */
  CHECK(vg_limit_apply(&l, -3, 0) == 0 && vg_limit_apply(&l, 2.5, 1) == 2.5 && vg_limit_apply(&l, 9, 2) == 4);
  vg_limit_init(&l, 0, 0, 0, 10); /* a step of 5 at 10 units a second is a ramp: 0.01 a millisecond */
  CHECK(vg_limit_apply(&l, 0, 0) == 0);
  CHECK(vg_limit_apply(&l, 5, 1000) > 0.0099 && vg_limit_apply(&l, 5, 1000) < 0.0101);
  CHECK(vg_limit_apply(&l, 5, 50000) > 0.4999 && vg_limit_apply(&l, 5, 50000) < 0.5001);
  CHECK(vg_limit_apply(&l, 5, 600000) == 5);
  vg_limit_init(&l, 0, 0, 0, 10); /* a start value: the first output is the start, the first sample slews from it */
  vg_limit_start(&l, 2);
  CHECK(vg_limit_apply(&l, 5, 7000) == 2);
  { double y = vg_limit_apply(&l, 5, 107000); CHECK(y > 2.9999 && y < 3.0001); }
  vg_limit_init(&l, 0, 0, 0, 0); /* negative control: no limit leaves every value as it is */
  CHECK(vg_limit_apply(&l, -1e6, 0) == -1e6 && vg_limit_apply(&l, 1e6, 0) == 1e6 && vg_limit_apply(&l, 0.125, 5) == 0.125);
  { /* the receiver's own limit replaces the map's: map clamp [0, 4] slew 100, the owner's [0, 6] without slew */
    vg_map_channel_t ch;
    const tv_valid *v = 0;
    for (i = 0; i < TV_VALID; i++) if (!strcmp(tv_valid_list[i].name, "map-limits")) v = &tv_valid_list[i];
    CHECK(v && vg_map_channel(v->json, v->json_len, 0, &ch) == VG_OK);
    if (v) {
      vg_limit_init(&l, ch.has_clamp, ch.clamp_lo, ch.clamp_hi, ch.has_slew ? ch.slew : 0);
      vg_limit_init(&own, 1, 0, 6, 0);
      CHECK(vg_limit_apply(&l, 0, 0) == 0 && vg_limit_apply(&own, 0, 0) == 0);
      CHECK(vg_limit_apply(&l, 8, 10000) == 0.2);             /* the map's 20 units a second for 10 ms */
      CHECK(vg_limit_apply(&own, 8, 10000) == 6);             /* the owner's: no slew, clamp at 6 */
      vg_limit_set(&l, 1, 0, 6, 100);                         /* a new limit arrives: it slews on from the last output */
      CHECK(l.y == 0.2);
      { double y = vg_limit_apply(&l, 8, 20000); CHECK(y > 1.1999 && y < 1.2001); }
    }
  }
}

/* Mutated and cut vectors, each in a heap block of its exact size so the sanitizer sees any read past the end.
 * The test may allocate; the library never does. */
static void mutation_tests(void) {
  unsigned t, sane = 0, total = 0, accepted_valid = 0, accepted = 0, same_bytes = 0;
  where = "mutation";
  for (t = 0; t < 40000; t++) {
    const tv_valid *v = &tv_valid_list[rint_(TV_VALID)];
    size_t len = v->len, i, flips;
    uint8_t *m;
    vg_frame f;
    int st;
    if (rint_(3) == 0) len = rint_((unsigned)v->len + 1);
    m = (uint8_t *)malloc(len ? len : 1);
    if (!m) { check(0, "malloc"); return; }
    if (len) memcpy(m, v->bytes, len);
    for (i = 0, flips = rint_(4); len && i < flips; i++) m[rint_((unsigned)len)] = (uint8_t)rnd();
    st = vg_decode(m, len, &f);
    total++;
    if (st >= VG_E_LAST && st <= VG_SKIP) sane++;
    if (st == VG_OK || st == VG_SKIP) { /* reserved bytes may differ; the re-encoding must itself be stable */
      static uint8_t once[270000];
      vg_frame g;
      size_t a = encode_from(&f, once, sizeof once);
      accepted++;
      if (a == len && !memcmp(once, m, len)) same_bytes++;
      if (a && vg_decode(once, a, &g) == st && encode_from(&g, buf, sizeof buf) == a && !memcmp(buf, once, a)) accepted_valid++;
    }
    free(m);
  }
  check(sane == total, "every mutation answered with a known status");
  check(accepted_valid == accepted, "every accepted mutation re-encodes to a frame that decodes and re-encodes to itself");
  printf("mutation: %u decoded without fault, %u accepted, %u re-encode stably, %u to their own bytes\n", total, accepted,
         accepted_valid, same_bytes);
}

int main(void) {
  unsigned i, rejected = 0, reasons = 0, skipped = 0;
  for (i = 0; i < TV_VALID; i++) valid_one(&tv_valid_list[i]);
  printf("valid: %d vectors decoded and re-encoded\n", TV_VALID);
  for (i = 0; i < TV_REJECT; i++) {
    vg_frame f;
    int st = vg_decode(tv_reject_list[i].bytes, tv_reject_list[i].len, &f);
    where = tv_reject_list[i].name;
    check(st < 0, "rejected");
    check(!strcmp(vg_status_name(st), tv_reject_list[i].error), "with the reference reader's reason");
    if (st < 0) rejected++;
    if (!strcmp(vg_status_name(st), tv_reject_list[i].error)) reasons++; else if (fail < 40) printf("  got %s\n", vg_status_name(st));
  }
  printf("reject: %u of %d rejected, %u with the JS reason\n", rejected, TV_REJECT, reasons);
  for (i = 0; i < TV_SKIP; i++) {
    vg_frame f;
    int st = vg_decode(tv_skip_list[i].bytes, tv_skip_list[i].len, &f);
    where = tv_skip_list[i].name;
    check(st == VG_SKIP, "skipped, not rejected");
    check(f.type == tv_skip_list[i].type, "type read");
    skipped += st == VG_SKIP;
  }
  printf("skip: %u of %d skipped\n", skipped, TV_SKIP);
  stream_tests();
  random_tests();
  encoder_tests();
  map_tests();
  clock_tests();
  playout_tests();
  limit_tests();
  cobs_tests();
  mutation_tests();
  printf("\n%u passed, %u failed\n", pass, fail);
  return fail ? 1 : 0;
}
