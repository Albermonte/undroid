// SPDX-License-Identifier: MIT
#include "ThreeA.h"

namespace {

uint8_t byteOf(const Metadata& m, uint32_t tag, uint8_t fallback) {
    const camera_metadata_ro_entry_t e = m.find(tag);
    return e.count == 1 && e.type == TYPE_BYTE ? e.data.u8[0] : fallback;
}

void readId(const Metadata& m, uint32_t tag, int32_t& id) {
    const camera_metadata_ro_entry_t e = m.find(tag);
    if (e.count == 1 && e.type == TYPE_INT32) id = e.data.i32[0];
}

uint8_t aeState(const Metadata& settings, bool controlOff) {
    if (controlOff || byteOf(settings, ANDROID_CONTROL_AE_MODE, ANDROID_CONTROL_AE_MODE_ON) == ANDROID_CONTROL_AE_MODE_OFF)
        return ANDROID_CONTROL_AE_STATE_INACTIVE;
    const bool locked = byteOf(settings, ANDROID_CONTROL_AE_LOCK, ANDROID_CONTROL_AE_LOCK_OFF) == ANDROID_CONTROL_AE_LOCK_ON;
    if (locked) return ANDROID_CONTROL_AE_STATE_LOCKED;
    switch (byteOf(settings, ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER, ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER_IDLE)) {
    case ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER_START: return ANDROID_CONTROL_AE_STATE_PRECAPTURE;
    case ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER_CANCEL: return ANDROID_CONTROL_AE_STATE_INACTIVE;
    default: return ANDROID_CONTROL_AE_STATE_CONVERGED;
    }
}

uint8_t awbState(const Metadata& settings, bool controlOff) {
    if (controlOff) return ANDROID_CONTROL_AWB_STATE_INACTIVE;
    const bool locked = byteOf(settings, ANDROID_CONTROL_AWB_LOCK, ANDROID_CONTROL_AWB_LOCK_OFF) == ANDROID_CONTROL_AWB_LOCK_ON;
    return locked ? ANDROID_CONTROL_AWB_STATE_LOCKED : ANDROID_CONTROL_AWB_STATE_CONVERGED;
}

}

ThreeAState ThreeA::apply(const Metadata& settings, Facing facing) {
    const bool controlOff = byteOf(settings, ANDROID_CONTROL_MODE, ANDROID_CONTROL_MODE_AUTO) == ANDROID_CONTROL_MODE_OFF;
    readId(settings, ANDROID_CONTROL_AF_TRIGGER_ID, afTriggerId_);
    readId(settings, ANDROID_CONTROL_AE_PRECAPTURE_ID, aePrecaptureId_);
    const uint8_t afMode = controlOff || facing == Facing::Front
                               ? ANDROID_CONTROL_AF_MODE_OFF
                               : byteOf(settings, ANDROID_CONTROL_AF_MODE, ANDROID_CONTROL_AF_MODE_OFF);
    const uint8_t afTrigger = byteOf(settings, ANDROID_CONTROL_AF_TRIGGER, ANDROID_CONTROL_AF_TRIGGER_IDLE);
    return {aeState(settings, controlOff), nextAfState(afMode, afTrigger), awbState(settings, controlOff), afTriggerId_,
            aePrecaptureId_};
}

uint8_t ThreeA::nextAfState(uint8_t mode, uint8_t trigger) {
    if (mode != afMode_) {
        afMode_ = mode;
        afState_ = ANDROID_CONTROL_AF_STATE_INACTIVE;
    }
    switch (mode) {
    case ANDROID_CONTROL_AF_MODE_AUTO:
    case ANDROID_CONTROL_AF_MODE_MACRO:
        if (trigger == ANDROID_CONTROL_AF_TRIGGER_START)
            afState_ = ANDROID_CONTROL_AF_STATE_ACTIVE_SCAN;
        else if (trigger == ANDROID_CONTROL_AF_TRIGGER_CANCEL)
            afState_ = ANDROID_CONTROL_AF_STATE_INACTIVE;
        else if (afState_ == ANDROID_CONTROL_AF_STATE_ACTIVE_SCAN)
            afState_ = ANDROID_CONTROL_AF_STATE_FOCUSED_LOCKED;
        break;
    case ANDROID_CONTROL_AF_MODE_CONTINUOUS_VIDEO:
    case ANDROID_CONTROL_AF_MODE_CONTINUOUS_PICTURE:
        if (trigger == ANDROID_CONTROL_AF_TRIGGER_START)
            afState_ = ANDROID_CONTROL_AF_STATE_FOCUSED_LOCKED;
        else if (trigger == ANDROID_CONTROL_AF_TRIGGER_CANCEL)
            afState_ = ANDROID_CONTROL_AF_STATE_INACTIVE;
        else if (afState_ == ANDROID_CONTROL_AF_STATE_INACTIVE)
            afState_ = ANDROID_CONTROL_AF_STATE_PASSIVE_FOCUSED;
        break;
    default: afState_ = ANDROID_CONTROL_AF_STATE_INACTIVE;
    }
    return afState_;
}
