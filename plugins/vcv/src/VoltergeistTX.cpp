// The VOLTERGEIST TX sender module. Sampling, batching and the network are in core/sender (testable without Rack);
// this file is the panel, the menu, the patch storage and the copy from Rack's inputs to the Sender.
#include "plugin.hpp"

#include <cstdio>

#include "sender.hpp"
#include "widgets.hpp"

static const char* kBatchLabels[] = {"1", "2", "5", "10", "20"};
static const int kBatches[] = {1, 2, 5, 10, 20};

struct VoltergeistTX : Module {
  enum ParamId { RATE_PARAM, ON_PARAM, PARAMS_LEN };
  enum InputId { ENUMS(CV_INPUT, vgr::kTxIn), POLY_INPUT, GATES_INPUT, INPUTS_LEN };
  enum OutputId { OUTPUTS_LEN };
  enum LightId { ENUMS(LINK_LIGHT, 2), SEND_LIGHT, ON_LIGHT, LIGHTS_LEN };

  vgr::Sender sender;
  vgr::SampleClock clock;
  dsp::ClockDivider lightDivider;
  vgr::TxConfig cfg;  // UI thread only; handed to the Sender with setConfig

  VoltergeistTX() {
    config(PARAMS_LEN, INPUTS_LEN, OUTPUTS_LEN, LIGHTS_LEN);
    configSwitch(RATE_PARAM, 0.f, 4.f, 2.f, "Rate", {"250 samples/s", "500 samples/s", "1000 samples/s", "2000 samples/s", "4000 samples/s"});
    configSwitch(ON_PARAM, 0.f, 1.f, 1.f, "Send", {"Off", "On"});
    for (int i = 0; i < vgr::kTxIn; i++) configInput(CV_INPUT + i, string::f("CV %d", i + 1));
    configInput(POLY_INPUT, "All channels, polyphonic (overrides CV 1 to 8 when connected)");
    configInput(GATES_INPUT, "Gates, polyphonic (on at 1 V and above)");
    configLight(LINK_LIGHT, "Link: green ok, yellow late, red lost or no answer");
    configLight(SEND_LIGHT, "Sending");
    lightDivider.setDivision(64);
    sender.setConfig(cfg);
  }

  ~VoltergeistTX() override {
    sender.stop();
    vgr::TxStatus& s = sender.status;
    INFO("voltergeist tx: %llu frames, %llu samples, %llu events, %llu maps, %llu pings, %llu pongs, %llu reports, "
         "lost %lld, late %u, clock %s %.3f ms rtt %.3f ms, %llu send errors, %llu unsent, %llu ignored, %llu dropped at the ring",
         (unsigned long long)s.frames.load(), (unsigned long long)s.samples.load(), (unsigned long long)s.events.load(),
         (unsigned long long)s.maps.load(), (unsigned long long)s.pings.load(), (unsigned long long)s.pongs.load(),
         (unsigned long long)s.reports.load(), (long long)s.lost.load(), (unsigned)s.late.load(),
         s.hasClock.load() ? "set" : "not set", s.offsetUs.load() / 1000.0, s.rttUs.load() / 1000.0,
         (unsigned long long)s.sendErrors.load(), (unsigned long long)s.unsent.load(), (unsigned long long)s.ignored.load(),
         (unsigned long long)sender.ringDrops.load());
  }

  // The network thread starts once the module is in the engine and its patch settings are loaded.
  void onAdd(const AddEvent& e) override { sender.start(); }
  void onRemove(const RemoveEvent& e) override { sender.stop(); }

  void onReset(const ResetEvent& e) override {
    Module::onReset(e);
    cfg = vgr::TxConfig();
    sender.setConfig(cfg);
  }

