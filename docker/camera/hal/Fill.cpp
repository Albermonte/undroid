// SPDX-License-Identifier: MIT
#include "Fill.h"

#include <algorithm>
#include <cmath>
#include <vector>

namespace {

constexpr uint32_t kOne = 256;

struct Axis {
    std::vector<uint32_t> near, far, weight, chroma;
};

Axis axis(uint32_t turnedStart, uint32_t length, uint32_t frameLength, uint32_t count, bool reverse) {
    const uint32_t start = reverse ? frameLength - turnedStart - length : turnedStart;
    Axis a;
    a.near.resize(count);
    a.far.resize(count);
    a.weight.resize(count);
    const uint32_t last = start + length - 1;
    const double step = static_cast<double>(length) / count;
    for (uint32_t o = 0; o < count; o++) {
        const uint32_t p = reverse ? count - 1 - o : o;
        const double s = std::clamp(start + (p + 0.5) * step - 0.5, static_cast<double>(start), static_cast<double>(last));
        const uint32_t i = static_cast<uint32_t>(s);
        a.near[o] = i;
        a.far[o] = std::min(i + 1, last);
        a.weight[o] = static_cast<uint32_t>(std::lround((s - i) * kOne));
    }
    const uint32_t chromaCount = (count + 1) / 2;
    a.chroma.resize(chromaCount);
    for (uint32_t c = 0; c < chromaCount; c++) {
        const uint32_t p = reverse ? chromaCount - 1 - c : c;
        const double s = start + (2 * p + 1) * step;
        a.chroma[c] = std::clamp(static_cast<uint32_t>(s / 2), start / 2, last / 2);
    }
    return a;
}

struct Sampler {
    const uint8_t* luma;
    const uint8_t* chroma;
    uint32_t stride;
    Axis x, y;

    Sampler(const uint8_t* nv12, Mode mode, Rect crop, bool rotate180, uint32_t outW, uint32_t outH)
        : luma(nv12),
          chroma(nv12 + mode.width * mode.height),
          stride(mode.width),
          x(axis(crop.x, crop.w, mode.width, outW, rotate180)),
          y(axis(crop.y, crop.h, mode.height, outH, rotate180)) {}

    void lumaRow(uint32_t row, uint8_t* out) const {
        const uint8_t* top = luma + y.near[row] * stride;
        const uint8_t* bottom = luma + y.far[row] * stride;
        const uint32_t wy = y.weight[row];
        const size_t count = x.near.size();
        for (size_t o = 0; o < count; o++) {
            const uint32_t wx = x.weight[o];
            const uint32_t upper = top[x.near[o]] * (kOne - wx) + top[x.far[o]] * wx;
            const uint32_t lower = bottom[x.near[o]] * (kOne - wx) + bottom[x.far[o]] * wx;
            out[o] = static_cast<uint8_t>((upper * (kOne - wy) + lower * wy + kOne * kOne / 2) / (kOne * kOne));
        }
    }

    const uint8_t* chromaAt(uint32_t column, uint32_t row) const {
        return chroma + y.chroma[row] * stride + x.chroma[column] * 2;
    }
};

uint8_t clampByte(int v) { return static_cast<uint8_t>(std::clamp(v, 0, 255)); }

}

void nv12ToPlanes(const uint8_t* nv12, Mode mode, Rect crop, bool rotate180, uint32_t outW, uint32_t outH,
                  const Planes& out) {
    const Sampler s(nv12, mode, crop, rotate180, outW, outH);
    for (uint32_t row = 0; row < outH; row++) s.lumaRow(row, out.y + row * out.yStride);
    for (uint32_t row = 0; row < (outH + 1) / 2; row++) {
        uint8_t* u = out.u + row * out.uvStride;
        uint8_t* v = out.v + row * out.uvStride;
        for (uint32_t column = 0; column < (outW + 1) / 2; column++) {
            const uint8_t* uv = s.chromaAt(column, row);
            u[column * out.uvStep] = uv[0];
            v[column * out.uvStep] = uv[1];
        }
    }
}

void nv12ToRgba(const uint8_t* nv12, Mode mode, Rect crop, bool rotate180, uint32_t outW, uint32_t outH, uint8_t* rgba,
                uint32_t strideBytes) {
    const Sampler s(nv12, mode, crop, rotate180, outW, outH);
    std::vector<uint8_t> luma(outW);
    for (uint32_t row = 0; row < outH; row++) {
        s.lumaRow(row, luma.data());
        uint8_t* px = rgba + row * strideBytes;
        for (uint32_t column = 0; column < outW; column++, px += 4) {
            const uint8_t* uv = s.chromaAt(column / 2, row / 2);
            const int c = 298 * (luma[column] - 16) + 128;
            const int d = uv[0] - 128;
            const int e = uv[1] - 128;
            px[0] = clampByte((c + 409 * e) >> 8);
            px[1] = clampByte((c - 100 * d - 208 * e) >> 8);
            px[2] = clampByte((c + 516 * d) >> 8);
            px[3] = 255;
        }
    }
}
