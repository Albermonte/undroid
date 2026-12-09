// SPDX-License-Identifier: MIT
#include "../ThreeA.h"
#include "Test.h"

#include <string>

namespace {

struct Controls {
    uint8_t controlMode = ANDROID_CONTROL_MODE_AUTO;
    uint8_t afMode = ANDROID_CONTROL_AF_MODE_CONTINUOUS_PICTURE;
    uint8_t afTrigger = ANDROID_CONTROL_AF_TRIGGER_IDLE;
    uint8_t precapture = ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER_IDLE;
    uint8_t aeLock = ANDROID_CONTROL_AE_LOCK_OFF;
    uint8_t awbLock = ANDROID_CONTROL_AWB_LOCK_OFF;
};

void put(Metadata& m, uint32_t tag, uint8_t value) { m.set(tag, std::span<const uint8_t>(&value, 1)); }

Metadata settings(const Controls& c) {
    Metadata m;
    put(m, ANDROID_CONTROL_MODE, c.controlMode);
    put(m, ANDROID_CONTROL_AE_MODE, ANDROID_CONTROL_AE_MODE_ON);
    put(m, ANDROID_CONTROL_AWB_MODE, ANDROID_CONTROL_AWB_MODE_AUTO);
    put(m, ANDROID_CONTROL_AF_MODE, c.afMode);
    put(m, ANDROID_CONTROL_AF_TRIGGER, c.afTrigger);
    put(m, ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER, c.precapture);
    put(m, ANDROID_CONTROL_AE_LOCK, c.aeLock);
    put(m, ANDROID_CONTROL_AWB_LOCK, c.awbLock);
    return m;
}

Metadata withId(Metadata m, uint32_t tag, int32_t id) {
    m.set(tag, std::span<const int32_t>(&id, 1));
    return m;
}

std::string text(const ThreeAState& s) {
    return "ae=" + std::to_string(s.aeState) + " af=" + std::to_string(s.afState) + " awb=" + std::to_string(s.awbState);
}

}

TEST(aeAndAwbConvergeOnTheFirstFrame) {
    ThreeA threeA;
    const ThreeAState s = threeA.apply(settings({}), Facing::Back);
    EXPECT(s.aeState == ANDROID_CONTROL_AE_STATE_CONVERGED, text(s));
    EXPECT(s.awbState == ANDROID_CONTROL_AWB_STATE_CONVERGED, text(s));
}

TEST(afTriggerLocksOnTheNextFrame) {
    for (uint8_t mode : {ANDROID_CONTROL_AF_MODE_AUTO, ANDROID_CONTROL_AF_MODE_CONTINUOUS_PICTURE,
                         ANDROID_CONTROL_AF_MODE_CONTINUOUS_VIDEO}) {
        ThreeA threeA;
        threeA.apply(settings({.afMode = mode}), Facing::Back);
        const ThreeAState start = threeA.apply(settings({.afMode = mode, .afTrigger = ANDROID_CONTROL_AF_TRIGGER_START}), Facing::Back);
        if (mode == ANDROID_CONTROL_AF_MODE_AUTO)
            EXPECT(start.afState == ANDROID_CONTROL_AF_STATE_ACTIVE_SCAN, "mode " + std::to_string(mode) + " " + text(start));
        const ThreeAState next = threeA.apply(settings({.afMode = mode}), Facing::Back);
        EXPECT(next.afState == ANDROID_CONTROL_AF_STATE_FOCUSED_LOCKED, "mode " + std::to_string(mode) + " " + text(next));
        const ThreeAState held = threeA.apply(settings({.afMode = mode}), Facing::Back);
        EXPECT(held.afState == ANDROID_CONTROL_AF_STATE_FOCUSED_LOCKED, "mode " + std::to_string(mode) + " " + text(held));
        const ThreeAState cancel = threeA.apply(settings({.afMode = mode, .afTrigger = ANDROID_CONTROL_AF_TRIGGER_CANCEL}), Facing::Back);
        EXPECT(cancel.afState == ANDROID_CONTROL_AF_STATE_INACTIVE, "mode " + std::to_string(mode) + " " + text(cancel));
    }
}

