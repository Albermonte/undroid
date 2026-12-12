// SPDX-License-Identifier: MIT
#include "Validate.h"

#include <aidl/android/hardware/graphics/common/BufferUsage.h>
#include <aidl/android/hardware/graphics/common/PixelFormat.h>

#include <cstdio>

using aidl::android::hardware::camera::device::Stream;
using aidl::android::hardware::camera::device::StreamRotation;
using aidl::android::hardware::camera::device::StreamType;
using aidl::android::hardware::graphics::common::BufferUsage;
using aidl::android::hardware::graphics::common::PixelFormat;

namespace {

constexpr int kMaxProcessed = 3;
constexpr int kMaxStalling = 1;

bool inStreamTable(const Metadata& info, const Stream& s) {
    const camera_metadata_ro_entry_t e = info.find(ANDROID_SCALER_AVAILABLE_STREAM_CONFIGURATIONS);
    for (size_t i = 0; i + 3 < e.count; i += 4)
        if (e.data.i32[i] == static_cast<int32_t>(s.format) && e.data.i32[i + 1] == s.width && e.data.i32[i + 2] == s.height &&
            e.data.i32[i + 3] == ANDROID_SCALER_AVAILABLE_STREAM_CONFIGURATIONS_OUTPUT)
            return true;
    return false;
}

std::string describe(const Stream& s) {
    char text[64];
    std::snprintf(text, sizeof text, "stream %d %dx%d format 0x%x", s.id, s.width, s.height, static_cast<unsigned>(s.format));
    return text;
}

}

StreamOverride overrideFor(int32_t format, int64_t consumerUsage) {
    const int64_t usage = static_cast<int64_t>(BufferUsage::CAMERA_OUTPUT) | static_cast<int64_t>(BufferUsage::CPU_WRITE_OFTEN);
    if (format != static_cast<int32_t>(PixelFormat::IMPLEMENTATION_DEFINED)) return {format, usage};
    const bool encoder = consumerUsage & static_cast<int64_t>(BufferUsage::VIDEO_ENCODER);
    return {static_cast<int32_t>(encoder ? PixelFormat::YCBCR_420_888 : PixelFormat::RGBA_8888), usage};
}

std::optional<std::string> validateStreams(std::span<const Stream> streams, Facing facing) {
    if (streams.empty()) return "no output streams";
    const Metadata info = buildStaticInfo(facing);
    int processed = 0;
    int stalling = 0;
    for (const Stream& s : streams) {
        if (s.streamType != StreamType::OUTPUT) return describe(s) + ": input streams are not supported";
        if (s.rotation != StreamRotation::ROTATION_0) return describe(s) + ": rotation is not supported";
        if (!inStreamTable(info, s)) return describe(s) + ": not in the stream configuration table";
        (s.format == PixelFormat::BLOB ? stalling : processed)++;
    }
    if (processed > kMaxProcessed)
        return std::to_string(processed) + " processed outputs, at most " + std::to_string(kMaxProcessed);
    if (stalling > kMaxStalling) return std::to_string(stalling) + " stalling outputs, at most " + std::to_string(kMaxStalling);
    return std::nullopt;
}
