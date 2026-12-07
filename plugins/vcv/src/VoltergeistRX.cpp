// The VOLTERGEIST RX receiver module. All network and playout logic is in core/ (testable without Rack);
// this file is the panel, the menu, the patch storage and the copy from Core's outputs to Rack's ports.
#include "plugin.hpp"

#include <cstdio>

#include "core.hpp"
#include "widgets.hpp"

static const char* kRangeLabels[] = {"0..10 V", "±5 V", "0..5 V"};

struct VoltergeistRX : Module {
  enum ParamId { DELAY_PARAM, STREAM_PARAM, PARAMS_LEN };
  enum InputId { INPUTS_LEN };
  enum OutputId { ENUMS(CV_OUTPUT, vgr::kOut), POLY_OUTPUT, GATES_OUTPUT, OUTPUTS_LEN };
  enum LightId { ENUMS(LINK_LIGHT, 2), CLOCK_LIGHT, ENUMS(CV_LIGHT, vgr::kOut * 2), LIGHTS_LEN };

  vgr::Core core;
  vgr::SampleClock clock;
  dsp::BooleanTrigger streamTrigger;
  dsp::ClockDivider lightDivider;
  std::string limitText[vgr::kPoly];     // UI thread only; parsed into core.settings
  std::string fallbackText[vgr::kPoly];  // the same, for the fallback after silence

  VoltergeistRX() {
    config(PARAMS_LEN, INPUTS_LEN, OUTPUTS_LEN, LIGHTS_LEN);
    configParam(DELAY_PARAM, 10.f, 200.f, 40.f, "Playout delay", " ms");
    configButton(STREAM_PARAM, "Next stream");
    for (int i = 0; i < vgr::kOut; i++) configOutput(CV_OUTPUT + i, string::f("CV %d", i + 1));
    configOutput(POLY_OUTPUT, "All channels, polyphonic");
    configOutput(GATES_OUTPUT, "Gates and triggers, polyphonic");
    configLight(LINK_LIGHT, "Link: green ok, yellow late, red lost");
    configLight(CLOCK_LIGHT, "Clock set by the sender");
    lightDivider.setDivision(64);
  }

  ~VoltergeistRX() override {
    core.stop();
    INFO("voltergeist rx: %llu datagrams, %llu rejected, %llu skipped, %llu dropped at the ring, %llu handled, %llu pongs, %llu reports",
         (unsigned long long)core.net.datagrams.load(), (unsigned long long)core.net.rejected.load(),
         (unsigned long long)core.net.skipped.load(), (unsigned long long)core.net.ringDrops.load(),
         (unsigned long long)core.handled(), (unsigned long long)core.net.pongs.load(), (unsigned long long)core.net.reports.load());
  }

  // The network thread starts once the module is in the engine and its patch settings are loaded.
  void onAdd(const AddEvent& e) override { core.start(); }
  void onRemove(const RemoveEvent& e) override { core.stop(); }

  void onReset(const ResetEvent& e) override {
    Module::onReset(e);
    core.settings.port.store(9100);
    core.settings.mode.store(VG_MODE_HOLD);
    core.settings.range.store(vgr::RANGE_0_10);
    for (int i = 0; i < vgr::kOut; i++) core.settings.route[i].store(i);
    for (int c = 0; c < vgr::kPoly; c++) setLimit(c, "");
    for (int c = 0; c < vgr::kPoly; c++) setFallback(c, "");
    core.settings.closeOnLoss.store(1);
  }

  void process(const ProcessArgs& args) override {
    double now = clock.tick(args.sampleTime * 1e6);
    bool step = streamTrigger.process(params[STREAM_PARAM].getValue() > 0.f);
    vgr::Outputs o;
    core.process(now, params[DELAY_PARAM].getValue(), step, o);
    for (int i = 0; i < vgr::kOut; i++) outputs[CV_OUTPUT + i].setVoltage(o.mono[i]);
    outputs[POLY_OUTPUT].setChannels(o.polyN);
    for (int c = 0; c < o.polyN; c++) outputs[POLY_OUTPUT].setVoltage(o.poly[c], c);
    outputs[GATES_OUTPUT].setChannels(o.gatesN);
    for (int c = 0; c < o.gatesN; c++) outputs[GATES_OUTPUT].setVoltage(o.gates[c], c);

    if (lightDivider.process()) {
      float dt = args.sampleTime * lightDivider.getDivision();
      lights[LINK_LIGHT + 0].setBrightnessSmooth(o.link == vgr::LINK_OK || o.link == vgr::LINK_LATE, dt);
      lights[LINK_LIGHT + 1].setBrightnessSmooth(o.link == vgr::LINK_LATE || o.link == vgr::LINK_LOST, dt);
      lights[CLOCK_LIGHT].setBrightnessSmooth(o.clockSet, dt);
      for (int i = 0; i < vgr::kOut; i++) {
        float v = o.mono[i] / 10.f;
        lights[CV_LIGHT + 2 * i + 0].setBrightnessSmooth(std::fmax(v, 0.f), dt);
        lights[CV_LIGHT + 2 * i + 1].setBrightnessSmooth(std::fmax(-v, 0.f), dt);
      }
    }
  }