  void process(const ProcessArgs& args) override {
    double dt = args.sampleTime * 1e6;
    double now = clock.tick(dt);
    int ri = (int)std::round(params[RATE_PARAM].getValue());
    int rate = vgr::kTxRates[ri < 0 ? 0 : ri > 4 ? 4 : ri];
    bool on = params[ON_PARAM].getValue() > 0.5f;
    int ng = inputs[GATES_INPUT].getChannels();
    if (sender.step(now, dt, rate, on)) {
      float v[vgr::kPoly];
      int n = 1;
      if (inputs[POLY_INPUT].isConnected()) {
        n = std::max(1, inputs[POLY_INPUT].getChannels());
        for (int c = 0; c < n; c++) v[c] = inputs[POLY_INPUT].getVoltage(c);
      } else {
        for (int i = 0; i < vgr::kTxIn; i++)
          if (inputs[CV_INPUT + i].isConnected()) n = i + 1;
        for (int i = 0; i < n; i++) v[i] = inputs[CV_INPUT + i].getVoltage();
      }
      sender.sample(now, rate, v, n, ng);
    }
    if (on) {
      float g[vgr::kPoly];
      for (int c = 0; c < ng; c++) g[c] = inputs[GATES_INPUT].getVoltage(c);
      sender.gates(now, g, ng);
    }

    if (lightDivider.process()) {
      float ldt = args.sampleTime * lightDivider.getDivision();
      int link = sender.status.link.load(std::memory_order_relaxed);
      lights[LINK_LIGHT + 0].setBrightnessSmooth(link == vgr::TXL_OK || link == vgr::TXL_LATE, ldt);
      lights[LINK_LIGHT + 1].setBrightnessSmooth(link == vgr::TXL_LATE || link == vgr::TXL_LOST, ldt);
      lights[SEND_LIGHT].setBrightnessSmooth(on && sender.status.sending.load(std::memory_order_relaxed), ldt);
      lights[ON_LIGHT].setBrightness(on);
    }
  }

  void apply() { sender.setConfig(cfg); }

  json_t* dataToJson() override {
    json_t* root = json_object();
    json_object_set_new(root, "host", json_string(cfg.host));
    json_object_set_new(root, "port", json_integer(cfg.port));
    json_object_set_new(root, "name", json_string(cfg.name));
    json_object_set_new(root, "batch", json_integer(cfg.batch));
    json_object_set_new(root, "redundant", json_boolean(cfg.redundant));
    json_object_set_new(root, "format", json_string(cfg.format == VG_I16 ? "i16" : "f32"));
    json_t* chans = json_array();
    for (int c = 0; c < vgr::kPoly; c++) {
      json_t* ch = json_object();
      json_object_set_new(ch, "name", json_string(cfg.ch[c].name));
      json_object_set_new(ch, "unit", json_string(cfg.ch[c].unit));
      json_object_set_new(ch, "min", json_real(cfg.ch[c].min));
      json_object_set_new(ch, "max", json_real(cfg.ch[c].max));
      json_array_append_new(chans, ch);
    }
    json_object_set_new(root, "channels", chans);
    return root;
  }

  static void copy(char* to, size_t cap, json_t* j) {
    if (!j || !json_is_string(j)) return;
    std::snprintf(to, cap, "%s", json_string_value(j));
  }

  void dataFromJson(json_t* root) override {
    json_t* j;
    copy(cfg.host, sizeof cfg.host, json_object_get(root, "host"));
    if ((j = json_object_get(root, "port")) && json_is_integer(j)) {
      int p = (int)json_integer_value(j);
      if (p > 0 && p < 65536) cfg.port = p;
    }
    copy(cfg.name, sizeof cfg.name, json_object_get(root, "name"));
    if ((j = json_object_get(root, "batch")) && json_is_integer(j)) cfg.batch = (int)json_integer_value(j);
    if ((j = json_object_get(root, "redundant"))) cfg.redundant = json_is_true(j) ? 1 : 0;
    if ((j = json_object_get(root, "format")) && json_is_string(j))
      cfg.format = std::string(json_string_value(j)) == "i16" ? VG_I16 : VG_F32;
    if ((j = json_object_get(root, "channels")) && json_is_array(j))
      for (int c = 0; c < vgr::kPoly && c < (int)json_array_size(j); c++) {
        json_t* ch = json_array_get(j, c);
        copy(cfg.ch[c].name, sizeof cfg.ch[c].name, json_object_get(ch, "name"));
        copy(cfg.ch[c].unit, sizeof cfg.ch[c].unit, json_object_get(ch, "unit"));
        json_t* x;
        if ((x = json_object_get(ch, "min")) && json_is_number(x)) cfg.ch[c].min = (float)json_number_value(x);
        if ((x = json_object_get(ch, "max")) && json_is_number(x)) cfg.ch[c].max = (float)json_number_value(x);
      }
    apply();
  }
};

// "host:port", or a host alone (port unchanged). False when the text cannot be read.
static bool parseDest(const std::string& t, char* host, size_t cap, int* port) {
  std::string h = t;
  size_t colon = t.rfind(':');
  int p = *port;
  if (colon != std::string::npos) {
    h = t.substr(0, colon);
    p = std::atoi(t.substr(colon + 1).c_str());
    if (p <= 0 || p > 65535) return false;
  }
  while (!h.empty() && h.back() == ' ') h.pop_back();
  while (!h.empty() && h[0] == ' ') h.erase(0, 1);
  if (h.empty() || h.size() >= cap) return false;
  std::snprintf(host, cap, "%s", h.c_str());
  *port = p;
  return true;
}

