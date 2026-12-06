# The voltergeist VCV Rack plugin. Build in a container (see build.sh); RACK_DIR is the Rack SDK.
RACK_DIR ?= ../..

VG_C ?= ../../c
FLAGS += -I$(VG_C) -Isrc/core
CXXFLAGS += -std=c++11

SOURCES += src/plugin.cpp src/VoltergeistRX.cpp src/VoltergeistTX.cpp src/core/core.cpp src/core/sender.cpp src/core/vg.c

DISTRIBUTABLES += res

include $(RACK_DIR)/plugin.mk

ifdef ARCH_WIN
	# Static, so the DLL needs only Windows and libRack (build.sh puts the import library where -static finds it)
	LDFLAGS += -static -lws2_32
endif