  // UI thread: parse a receiver limit and hand it to the audio thread through atomics.
  void setLimit(int c, const std::string& text) {
    vgr::UserLimit& u = core.settings.limit[c];
    int hasClamp, hasStart;
    float lo, hi, slew, start;
    bool ok = vgr::parseLimit(text.c_str(), &hasClamp, &lo, &hi, &slew, &hasStart, &start);
    limitText[c] = ok ? text : "";
    u.hasClamp.store(hasClamp);
    u.lo.store(lo);
    u.hi.store(hi);
    u.slew.store(slew);
    u.hasStart.store(hasStart);
    u.start.store(start);
    u.on.store(ok ? 1 : 0);
    core.settings.limitVersion.fetch_add(1, std::memory_order_release);
  }

  // UI thread: "hold", "rest" or a value, then optionally "@seconds". Invalid text falls back to hold.
  void setFallback(int c, const std::string& text) {
    vgr::UserFallback& u = core.settings.fallback[c];
    int kind;
    float value, afterMs;
    bool ok = vgr::parseFallback(text.c_str(), &kind, &value, &afterMs);
    if (!ok) vgr::parseFallback("", &kind, &value, &afterMs);
    fallbackText[c] = ok ? text : "";
    u.value.store(value);
    u.afterMs.store(afterMs);
    u.kind.store(kind);
  }

  json_t* dataToJson() override {
    json_t* root = json_object();
    json_object_set_new(root, "port", json_integer(core.settings.port.load()));
    json_object_set_new(root, "mode", json_string(core.settings.mode.load() == VG_MODE_INTERPOLATE ? "interpolate" : "hold"));
    json_object_set_new(root, "range", json_integer(core.settings.range.load()));
    json_t* route = json_array();
    for (int i = 0; i < vgr::kOut; i++) json_array_append_new(route, json_integer(core.settings.route[i].load()));
    json_object_set_new(root, "route", route);
    json_t* lim = json_array();
    for (int c = 0; c < vgr::kPoly; c++) json_array_append_new(lim, json_string(limitText[c].c_str()));
    json_object_set_new(root, "limits", lim);
    json_t* fb = json_array();
    for (int c = 0; c < vgr::kPoly; c++) json_array_append_new(fb, json_string(fallbackText[c].c_str()));
    json_object_set_new(root, "fallbacks", fb);
    json_object_set_new(root, "closeOnLoss", json_boolean(core.settings.closeOnLoss.load() != 0));
    return root;
  }

  void dataFromJson(json_t* root) override {
    json_t* j;
    if ((j = json_object_get(root, "port")) && json_is_integer(j)) {
      int p = (int)json_integer_value(j);
      if (p > 0 && p < 65536) core.settings.port.store(p);
    }
    if ((j = json_object_get(root, "mode")) && json_is_string(j))
      core.settings.mode.store(std::string(json_string_value(j)) == "interpolate" ? VG_MODE_INTERPOLATE : VG_MODE_HOLD);
    if ((j = json_object_get(root, "range")) && json_is_integer(j)) {
      int r = (int)json_integer_value(j);
      if (r >= 0 && r <= 2) core.settings.range.store(r);
    }
    if ((j = json_object_get(root, "route")) && json_is_array(j))
      for (int i = 0; i < vgr::kOut && i < (int)json_array_size(j); i++) {
        int c = (int)json_integer_value(json_array_get(j, i));
        if (c >= 0 && c < vgr::kPoly) core.settings.route[i].store(c);
      }
    if ((j = json_object_get(root, "limits")) && json_is_array(j))
      for (int c = 0; c < vgr::kPoly && c < (int)json_array_size(j); c++) {
        json_t* s = json_array_get(j, c);
        setLimit(c, json_is_string(s) ? json_string_value(s) : "");
      }
    if ((j = json_object_get(root, "fallbacks")) && json_is_array(j))
      for (int c = 0; c < vgr::kPoly && c < (int)json_array_size(j); c++) {
        json_t* s = json_array_get(j, c);
        setFallback(c, json_is_string(s) ? json_string_value(s) : "");
      }
    if ((j = json_object_get(root, "closeOnLoss")) && json_is_boolean(j)) core.settings.closeOnLoss.store(json_is_true(j) ? 1 : 0);
  }
};

