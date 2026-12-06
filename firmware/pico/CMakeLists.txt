# The voltergeist cable receiver for a Raspberry Pi Pico 2 W. PICO_SDK_PATH must name a pico-sdk 2.x checkout
# (build.sh uses firmware/.cache/pico-sdk). The wire format is the repository's c/voltergeist.h, included by vgrx.h.
cmake_minimum_required(VERSION 3.13)

set(PICO_BOARD pico2_w CACHE STRING "Board")
if(NOT DEFINED PICO_SDK_PATH AND DEFINED ENV{PICO_SDK_PATH})
  set(PICO_SDK_PATH $ENV{PICO_SDK_PATH})
endif()
include(${PICO_SDK_PATH}/external/pico_sdk_import.cmake)

project(voltergeist_rx C CXX ASM)
set(CMAKE_C_STANDARD 11)
pico_sdk_init()

add_executable(voltergeist-rx main.c vgrx.c usb_descriptors.c)
target_include_directories(voltergeist-rx PRIVATE ${CMAKE_CURRENT_LIST_DIR})
target_compile_options(voltergeist-rx PRIVATE -Wall -Wextra)
target_link_libraries(voltergeist-rx PRIVATE pico_stdlib pico_unique_id hardware_i2c tinyusb_device pico_cyw43_arch_none)
# TinyUSB is driven directly, so the SDK's stdio over USB stays off; UART stdio is unused too.
pico_enable_stdio_usb(voltergeist-rx 0)
pico_enable_stdio_uart(voltergeist-rx 0)
pico_set_program_name(voltergeist-rx "voltergeist-rx")
pico_set_program_description(voltergeist-rx "voltergeist frames over USB serial to an MCP4728")
pico_add_extra_outputs(voltergeist-rx)
