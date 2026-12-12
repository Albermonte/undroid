// SPDX-License-Identifier: MIT
#pragma once

#include <cstdint>
#include <span>

struct Mode {
    uint32_t width, height;
    bool operator==(const Mode&) const = default;
};

struct Rect {
    uint32_t x, y, w, h;
    bool operator==(const Rect&) const = default;
};

struct OutputSpec {
    uint32_t width, height;
};

Mode pickMode(std::span<const OutputSpec> outputs);
Rect modeRect(Mode mode);
Rect clipToMode(Mode mode, Rect cropRegion);
Rect cropFor(Mode mode, uint32_t outW, uint32_t outH, Rect cropRegion, float zoom);
