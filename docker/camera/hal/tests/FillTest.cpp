// SPDX-License-Identifier: MIT
#include "../Fill.h"
#include "Test.h"

#include <array>
#include <cstdlib>
#include <string>
#include <vector>

namespace {

struct Yuv {
    uint8_t y, u, v;
};

constexpr std::array<Yuv, 4> kQuadrants = {{{40, 60, 70}, {90, 100, 110}, {160, 140, 150}, {210, 180, 190}}};

std::vector<uint8_t> quadrantNv12(Mode m) {
    std::vector<uint8_t> nv12(m.width * m.height * 3 / 2);
    for (uint32_t y = 0; y < m.height; y++)
        for (uint32_t x = 0; x < m.width; x++)
            nv12[y * m.width + x] = kQuadrants[(y >= m.height / 2) * 2 + (x >= m.width / 2)].y;
    uint8_t* uv = nv12.data() + m.width * m.height;
    for (uint32_t y = 0; y < m.height / 2; y++)
        for (uint32_t x = 0; x < m.width / 2; x++) {
            const Yuv q = kQuadrants[(y >= m.height / 4) * 2 + (x >= m.width / 4)];
            uv[y * m.width + 2 * x] = q.u;
            uv[y * m.width + 2 * x + 1] = q.v;
        }
    return nv12;
}

std::vector<uint8_t> uniformNv12(Mode m, Yuv c) {
    std::vector<uint8_t> nv12(m.width * m.height * 3 / 2, c.y);
    for (size_t i = m.width * m.height; i < nv12.size(); i += 2) {
        nv12[i] = c.u;
        nv12[i + 1] = c.v;
    }
    return nv12;
}

struct I420 {
    uint32_t width, height;
    std::vector<uint8_t> y, u, v;
    I420(uint32_t w, uint32_t h) : width(w), height(h), y(w * h), u(w * h / 4), v(w * h / 4) {}
    Planes planes() { return {y.data(), u.data(), v.data(), width, width / 2, 1}; }
    Yuv at(uint32_t px, uint32_t py) const {
        return {y[py * width + px], u[py / 2 * (width / 2) + px / 2], v[py / 2 * (width / 2) + px / 2]};
    }
};

std::string text(Yuv c) { return std::to_string(c.y) + "/" + std::to_string(c.u) + "/" + std::to_string(c.v); }

bool same(Yuv a, Yuv b) { return a.y == b.y && a.u == b.u && a.v == b.v; }

constexpr std::array<std::array<uint32_t, 2>, 4> centres(uint32_t w, uint32_t h) {
    return {{{w / 4, h / 4}, {w * 3 / 4, h / 4}, {w / 4, h * 3 / 4}, {w * 3 / 4, h * 3 / 4}}};
}

}

TEST(nv12ToPlanesCopiesTheQuadrants) {
    const Mode mode{64, 48};
    const std::vector<uint8_t> nv12 = quadrantNv12(mode);
    I420 out(64, 48);
    nv12ToPlanes(nv12.data(), mode, {0, 0, 64, 48}, false, 64, 48, out.planes());
    const auto points = centres(64, 48);
    for (size_t q = 0; q < 4; q++) {
        const Yuv got = out.at(points[q][0], points[q][1]);
        EXPECT(same(got, kQuadrants[q]), "quadrant " + std::to_string(q) + " is " + text(got));
    }
}

TEST(nv12ToPlanesRotate180SwapsOppositeQuadrants) {
    const Mode mode{64, 48};
    const std::vector<uint8_t> nv12 = quadrantNv12(mode);
    I420 out(64, 48);
    nv12ToPlanes(nv12.data(), mode, {0, 0, 64, 48}, true, 64, 48, out.planes());
    const auto points = centres(64, 48);
    for (size_t q = 0; q < 4; q++) {
        const Yuv got = out.at(points[q][0], points[q][1]);
        EXPECT(same(got, kQuadrants[3 - q]), "quadrant " + std::to_string(q) + " is " + text(got));
    }
}

TEST(nv12ToPlanesRotate180CropsTheTurnedFrame) {
    const Mode mode{64, 48};
    const std::vector<uint8_t> nv12 = quadrantNv12(mode);
    const struct {
        Rect crop;
        uint32_t width, height;
        std::array<size_t, 2> quadrants;
    } cases[] = {{{0, 0, 32, 24}, 32, 24, {3, 3}}, {{0, 0, 64, 24}, 64, 24, {3, 2}}, {{32, 24, 32, 24}, 32, 24, {0, 0}}};
    for (const auto& c : cases) {
        I420 out(c.width, c.height);
        nv12ToPlanes(nv12.data(), mode, c.crop, true, c.width, c.height, out.planes());
        const Yuv left = out.at(c.width / 4, c.height / 2);
        const Yuv right = out.at(c.width * 3 / 4, c.height / 2);
        const std::string where = "crop at " + std::to_string(c.crop.x) + "," + std::to_string(c.crop.y) + " ";
        EXPECT(same(left, kQuadrants[c.quadrants[0]]), where + "left is " + text(left));
        EXPECT(same(right, kQuadrants[c.quadrants[1]]), where + "right is " + text(right));
    }
}