struct VoltergeistRXWidget : ModuleWidget {
  VoltergeistDisplay* display = nullptr;
  vgr::Snapshot snap;
  uint32_t namesGen = 0xffffffffu;
  int namesIndex = -2;
  int routeSeen[vgr::kOut];

  VoltergeistRXWidget(VoltergeistRX* module) {
    setModule(module);
    setPanel(createPanel(asset::plugin(pluginInstance, "res/VoltergeistRX.svg"),
                         asset::plugin(pluginInstance, "res/VoltergeistRX-dark.svg")));

    addChild(createWidget<ThemedScrew>(Vec(RACK_GRID_WIDTH, 0)));
    addChild(createWidget<ThemedScrew>(Vec(box.size.x - 2 * RACK_GRID_WIDTH, 0)));
    addChild(createWidget<ThemedScrew>(Vec(RACK_GRID_WIDTH, RACK_GRID_HEIGHT - RACK_GRID_WIDTH)));
    addChild(createWidget<ThemedScrew>(Vec(box.size.x - 2 * RACK_GRID_WIDTH, RACK_GRID_HEIGHT - RACK_GRID_WIDTH)));

    display = createWidget<VoltergeistDisplay>(mm2px(Vec(3.0, 11.5)));
    display->box.size = mm2px(Vec(44.8, 17.0));
    addChild(display);

    addChild(createLightCentered<MediumLight<GreenRedLight>>(mm2px(Vec(8.5, 40.0)), module, VoltergeistRX::LINK_LIGHT));
    addChild(createLightCentered<MediumLight<GreenLight>>(mm2px(Vec(19.0, 40.0)), module, VoltergeistRX::CLOCK_LIGHT));
    addParam(createParamCentered<RoundBlackKnob>(mm2px(Vec(31.5, 40.0)), module, VoltergeistRX::DELAY_PARAM));
    addParam(createParamCentered<VCVButton>(mm2px(Vec(43.5, 40.0)), module, VoltergeistRX::STREAM_PARAM));

    static const float rows[4] = {59.0, 70.0, 81.0, 92.0};
    for (int i = 0; i < vgr::kOut; i++) {
      float px = i < 4 ? 13.0 : 36.3, y = rows[i % 4];
      addOutput(createOutputCentered<ThemedPJ301MPort>(mm2px(Vec(px, y)), module, VoltergeistRX::CV_OUTPUT + i));
      addChild(createLightCentered<SmallLight<GreenRedLight>>(mm2px(Vec(px + 6.5, y)), module, VoltergeistRX::CV_LIGHT + 2 * i));
    }
    addOutput(createOutputCentered<ThemedPJ301MPort>(mm2px(Vec(13.0, 109.0)), module, VoltergeistRX::POLY_OUTPUT));
    addOutput(createOutputCentered<ThemedPJ301MPort>(mm2px(Vec(36.3, 109.0)), module, VoltergeistRX::GATES_OUTPUT));
    for (int i = 0; i < vgr::kOut; i++) routeSeen[i] = -1;
  }

  // UI thread: take the newest snapshot, fill the display, name the ports after the MAP's channels.
  void step() override {
    VoltergeistRX* m = dynamic_cast<VoltergeistRX*>(module);
    if (m && display) {
      m->core.latest(snap);
      int port = m->core.net.boundPort.load();
      std::string l1 = port < 0 ? string::f("%d busy", -port) : string::f("%d", port);
      if (snap.index >= 0) {
        l1 += string::f("  %s", snap.name);
        if (snap.heard > 1) l1 += string::f(" %d/%d", snap.index + 1, snap.heard);
      } else {
        l1 += "  no stream";
      }
      display->line[0] = l1;
      display->line[1] = snap.clock == vgr::CLOCK_SET ? string::f("clock drift %+.2fms", snap.driftMs)
                         : snap.clock == vgr::CLOCK_TRANSIT ? "clock from transit"
                                                            : "clock not set";
      display->line[2] = string::f("lost %lld  late %u", (long long)snap.lost, (unsigned)(snap.late + snap.lateFired));
      bool routeChanged = false;
      for (int i = 0; i < vgr::kOut; i++)
        if (m->core.settings.route[i].load() != routeSeen[i]) routeChanged = true;
      if (snap.mapGen != namesGen || snap.index != namesIndex || routeChanged) {
        namesGen = snap.mapGen;
        namesIndex = snap.index;
        nameOutputs(m);
      }
    }
    ModuleWidget::step();
  }

