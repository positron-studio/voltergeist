/* USB descriptors: one CDC ACM serial port, named "voltergeist receiver". 2E8A:0009 is the pico-sdk's own CDC id,
 * so the page can offer it as a filter (web/serial.mjs PICO_USB). The serial number is the board's unique id. */
#include "tusb.h"
#include "pico/unique_id.h"

#define USB_VID 0x2E8A
#define USB_PID 0x0009

enum { ITF_CDC = 0, ITF_CDC_DATA, ITF_TOTAL };
#define EP_CDC_NOTIF 0x81
#define EP_CDC_OUT 0x02
#define EP_CDC_IN 0x82
#define CONFIG_LEN (TUD_CONFIG_DESC_LEN + TUD_CDC_DESC_LEN)

static const tusb_desc_device_t device = {
  .bLength = sizeof(tusb_desc_device_t), .bDescriptorType = TUSB_DESC_DEVICE, .bcdUSB = 0x0200,
  .bDeviceClass = TUSB_CLASS_MISC, .bDeviceSubClass = MISC_SUBCLASS_COMMON, .bDeviceProtocol = MISC_PROTOCOL_IAD,
  .bMaxPacketSize0 = CFG_TUD_ENDPOINT0_SIZE, .idVendor = USB_VID, .idProduct = USB_PID, .bcdDevice = 0x0100,
  .iManufacturer = 1, .iProduct = 2, .iSerialNumber = 3, .bNumConfigurations = 1,
};

const uint8_t *tud_descriptor_device_cb(void) { return (const uint8_t *)&device; }

static const uint8_t config[] = {
  TUD_CONFIG_DESCRIPTOR(1, ITF_TOTAL, 0, CONFIG_LEN, 0, 100),
  TUD_CDC_DESCRIPTOR(ITF_CDC, 4, EP_CDC_NOTIF, 8, EP_CDC_OUT, EP_CDC_IN, 64),
};

const uint8_t *tud_descriptor_configuration_cb(uint8_t index) { (void)index; return config; }

static const char *strings[] = { "voltergeist", "voltergeist receiver", 0 /* serial */, "voltergeist serial" };

const uint16_t *tud_descriptor_string_cb(uint8_t index, uint16_t langid) {
  static uint16_t desc[33];
  char serial[2 * PICO_UNIQUE_BOARD_ID_SIZE_BYTES + 1];
  const char *s;
  size_t n, i;
  (void)langid;
  if (index == 0) { desc[0] = (uint16_t)((TUSB_DESC_STRING << 8) | 4); desc[1] = 0x0409; return desc; }
  if (index > 4) return 0;
  if (index == 3) { pico_get_unique_board_id_string(serial, sizeof serial); s = serial; }
  else s = strings[index - 1];
  for (n = 0; s[n] && n < 32; n++) {}
  for (i = 0; i < n; i++) desc[1 + i] = (uint8_t)s[i];
  desc[0] = (uint16_t)((TUSB_DESC_STRING << 8) | (2 * n + 2));
  return desc;
}