TEST(frontAfStaysInactive) {
    ThreeA threeA;
    const ThreeAState start = threeA.apply(settings({.afTrigger = ANDROID_CONTROL_AF_TRIGGER_START}), Facing::Front);
    const ThreeAState next = threeA.apply(settings({}), Facing::Front);
    EXPECT(start.afState == ANDROID_CONTROL_AF_STATE_INACTIVE, text(start));
    EXPECT(next.afState == ANDROID_CONTROL_AF_STATE_INACTIVE, text(next));
}

TEST(precaptureConvergesOnTheNextFrame) {
    ThreeA threeA;
    const ThreeAState start = threeA.apply(settings({.precapture = ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER_START}), Facing::Back);
    EXPECT(start.aeState == ANDROID_CONTROL_AE_STATE_PRECAPTURE, text(start));
    const ThreeAState next = threeA.apply(settings({}), Facing::Back);
    EXPECT(next.aeState == ANDROID_CONTROL_AE_STATE_CONVERGED, text(next));
}

TEST(locksReportLocked) {
    ThreeA threeA;
    const ThreeAState ae = threeA.apply(settings({.aeLock = ANDROID_CONTROL_AE_LOCK_ON}), Facing::Back);
    EXPECT(ae.aeState == ANDROID_CONTROL_AE_STATE_LOCKED, text(ae));
    EXPECT(ae.awbState == ANDROID_CONTROL_AWB_STATE_CONVERGED, text(ae));
    const ThreeAState awb = threeA.apply(settings({.awbLock = ANDROID_CONTROL_AWB_LOCK_ON}), Facing::Back);
    EXPECT(awb.aeState == ANDROID_CONTROL_AE_STATE_CONVERGED, text(awb));
    EXPECT(awb.awbState == ANDROID_CONTROL_AWB_STATE_LOCKED, text(awb));
}

TEST(controlModeOffIsInactive) {
    ThreeA threeA;
    const ThreeAState s = threeA.apply(
        settings({.controlMode = ANDROID_CONTROL_MODE_OFF, .afTrigger = ANDROID_CONTROL_AF_TRIGGER_START,
                  .precapture = ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER_START, .aeLock = ANDROID_CONTROL_AE_LOCK_ON}),
        Facing::Back);
    EXPECT(s.aeState == ANDROID_CONTROL_AE_STATE_INACTIVE, text(s));
    EXPECT(s.afState == ANDROID_CONTROL_AF_STATE_INACTIVE, text(s));
    EXPECT(s.awbState == ANDROID_CONTROL_AWB_STATE_INACTIVE, text(s));
}

TEST(triggerIdsStayUntilTheNextTrigger) {
    ThreeA threeA;
    const Metadata af = withId(settings({.afMode = ANDROID_CONTROL_AF_MODE_AUTO, .afTrigger = ANDROID_CONTROL_AF_TRIGGER_START}),
                               ANDROID_CONTROL_AF_TRIGGER_ID, 7);
    const Metadata ae = withId(settings({.afMode = ANDROID_CONTROL_AF_MODE_AUTO,
                                         .precapture = ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER_START}),
                               ANDROID_CONTROL_AE_PRECAPTURE_ID, 9);
    threeA.apply(af, Facing::Back);
    threeA.apply(ae, Facing::Back);
    const ThreeAState later = threeA.apply(settings({.afMode = ANDROID_CONTROL_AF_MODE_AUTO}), Facing::Back);
    EXPECT(later.afTriggerId == 7, std::to_string(later.afTriggerId));
    EXPECT(later.aePrecaptureId == 9, std::to_string(later.aePrecaptureId));
}
