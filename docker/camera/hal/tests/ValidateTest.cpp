// SPDX-License-Identifier: MIT
#include "../Validate.h"
#include "Test.h"

#include <aidl/android/hardware/graphics/common/BufferUsage.h>
#include <aidl/android/hardware/graphics/common/PixelFormat.h>

#include <string>
#include <vector>

using aidl::android::hardware::camera::device::Stream;
using aidl::android::hardware::camera::device::StreamRotation;
using aidl::android::hardware::camera::device::StreamType;
using aidl::android::hardware::graphics::common::BufferUsage;
using aidl::android::hardware::graphics::common::PixelFormat;

namespace {

constexpr int64_t kProducerUsage =
    static_cast<int64_t>(BufferUsage::CAMERA_OUTPUT) | static_cast<int64_t>(BufferUsage::CPU_WRITE_OFTEN);

Stream stream(int32_t id, PixelFormat format, int32_t w, int32_t h) {
    Stream s;
    s.id = id;
    s.streamType = StreamType::OUTPUT;
    s.width = w;
    s.height = h;
    s.format = format;
    s.rotation = StreamRotation::ROTATION_0;
    return s;
}

std::string verdict(const std::vector<Stream>& streams, Facing facing) {
    const std::optional<std::string> error = validateStreams(streams, facing);
    return error ? "rejected: " + *error : "accepted";
}

}

TEST(validateStreamsRejectsUnsupportedConfigurations) {
    std::vector<Stream> rotated = {stream(0, PixelFormat::YCBCR_420_888, 640, 480)};
    rotated[0].rotation = StreamRotation::ROTATION_90;
    std::vector<Stream> input = {stream(0, PixelFormat::YCBCR_420_888, 640, 480), stream(1, PixelFormat::YCBCR_420_888, 640, 480)};
    input[1].streamType = StreamType::INPUT;
    const std::vector<std::pair<const char*, std::vector<Stream>>> cases = {
        {"1920x1080 YUV", {stream(0, PixelFormat::YCBCR_420_888, 1920, 1080)}},
        {"four 320x240 YUV",
         {stream(0, PixelFormat::YCBCR_420_888, 320, 240), stream(1, PixelFormat::YCBCR_420_888, 320, 240),
          stream(2, PixelFormat::YCBCR_420_888, 320, 240), stream(3, PixelFormat::YCBCR_420_888, 320, 240)}},
        {"two BLOB", {stream(0, PixelFormat::BLOB, 640, 480), stream(1, PixelFormat::BLOB, 640, 480)}},
        {"640x360 BLOB", {stream(0, PixelFormat::BLOB, 640, 360)}},
        {"ROTATION_90", rotated},
        {"input stream", input},
        {"RGBA", {stream(0, PixelFormat::RGBA_8888, 640, 480)}},
        {"no streams", {}},
    };
    for (Facing facing : {Facing::Back, Facing::Front})
        for (const auto& [name, streams] : cases)
            EXPECT(validateStreams(streams, facing).has_value(), std::string(name) + ": " + verdict(streams, facing));
}

TEST(validateStreamsAcceptsTheSpecCombination) {
    const std::vector<Stream> streams = {stream(0, PixelFormat::YCBCR_420_888, 640, 480), stream(1, PixelFormat::BLOB, 1280, 720),
                                         stream(2, PixelFormat::IMPLEMENTATION_DEFINED, 1280, 720)};
    for (Facing facing : {Facing::Back, Facing::Front})
        EXPECT(!validateStreams(streams, facing).has_value(), verdict(streams, facing));
}

TEST(overrideForPicksTheProducedFormat) {
    const auto gpu = overrideFor(static_cast<int32_t>(PixelFormat::IMPLEMENTATION_DEFINED),
                                 static_cast<int64_t>(BufferUsage::GPU_TEXTURE) | static_cast<int64_t>(BufferUsage::COMPOSER_OVERLAY));
    EXPECT(gpu.format == static_cast<int32_t>(PixelFormat::RGBA_8888), std::to_string(gpu.format));
    const auto encoder = overrideFor(static_cast<int32_t>(PixelFormat::IMPLEMENTATION_DEFINED),
                                     static_cast<int64_t>(BufferUsage::VIDEO_ENCODER));
    EXPECT(encoder.format == static_cast<int32_t>(PixelFormat::YCBCR_420_888), std::to_string(encoder.format));
    const auto yuv = overrideFor(static_cast<int32_t>(PixelFormat::YCBCR_420_888), static_cast<int64_t>(BufferUsage::CPU_READ_OFTEN));
    EXPECT(yuv.format == static_cast<int32_t>(PixelFormat::YCBCR_420_888), std::to_string(yuv.format));
    const auto blob = overrideFor(static_cast<int32_t>(PixelFormat::BLOB), static_cast<int64_t>(BufferUsage::CPU_READ_OFTEN));
    EXPECT(blob.format == static_cast<int32_t>(PixelFormat::BLOB), std::to_string(blob.format));
    for (const auto& o : {gpu, encoder, yuv, blob}) EXPECT(o.usage == kProducerUsage, std::to_string(o.usage));
}
