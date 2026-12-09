// SPDX-License-Identifier: MIT
#include "Modes.h"

#include <algorithm>
#include <cmath>

namespace {

constexpr Mode kWide = {1280, 720};
constexpr Mode kNarrow = {640, 480};
constexpr float kMaxZoom = 4.0f;

uint32_t roundToPixel(double v) { return static_cast<uint32_t>(std::lround(std::max(v, 0.0))); }

}

Mode pickMode(std::span<const OutputSpec> outputs) {
    for (const OutputSpec& o : outputs)
        if (o.width * 9 == o.height * 16 || o.width > kNarrow.width) return kWide;
    return kNarrow;
}

Rect modeRect(Mode mode) {
    const uint32_t w = mode.width * kWide.height / mode.height;
    return {(kWide.width - w) / 2, 0, w, kWide.height};
}

Rect clipToMode(Mode mode, Rect cropRegion) {
    const Rect m = modeRect(mode);
    const uint32_t x0 = std::max(cropRegion.x, m.x);
    const uint32_t y0 = std::max(cropRegion.y, m.y);
    const uint32_t x1 = std::min(cropRegion.x + cropRegion.w, m.x + m.w);
    const uint32_t y1 = std::min(cropRegion.y + cropRegion.h, m.y + m.h);
    if (x1 <= x0 || y1 <= y0) return m;
    return {x0, y0, x1 - x0, y1 - y0};
}

Rect cropFor(Mode mode, uint32_t outW, uint32_t outH, Rect cropRegion, float zoom) {
    const Rect m = modeRect(mode);
    const Rect visible = clipToMode(mode, cropRegion);
    const double ratio = std::isfinite(zoom) ? std::clamp(zoom, 1.0f, kMaxZoom) : 1.0;
    double w = visible.w / ratio;
    double h = visible.h / ratio;
    if (w * outH > h * outW)
        w = h * outW / outH;
    else
        h = w * outH / outW;
    const double scale = static_cast<double>(mode.width) / m.w;
    const double cx = visible.x + visible.w / 2.0 - m.x;
    const double cy = visible.y + visible.h / 2.0 - m.y;
    const uint32_t rw = std::clamp<uint32_t>(roundToPixel(w * scale), 1, mode.width);
    const uint32_t rh = std::clamp<uint32_t>(roundToPixel(h * scale), 1, mode.height);
    const uint32_t rx = std::min(roundToPixel((cx - w / 2) * scale), mode.width - rw);
    const uint32_t ry = std::min(roundToPixel((cy - h / 2) * scale), mode.height - rh);
    return {rx, ry, rw, rh};
}