// "min..max" in the channel's unit.
static bool parseRange(const std::string& t, float* lo, float* hi) {
  size_t d = t.find("..");
  if (d == std::string::npos || d == 0) return false;
  char* e;
  std::string a = t.substr(0, d), b = t.substr(d + 2);
  double x = std::strtod(a.c_str(), &e);
  if (e == a.c_str()) return false;
  double y = std::strtod(b.c_str(), &e);
  if (e == b.c_str() || !std::isfinite(x) || !std::isfinite(y)) return false;
  *lo = (float)x;
  *hi = (float)y;
  return true;
}

struct VoltergeistTXWidget : ModuleWidget {
  VoltergeistDisplay* display = nullptr;

  VoltergeistTXWidget(VoltergeistTX* module) {
    setModule(module);
    setPanel(createPanel(asset::plugin(pluginInstance, "res/VoltergeistTX.svg"),
                         asset::plugin(pluginInstance, "res/VoltergeistTX-dark.svg")));

    addChild(createWidget<ThemedScrew>(Vec(RACK_GRID_WIDTH, 0)));
    addChild(createWidget<ThemedScrew>(Vec(box.size.x - 2 * RACK_GRID_WIDTH, 0)));
    addChild(createWidget<ThemedScrew>(Vec(RACK_GRID_WIDTH, RACK_GRID_HEIGHT - RACK_GRID_WIDTH)));
    addChild(createWidget<ThemedScrew>(Vec(box.size.x - 2 * RACK_GRID_WIDTH, RACK_GRID_HEIGHT - RACK_GRID_WIDTH)));

    display = createWidget<VoltergeistDisplay>(mm2px(Vec(3.0, 11.5)));
    display->box.size = mm2px(Vec(44.8, 17.0));
    display->line[0] = "127.0.0.1:9100 rack";
    display->line[1] = "no answer";
    display->line[2] = "no report";
    addChild(display);

    addChild(createLightCentered<MediumLight<GreenRedLight>>(mm2px(Vec(8.5, 40.0)), module, VoltergeistTX::LINK_LIGHT));
    addChild(createLightCentered<MediumLight<GreenLight>>(mm2px(Vec(19.0, 40.0)), module, VoltergeistTX::SEND_LIGHT));
    addParam(createParamCentered<RoundBlackSnapKnob>(mm2px(Vec(31.5, 40.0)), module, VoltergeistTX::RATE_PARAM));
    addParam(createLightParamCentered<VCVLightLatch<MediumSimpleLight<WhiteLight>>>(mm2px(Vec(43.5, 40.0)), module,
                                                                                    VoltergeistTX::ON_PARAM, VoltergeistTX::ON_LIGHT));

    static const float rows[4] = {59.0, 70.0, 81.0, 92.0};
    for (int i = 0; i < vgr::kTxIn; i++) {
      float px = i < 4 ? 13.0 : 36.3, y = rows[i % 4];
      addInput(createInputCentered<ThemedPJ301MPort>(mm2px(Vec(px, y)), module, VoltergeistTX::CV_INPUT + i));
    }
    addInput(createInputCentered<ThemedPJ301MPort>(mm2px(Vec(13.0, 109.0)), module, VoltergeistTX::POLY_INPUT));
    addInput(createInputCentered<ThemedPJ301MPort>(mm2px(Vec(36.3, 109.0)), module, VoltergeistTX::GATES_INPUT));
  }

  // UI thread: the display from the module's own settings and the network thread's atomics.
  void step() override {
    VoltergeistTX* m = dynamic_cast<VoltergeistTX*>(module);
    if (m && display) {
      vgr::TxStatus& s = m->sender.status;
      int dest = s.dest.load();
      display->line[0] = string::f("%s:%d %s", m->cfg.host, m->cfg.port, m->cfg.name);
      if (dest == vgr::TX_DEST_UNRESOLVED) display->line[1] = "host not found";
      else if (dest == vgr::TX_DEST_NOSOCKET) display->line[1] = "no socket";
      else if (s.hasClock.load() && s.answering.load())
        display->line[1] = string::f("clk %+.2f rtt %.2fms", s.offsetUs.load() / 1000.0, s.rttUs.load() / 1000.0);
      else display->line[1] = m->params[VoltergeistTX::ON_PARAM].getValue() > 0.5f ? "no answer" : "off";
      display->line[2] = s.haveReport.load() ? string::f("lost %lld  late %u", (long long)s.lost.load(), (unsigned)s.late.load())
                                             : "no report";
    }
    ModuleWidget::step();
  }

