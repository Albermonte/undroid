// SPDX-License-Identifier: MIT
#pragma once

#include "Modes.h"

#include <cstdint>

struct Planes {
    uint8_t* y;
    uint8_t* u;
    uint8_t* v;
    uint32_t yStride, uvStride, uvStep;
};

void nv12ToPlanes(const uint8_t* nv12, Mode mode, Rect crop, bool rotate180, uint32_t outW, uint32_t outH,
                  const Planes& out);
void nv12ToRgba(const uint8_t* nv12, Mode mode, Rect crop, bool rotate180, uint32_t outW, uint32_t outH, uint8_t* rgba,
                uint32_t strideBytes);