TEST(nv12ToPlanesWritesInterleavedChroma) {
    const Mode mode{64, 48};
    const std::vector<uint8_t> nv12 = quadrantNv12(mode);
    std::vector<uint8_t> nv21(64 * 48 * 3 / 2);
    uint8_t* vu = nv21.data() + 64 * 48;
    nv12ToPlanes(nv12.data(), mode, {0, 0, 64, 48}, false, 64, 48, {nv21.data(), vu + 1, vu, 64, 64, 2});
    const auto points = centres(64, 48);
    for (size_t q = 0; q < 4; q++) {
        const uint32_t x = points[q][0], y = points[q][1];
        const Yuv got{nv21[y * 64 + x], vu[y / 2 * 64 + x / 2 * 2 + 1], vu[y / 2 * 64 + x / 2 * 2]};
        EXPECT(same(got, kQuadrants[q]), "quadrant " + std::to_string(q) + " is " + text(got));
    }
}

TEST(nv12ToPlanesScalesTheCrop) {
    const Mode mode{1280, 720};
    const std::vector<uint8_t> nv12 = quadrantNv12(mode);
    I420 out(320, 240);
    nv12ToPlanes(nv12.data(), mode, cropFor(mode, 320, 240, {0, 0, 1280, 720}, 1.0f), false, 320, 240, out.planes());
    const auto points = centres(320, 240);
    for (size_t q = 0; q < 4; q++) {
        const Yuv got = out.at(points[q][0], points[q][1]);
        EXPECT(same(got, kQuadrants[q]), "quadrant " + std::to_string(q) + " is " + text(got));
    }
}

TEST(nv12ToRgbaUsesLimitedRangeBt601) {
    const Mode mode{64, 48};
    const struct {
        Yuv in;
        std::array<int, 3> rgb;
        int tolerance;
    } cases[] = {{{235, 128, 128}, {255, 255, 255}, 2}, {{81, 90, 240}, {255, 0, 0}, 8}, {{16, 128, 128}, {0, 0, 0}, 2}};
    for (const auto& c : cases) {
        const std::vector<uint8_t> nv12 = uniformNv12(mode, c.in);
        const uint32_t stride = 64 * 4 + 16;
        std::vector<uint8_t> rgba(stride * 48);
        nv12ToRgba(nv12.data(), mode, {0, 0, 64, 48}, false, 64, 48, rgba.data(), stride);
        for (const auto& [x, y] : centres(64, 48)) {
            const uint8_t* px = &rgba[y * stride + x * 4];
            bool near = px[3] == 255;
            for (int i = 0; i < 3; i++) near = near && std::abs(px[i] - c.rgb[i]) <= c.tolerance;
            EXPECT(near, text(c.in) + " gives " + std::to_string(px[0]) + "," + std::to_string(px[1]) + "," +
                             std::to_string(px[2]) + "," + std::to_string(px[3]));
        }
    }
}

TEST(nv12ToRgbaRotate180SwapsOppositeQuadrants) {
    const Mode mode{64, 48};
    const std::vector<uint8_t> nv12 = quadrantNv12(mode);
    std::vector<uint8_t> straight(64 * 48 * 4), rotated(64 * 48 * 4);
    nv12ToRgba(nv12.data(), mode, {0, 0, 64, 48}, false, 64, 48, straight.data(), 64 * 4);
    nv12ToRgba(nv12.data(), mode, {0, 0, 64, 48}, true, 64, 48, rotated.data(), 64 * 4);
    const auto points = centres(64, 48);
    for (size_t q = 0; q < 4; q++) {
        const auto [x, y] = points[q];
        const auto [ox, oy] = points[3 - q];
        bool equal = true;
        for (int i = 0; i < 4; i++) equal = equal && rotated[(y * 64 + x) * 4 + i] == straight[(oy * 64 + ox) * 4 + i];
        EXPECT(equal, "quadrant " + std::to_string(q));
    }
}

TEST(nv12ToRgbaRotate180CropsTheTurnedFrame) {
    const Mode mode{64, 48};
    const std::vector<uint8_t> nv12 = quadrantNv12(mode);
    std::vector<uint8_t> straight(64 * 48 * 4), cropped(64 * 24 * 4);
    nv12ToRgba(nv12.data(), mode, {0, 0, 64, 48}, false, 64, 48, straight.data(), 64 * 4);
    nv12ToRgba(nv12.data(), mode, {0, 0, 64, 24}, true, 64, 24, cropped.data(), 64 * 4);
    const auto points = centres(64, 48);
    const struct {
        uint32_t x;
        size_t quadrant;
    } expected[] = {{16, 3}, {48, 2}};
    for (const auto& e : expected) {
        const auto [ox, oy] = points[e.quadrant];
        bool equal = true;
        for (int i = 0; i < 4; i++) equal = equal && cropped[(12 * 64 + e.x) * 4 + i] == straight[(oy * 64 + ox) * 4 + i];
        EXPECT(equal, "column " + std::to_string(e.x) + " is not quadrant " + std::to_string(e.quadrant));
    }
}
