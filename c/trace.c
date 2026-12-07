/* Behavioural conformance traces (PROTOCOL.md 8.1) through the receiver in trace-rx.h, over the C core.
 * Defined and limitation traces are checked against their hand-written expectations; pending traces against what the
 * JavaScript reference observed, reported as agree or differ. Exits 1 on a failed defined or limitation trace.
 * Build: cc -std=c99 -Wall -Wextra -Wpedantic -Werror -O2 -o trace trace.c && ./trace
 * -DTR_SABOTAGE and -DTR_SABOTAGE_LOSS break the receiver on purpose (trace-rx.h says how) to show the traces can fail. */
#define VOLTERGEIST_IMPLEMENTATION
#include "voltergeist.h"
#include "traces.h"
#define TR_RX_IMPLEMENTATION
#include "trace-rx.h"

#include <stdio.h>
#include <string.h>
static int near(double a, double b) { double d = a - b; return d <= 1e-6 && d >= -1e-6; }

static unsigned checks, failed, pending_agree, pending_differ;

/* 1 when the step's output matches; prints the first difference of a trace. */
static int step(const tr_step *p, const char *trace, unsigned i) {
  char got[200] = "";
  int ok = 1;
  if (p->op == TR_FRAME) {
    const char *r = tr_handle(p->bytes, p->len, p->at);
    ok = strcmp(r, p->result) == 0;
    if (!ok) snprintf(got, sizeof got, "expected %s, got %s", p->result, r);
  } else if (p->op == TR_READ) {
    double out[TR_CH];
    int n, c;
    const char *st = tr_read((uint16_t)p->id, p->at, out, &n);
    if (strcmp(st, p->state) != 0) { ok = 0; snprintf(got, sizeof got, "expected state %s, got %s (%g)", p->state, st, n > 0 ? out[0] : 0.0); }
    else if ((n < 0) != (p->nvals < 0) || (n >= 0 && n != p->nvals)) { ok = 0; snprintf(got, sizeof got, "values null or count differ"); }
    else for (c = 0; c < p->nvals; c++)
      if (!near(out[c], p->vals[c])) { ok = 0; snprintf(got, sizeof got, "channel %d: expected %.9g, got %.9g", c, p->vals[c], out[c]); break; }
  } else if (p->op == TR_DUE) {
    tr_out evs[TR_OUT];
    size_t n = tr_due((uint16_t)p->id, p->at, evs);
    int k;
    if ((int)n != p->nfired) { ok = 0; snprintf(got, sizeof got, "expected %d events, got %u", p->nfired, (unsigned)n); }
    else for (k = 0; k < p->nfired; k++) {
      const tr_fired *e = &p->fired[k];
      if (!near(evs[k].t, e->t) || evs[k].channel != e->channel || evs[k].kind != e->kind || evs[k].note != e->note || !near(evs[k].value, e->value)) {
        ok = 0; snprintf(got, sizeof got, "event %d: expected t %.1f ch %d kind %d, got t %.1f ch %d kind %d", k, e->t, e->channel, e->kind, evs[k].t, evs[k].channel, evs[k].kind); break;
      }
    }
  } else {
    int v[4];
    tr_probe((uint16_t)p->id, v);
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
    tr_reset(&tr->config);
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
