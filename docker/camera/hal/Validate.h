// SPDX-License-Identifier: MIT
#pragma once

#include "StaticInfo.h"

#include <aidl/android/hardware/camera/device/Stream.h>

#include <cstdint>
#include <optional>
#include <span>
#include <string>

struct StreamOverride {
    int32_t format;
    int64_t usage;
};

StreamOverride overrideFor(int32_t format, int64_t consumerUsage);
std::optional<std::string> validateStreams(std::span<const aidl::android::hardware::camera::device::Stream> streams,
                                           Facing facing);
