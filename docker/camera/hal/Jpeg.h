// SPDX-License-Identifier: MIT
#pragma once

#include "Modes.h"
#include "Settings.h"

#include <cstddef>
#include <cstdint>
#include <span>
#include <string>

size_t encodeJpeg(const uint8_t* nv12, Mode mode, Rect crop, bool rotate180, uint32_t outW, uint32_t outH, int quality,
                  std::span<const uint8_t> app1, uint8_t* out, size_t cap);
size_t encodeStill(const uint8_t* nv12, Mode mode, Rect crop, bool rotate180, uint32_t outW, uint32_t outH,
                   const JpegSettings& settings, const std::string& dateTime, uint8_t* out, size_t cap);
