// SPDX-License-Identifier: MIT
#include "../Modes.h"
#include "Test.h"

#include <initializer_list>
#include <string>
#include <vector>

namespace {

constexpr Rect kFull = {0, 0, 1280, 720};

std::string text(Mode m) { return std::to_string(m.width) + "x" + std::to_string(m.height); }

std::string text(Rect r) {
    return "{" + std::to_string(r.x) + "," + std::to_string(r.y) + "," + std::to_string(r.w) + "," + std::to_string(r.h) + "}";
}

Mode pick(std::initializer_list<OutputSpec> outputs) { return pickMode(std::vector<OutputSpec>(outputs)); }

}

TEST(pickModeCoversTheOutputs) {
    EXPECT((pick({{640, 480}}) == Mode{640, 480}), text(pick({{640, 480}})));
    EXPECT((pick({{640, 360}}) == Mode{1280, 720}), text(pick({{640, 360}})));
    EXPECT((pick({{960, 720}}) == Mode{1280, 720}), text(pick({{960, 720}})));
    EXPECT((pick({{320, 240}, {640, 480}}) == Mode{640, 480}), text(pick({{320, 240}, {640, 480}})));
    EXPECT((pick({{640, 480}, {1280, 720}}) == Mode{1280, 720}), text(pick({{640, 480}, {1280, 720}})));
}

TEST(modeRectIsTheActiveArrayTheModeCovers) {
    EXPECT((modeRect({640, 480}) == Rect{160, 0, 960, 720}), text(modeRect({640, 480})));
    EXPECT((modeRect({1280, 720}) == kFull), text(modeRect({1280, 720})));
}

TEST(cropForTakesTheCentredOutputAspect) {
    const Rect wide4x3 = cropFor({1280, 720}, 640, 480, kFull, 1.0f);
    EXPECT((wide4x3 == Rect{160, 0, 960, 720}), text(wide4x3));
    const Rect zoomed = cropFor({1280, 720}, 640, 480, kFull, 2.0f);
    EXPECT((zoomed == Rect{400, 180, 480, 360}), text(zoomed));
    const Rect narrow4x3 = cropFor({640, 480}, 640, 480, kFull, 1.0f);
    EXPECT((narrow4x3 == Rect{0, 0, 640, 480}), text(narrow4x3));
    const Rect narrow16x9 = cropFor({640, 480}, 640, 360, kFull, 1.0f);
    EXPECT((narrow16x9 == Rect{0, 60, 640, 360}), text(narrow16x9));
}

TEST(cropForAppliesTheCropRegion) {
    const Rect left = cropFor({1280, 720}, 640, 360, {0, 0, 640, 360}, 1.0f);
    EXPECT((left == Rect{0, 0, 640, 360}), text(left));
    const Rect outside = cropFor({640, 480}, 640, 480, {0, 0, 100, 100}, 1.0f);
    EXPECT((outside == Rect{0, 0, 640, 480}), text(outside));
}

TEST(clipToModeIntersectsTheCropRegion) {
    EXPECT((clipToMode({640, 480}, kFull) == Rect{160, 0, 960, 720}), text(clipToMode({640, 480}, kFull)));
    EXPECT((clipToMode({1280, 720}, {100, 50, 200, 100}) == Rect{100, 50, 200, 100}),
           text(clipToMode({1280, 720}, {100, 50, 200, 100})));
    EXPECT((clipToMode({640, 480}, {0, 0, 100, 100}) == Rect{160, 0, 960, 720}), text(clipToMode({640, 480}, {0, 0, 100, 100})));
}
