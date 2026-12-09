// SPDX-License-Identifier: MIT
#pragma once

#include "Metadata.h"
#include "StaticInfo.h"

#include <cstdint>

struct ThreeAState {
    uint8_t aeState, afState, awbState;
    int32_t afTriggerId, aePrecaptureId;
};

class ThreeA {
  public:
    ThreeAState apply(const Metadata& settings, Facing facing);

  private:
    uint8_t nextAfState(uint8_t mode, uint8_t trigger);

    uint8_t afMode_ = ANDROID_CONTROL_AF_MODE_OFF;
    uint8_t afState_ = ANDROID_CONTROL_AF_STATE_INACTIVE;
    int32_t afTriggerId_ = 0;
    int32_t aePrecaptureId_ = 0;
};