  void nameOutputs(VoltergeistRX* m) {
    std::string all;
    for (int i = 0; i < vgr::kOut; i++) {
      int c = m->core.settings.route[i].load();
      routeSeen[i] = c;
      std::string name = string::f("CV %d", i + 1);
      if (snap.index >= 0 && c < snap.nChan && snap.chan[c][0]) name += string::f(": %s", snap.chan[c]);
      m->outputInfos[VoltergeistRX::CV_OUTPUT + i]->name = name;
    }
    for (int c = 0; c < snap.nChan && snap.index >= 0; c++) all += string::f("%s%d %s", c ? ", " : "", c + 1, snap.chan[c]);
    m->outputInfos[VoltergeistRX::POLY_OUTPUT]->description = all;
    std::string gates;
    for (int c = 0; c < snap.nGate; c++)
      if (snap.gate[c][0]) gates += string::f("%s%d %s", gates.empty() ? "" : ", ", c + 1, snap.gate[c]);
    m->outputInfos[VoltergeistRX::GATES_OUTPUT]->description = gates;
  }

  void appendContextMenu(Menu* menu) override {
    VoltergeistRX* m = dynamic_cast<VoltergeistRX*>(module);
    if (!m) return;
    vgr::Settings* s = &m->core.settings;

    menu->addChild(new MenuSeparator);
    menu->addChild(createMenuLabel("UDP port (Enter applies)"));
    menu->addChild(createField(string::f("%d", s->port.load()), "9100", [=](const std::string& t) {
      int p = std::atoi(t.c_str());
      if (p > 0 && p < 65536) s->port.store(p);
    }));
    menu->addChild(createMenuLabel(string::f("Heard %llu datagrams, %llu rejected, %llu dropped at the ring",
                                             (unsigned long long)m->core.net.datagrams.load(),
                                             (unsigned long long)m->core.net.rejected.load(),
                                             (unsigned long long)m->core.net.ringDrops.load())));

    menu->addChild(new MenuSeparator);
    menu->addChild(createIndexSubmenuItem("Volts when the unit is not V",
                                          {kRangeLabels[0], kRangeLabels[1], kRangeLabels[2]},
                                          [=]() { return (size_t)s->range.load(); },
                                          [=](size_t v) { s->range.store((int)v); }));
    menu->addChild(createIndexSubmenuItem("On loss", {"Hold", "Interpolate"},
                                          [=]() { return (size_t)(s->mode.load() == VG_MODE_INTERPOLATE ? 1 : 0); },
                                          [=](size_t v) { s->mode.store(v ? VG_MODE_INTERPOLATE : VG_MODE_HOLD); }));

    vgr::Snapshot sn = snap;
    auto chanLabel = [sn](int c) {
      return (sn.index >= 0 && c < sn.nChan && sn.chan[c][0]) ? string::f("%d %s", c + 1, sn.chan[c]) : string::f("%d", c + 1);
    };
    menu->addChild(createSubmenuItem("Receiver limits", "", [=](Menu* sub) {
      sub->addChild(createMenuLabel("lo..hi, lo..hi@slew or @slew, in the channel's unit"));
      sub->addChild(createMenuLabel("=start at the end: the output before the first sample"));
      sub->addChild(createMenuLabel("These win over the sender's map. Empty clears."));
      for (int c = 0; c < vgr::kPoly; c++) {
        sub->addChild(createMenuLabel(string::f("Channel %s", chanLabel(c).c_str())));
        sub->addChild(createField(m->limitText[c], "none", [=](const std::string& t) { m->setLimit(c, t); }));
      }
    }));
    menu->addChild(createSubmenuItem("Fallback after silence", "", [=](Menu* sub) {
      sub->addChild(createMenuLabel("hold, rest (the map's rest value) or a value in the channel's unit"));
      sub->addChild(createMenuLabel("@seconds at the end sets the wait, else 3 s. Empty holds."));
      for (int c = 0; c < vgr::kPoly; c++) {
        sub->addChild(createMenuLabel(string::f("Channel %s", chanLabel(c).c_str())));
        sub->addChild(createField(m->fallbackText[c], "hold", [=](const std::string& t) { m->setFallback(c, t); }));
      }
    }));
    menu->addChild(createBoolMenuItem("Close gates when state is lost", "",
                                      [=]() { return s->closeOnLoss.load() != 0; },
                                      [=](bool v) { s->closeOnLoss.store(v ? 1 : 0); }));
    menu->addChild(createSubmenuItem("Outputs 1 to 8", "", [=](Menu* sub) {
      std::vector<std::string> labels;
      for (int c = 0; c < vgr::kPoly; c++) labels.push_back(chanLabel(c));
      for (int i = 0; i < vgr::kOut; i++)
        sub->addChild(createIndexSubmenuItem(string::f("CV %d", i + 1), labels,
                                             [=]() { return (size_t)s->route[i].load(); },
                                             [=](size_t v) { s->route[i].store((int)v); }));
    }));
  }
};

Model* modelVoltergeistRX = createModel<VoltergeistRX, VoltergeistRXWidget>("VoltergeistRX");
