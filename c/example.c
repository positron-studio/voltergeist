/* The smallest use of the C core: encode one SAMPLES frame into a buffer the caller owns, decode it, print it.
 * cc -std=c99 -Wall -Wextra -Wpedantic -Werror -o example example.c && ./example   (or: make example) */
#define VOLTERGEIST_IMPLEMENTATION
#include "voltergeist.h"
#include <stdio.h>

int main(void) {
  uint8_t buf[64];                                     /* the frame's bytes, on the stack: nothing is allocated */
  float values[2 * 2] = { 0.5f, -1.0f, 0.25f, 1.0f };  /* 2 samples of 2 channels, sample major */
  vg_head h = { 7, 100, 1000000.0, NULL };             /* stream 7, the first sample's seq, its clock in us */
  vg_samples_in s = { 0 };
  vg_frame f;
  size_t n;
  unsigned i, c;

  s.map = 1; s.channels = 2; s.format = VG_F32; s.count = 2; s.f32 = values;
  n = vg_encode_samples(buf, sizeof buf, &h, &s);      /* the length, or 0 when refused */
  if (n == 0) return 1;
  printf("encoded %u bytes\n", (unsigned)n);

  if (vg_decode(buf, n, &f) != VG_OK || f.type != VG_SAMPLES) return 1;
  printf("stream %u, clock %.0f us, %u samples of %u channels\n", (unsigned)f.stream, f.clock,
         (unsigned)f.u.samples.count, (unsigned)f.u.samples.channels);
  for (i = 0; i < f.u.samples.count; i++) {
    printf("seq %lu:", (unsigned long)(f.seq + i));
    for (c = 0; c < f.u.samples.channels; c++) printf(" %g", vg_sample(&f, i, c));
    printf("\n");
  }
  return 0;
}
