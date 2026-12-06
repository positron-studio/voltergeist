/* voltergeist cable receiver for a Raspberry Pi Pico 2 W: frames in over USB CDC, an MCP4728 on i2c0 out.
 * Core 0 only: the main loop runs TinyUSB, feeds bytes to vgrx and sends the once a second REPORT; a 1 kHz repeating
 * timer (an IRQ) plays out and writes the DAC. A hardware spin lock guards what both touch. */
#include "pico/stdlib.h"
#include "pico/bootrom.h"
#include "pico/cyw43_arch.h"
#include "hardware/i2c.h"
#include "hardware/sync.h"
#include "tusb.h"
#include "vgrx.h"

#define DAC_I2C i2c0
#define PIN_SDA 4
#define PIN_SCL 5
#define I2C_HZ 400000
#define PIN_GATE0 16 /* gates on GP16 to GP19, for EVENTS channels 0 to 3 */

static vgrx rx; /* about 130 KB, static: nothing is allocated */
static spin_lock_t *lock;
static uint32_t lock_irq;
static repeating_timer_t timer;
static int led_ok;

static uint64_t now_us(void *ctx) { (void)ctx; return time_us_64(); }

static int i2c_write(void *ctx, uint8_t addr, const uint8_t *b, size_t n) {
  (void)ctx;
  /* 13 bytes at 400 kHz take about 0.3 ms; the timeout keeps a held bus from stalling the tick. */
  return i2c_write_timeout_us(DAC_I2C, addr, b, n, false, 2000);
}

static void serial_write(void *ctx, const uint8_t *b, size_t n) {
  (void)ctx;
  if (!tud_cdc_connected()) return;
  /* A frame goes whole or not at all: half a frame would break the page's byte stream. */
  if (tud_cdc_write_available() < n) { tud_cdc_write_flush(); tud_task(); }
  if (tud_cdc_write_available() < n) { rx.c.serial_dropped++; return; }
  tud_cdc_write(b, (uint32_t)n);
  tud_cdc_write_flush();
}

static void gate(void *ctx, unsigned i, int on) { (void)ctx; gpio_put(PIN_GATE0 + i, on != 0); }
static void lk(void *ctx) { (void)ctx; lock_irq = spin_lock_blocking(lock); }
static void ulk(void *ctx) { (void)ctx; spin_unlock(lock, lock_irq); }

static bool on_tick(repeating_timer_t *t) { (void)t; vgrx_tick(&rx); return true; }

/* The page opening the port raises DTR: a new byte stream starts, so a reader stopped by a bad length recovers. */
void tud_cdc_line_state_cb(uint8_t itf, bool dtr, bool rts) {
  (void)itf; (void)rts;
  if (dtr) vgrx_reset_link(&rx);
}

/* Opening the port at 1200 baud reboots into BOOTSEL, as pico-sdk programs do, so a host can reflash with no button. */
void tud_cdc_line_coding_cb(uint8_t itf, cdc_line_coding_t const *coding) {
  (void)itf;
  if (coding->bit_rate == 1200) reset_usb_boot(0, 0);
}

/* LED: slow blink waiting, on while frames arrive, fast blink after an I2C error or a stopped byte stream. */
static void led(void) {
  static int state = -1;
  uint64_t now = time_us_64();
  int on, busy = rx.last_frame_at && now - rx.last_frame_at < 300000;
  if (!led_ok) return;
  if (rx.i2c_state < 0 || rx.reader.error) on = (now / 62500) & 1;
  else if (busy) on = 1;
  else on = (now % 1000000) < 100000;
  if (on != state) { cyw43_arch_gpio_put(CYW43_WL_GPIO_LED_PIN, on); state = on; }
}

int main(void) {
  static const vgrx_io io = { 0, now_us, i2c_write, serial_write, gate, lk, ulk };
  uint8_t buf[256];
  unsigned i;

  for (i = 0; i < VGRX_GATES; i++) { gpio_init(PIN_GATE0 + i); gpio_set_dir(PIN_GATE0 + i, GPIO_OUT); gpio_put(PIN_GATE0 + i, 0); }
  i2c_init(DAC_I2C, I2C_HZ);
  gpio_set_function(PIN_SDA, GPIO_FUNC_I2C);
  gpio_set_function(PIN_SCL, GPIO_FUNC_I2C);
  gpio_pull_up(PIN_SDA); /* the Electrokit board has its own pull-ups; these only matter with nothing attached */
  gpio_pull_up(PIN_SCL);

  led_ok = cyw43_arch_init() == 0; /* the Pico 2 W's LED hangs off the wireless chip */
  lock = spin_lock_init(spin_lock_claim_unused(true));
  vgrx_init(&rx, &io, 0);
  tud_init(0);
  add_repeating_timer_us(-1000, on_tick, 0, &timer); /* negative: 1000 us from start to start, not from the end */

  for (;;) {
    tud_task();
    while (tud_cdc_available()) {
      uint32_t n = tud_cdc_read(buf, sizeof buf);
      if (!n) break;
      vgrx_feed(&rx, buf, n);
    }
    vgrx_periodic(&rx);
    led();
  }
}
