#include "plugin.hpp"

Plugin* pluginInstance;

void init(Plugin* p) {
  pluginInstance = p;
  p->addModel(modelVoltergeistRX);
  p->addModel(modelVoltergeistTX);
}
