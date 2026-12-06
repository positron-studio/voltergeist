// Widgets shared by both modules: the three line display and a text field for context menus.
#pragma once
#include "plugin.hpp"

// The three line display, drawn the way Core's MIDI displays draw text.
struct VoltergeistDisplay : LedDisplay {
  std::string line[3] = {"9100  voltergeist", "clock not set", "lost 0  late 0"};

  void drawLayer(const DrawArgs& args, int layer) override {
    if (layer == 1) {
      std::shared_ptr<window::Font> font = APP->window->loadFont(asset::system("res/fonts/ShareTechMono-Regular.ttf"));
      if (font && font->handle >= 0) {
        nvgScissor(args.vg, RECT_ARGS(args.clipBox));
        nvgFontFaceId(args.vg, font->handle);
        nvgFontSize(args.vg, 11);
        nvgTextLetterSpacing(args.vg, 0.0);
        nvgFillColor(args.vg, SCHEME_YELLOW);
        for (int i = 0; i < 3; i++) nvgText(args.vg, 6.0, 16.0 + 15.0 * i, line[i].c_str(), NULL);
        nvgResetScissor(args.vg);
      }
    }
    LedDisplay::drawLayer(args, layer);
  }
};

// A text field inside a context menu; Enter applies and closes the menu.
struct MenuField : ui::TextField {
  std::function<void(const std::string&)> apply;
  MenuField() { box.size.x = 140; }
  void onSelectKey(const SelectKeyEvent& e) override {
    if (e.action == GLFW_PRESS && (e.key == GLFW_KEY_ENTER || e.key == GLFW_KEY_KP_ENTER)) {
      if (apply) apply(text);
      ui::MenuOverlay* overlay = getAncestorOfType<ui::MenuOverlay>();
      if (overlay) overlay->requestDelete();
      e.consume(this);
    }
    if (!e.getTarget()) ui::TextField::onSelectKey(e);
  }
};

inline MenuField* createField(std::string text, std::string placeholder, std::function<void(const std::string&)> apply) {
  MenuField* f = new MenuField;
  f->text = text;
  f->placeholder = placeholder;
  f->apply = apply;
  return f;
}

