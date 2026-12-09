// SPDX-License-Identifier: MIT
#include "Results.h"

#include <initializer_list>

namespace {

constexpr int64_t kFrameDurationNs = 33333333;
constexpr int64_t kExposureTimeNs = 16666666;
constexpr int32_t kSensitivity = 100;
constexpr uint8_t kPipelineDepth = 4;

template <class T>
void put(Metadata& m, uint32_t tag, std::initializer_list<T> values) {
    m.set(tag, std::span<const T>(values.begin(), values.size()));
}

int32_t asInt(uint32_t v) { return static_cast<int32_t>(v); }

}

Metadata buildResult(const Metadata& settings, const ThreeAState& threeA, int64_t timestampNs, Rect cropActiveArray) {
    Metadata m = settings;
    put<int64_t>(m, ANDROID_SENSOR_TIMESTAMP, {timestampNs});
    put<uint8_t>(m, ANDROID_CONTROL_AE_STATE, {threeA.aeState});
    put<uint8_t>(m, ANDROID_CONTROL_AF_STATE, {threeA.afState});
    put<uint8_t>(m, ANDROID_CONTROL_AWB_STATE, {threeA.awbState});
    put<int32_t>(m, ANDROID_CONTROL_AF_TRIGGER_ID, {threeA.afTriggerId});
    put<int32_t>(m, ANDROID_CONTROL_AE_PRECAPTURE_ID, {threeA.aePrecaptureId});
    put<int32_t>(m, ANDROID_SCALER_CROP_REGION,
                 {asInt(cropActiveArray.x), asInt(cropActiveArray.y), asInt(cropActiveArray.w), asInt(cropActiveArray.h)});
    put<uint8_t>(m, ANDROID_LENS_STATE, {ANDROID_LENS_STATE_STATIONARY});
    put<int64_t>(m, ANDROID_SENSOR_FRAME_DURATION, {kFrameDurationNs});
    put<int64_t>(m, ANDROID_SENSOR_EXPOSURE_TIME, {kExposureTimeNs});
    put<int32_t>(m, ANDROID_SENSOR_SENSITIVITY, {kSensitivity});
    put<uint8_t>(m, ANDROID_STATISTICS_FACE_DETECT_MODE, {ANDROID_STATISTICS_FACE_DETECT_MODE_OFF});
    put<uint8_t>(m, ANDROID_REQUEST_PIPELINE_DEPTH, {kPipelineDepth});
    return m;
}