  void appendContextMenu(Menu* menu) override {
    VoltergeistTX* m = dynamic_cast<VoltergeistTX*>(module);
    if (!m) return;
    vgr::TxConfig* c = &m->cfg;

    menu->addChild(new MenuSeparator);
    menu->addChild(createMenuLabel("Destination host:port (Enter applies)"));
    menu->addChild(createField(string::f("%s:%d", c->host, c->port), "127.0.0.1:9100", [=](const std::string& t) {
      if (parseDest(t, c->host, sizeof c->host, &c->port)) m->apply();
    }));
    menu->addChild(createMenuLabel("Stream name"));
    menu->addChild(createField(c->name, "rack", [=](const std::string& t) {
      std::snprintf(c->name, sizeof c->name, "%s", t.c_str());
      m->apply();
    }));
    vgr::TxStatus& s = m->sender.status;
    menu->addChild(createMenuLabel(string::f("Streams %d and %d (gates), local port %d", s.streamId.load(), s.eventsId.load(),
                                             s.localPort.load())));
    menu->addChild(createMenuLabel(string::f("Sent %llu frames, %llu send errors, %llu dropped at the ring",
                                             (unsigned long long)s.frames.load(), (unsigned long long)s.sendErrors.load(),
                                             (unsigned long long)m->sender.ringDrops.load())));

    menu->addChild(new MenuSeparator);
    menu->addChild(createIndexSubmenuItem("Batch (samples a frame)",
                                          {kBatchLabels[0], kBatchLabels[1], kBatchLabels[2], kBatchLabels[3], kBatchLabels[4]},
                                          [=]() {
                                            for (size_t i = 0; i < 5; i++)
                                              if (kBatches[i] == c->batch) return i;
                                            return (size_t)3;
                                          },
                                          [=](size_t v) { c->batch = kBatches[v]; m->apply(); }));
    menu->addChild(createBoolMenuItem("Redundancy (each frame repeats the last)", "",
                                      [=]() { return c->redundant != 0; },
                                      [=](bool v) { c->redundant = v ? 1 : 0; m->apply(); }));
    menu->addChild(createIndexSubmenuItem("Sample format", {"f32", "i16"},
                                          [=]() { return (size_t)(c->format == VG_I16 ? 1 : 0); },
                                          [=](size_t v) { c->format = v ? VG_I16 : VG_F32; m->apply(); }));

    menu->addChild(createSubmenuItem("Channels", "", [=](Menu* sub) {
      sub->addChild(createMenuLabel("Name, unit, and min..max in that unit. Enter applies."));
      sub->addChild(createMenuLabel("Unit V sends volts; any other unit maps 0..10 V onto min..max."));
      for (int i = 0; i < vgr::kPoly; i++) {
        sub->addChild(createSubmenuItem(string::f("Channel %d: %s", i + 1, c->ch[i].name),
                                        string::f("%s %g..%g", c->ch[i].unit, c->ch[i].min, c->ch[i].max), [=](Menu* chm) {
          chm->addChild(createMenuLabel("Name"));
          chm->addChild(createField(c->ch[i].name, string::f("cv%d", i + 1), [=](const std::string& t) {
            std::snprintf(c->ch[i].name, sizeof c->ch[i].name, "%s", t.c_str());
            m->apply();
          }));
          chm->addChild(createMenuLabel("Unit"));
          chm->addChild(createField(c->ch[i].unit, "V", [=](const std::string& t) {
            std::snprintf(c->ch[i].unit, sizeof c->ch[i].unit, "%s", t.c_str());
            m->apply();
          }));
          chm->addChild(createMenuLabel("Range, min..max"));
          chm->addChild(createField(string::f("%g..%g", c->ch[i].min, c->ch[i].max), "-10..10", [=](const std::string& t) {
            float lo, hi;
            if (parseRange(t, &lo, &hi)) { c->ch[i].min = lo; c->ch[i].max = hi; m->apply(); }
          }));
        }));
      }
    }));
  }
};

Model* modelVoltergeistTX = createModel<VoltergeistTX, VoltergeistTXWidget>("VoltergeistTX");
