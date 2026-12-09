// SPDX-License-Identifier: MIT
#include "Templates.h"

#include <initializer_list>
#include <optional>

using aidl::android::hardware::camera::device::RequestTemplate;

namespace {

template <class T>
void put(Metadata& m, uint32_t tag, std::initializer_list<T> values) {
    m.set(tag, std::span<const T>(values.begin(), values.size()));
}

void putFirst(Metadata& to, uint32_t toTag, const Metadata& from, uint32_t fromTag) {
    const camera_metadata_ro_entry_t e = from.find(fromTag);
    to.set(toTag, std::span<const float>(e.data.f, e.count > 0 ? 1 : 0));
}

std::optional<uint8_t> intentOf(RequestTemplate type) {
    switch (type) {
    case RequestTemplate::PREVIEW: return ANDROID_CONTROL_CAPTURE_INTENT_PREVIEW;
    case RequestTemplate::STILL_CAPTURE: return ANDROID_CONTROL_CAPTURE_INTENT_STILL_CAPTURE;
    case RequestTemplate::VIDEO_RECORD: return ANDROID_CONTROL_CAPTURE_INTENT_VIDEO_RECORD;
    case RequestTemplate::VIDEO_SNAPSHOT: return ANDROID_CONTROL_CAPTURE_INTENT_VIDEO_SNAPSHOT;
    default: return std::nullopt;
    }
}

}

Metadata buildTemplate(RequestTemplate type, Facing facing) {
    const std::optional<uint8_t> intent = intentOf(type);
    if (!intent) return {};
    const bool video = type == RequestTemplate::VIDEO_RECORD || type == RequestTemplate::VIDEO_SNAPSHOT;
    const Metadata info = buildStaticInfo(facing);
    const camera_metadata_ro_entry_t active = info.find(ANDROID_SENSOR_INFO_ACTIVE_ARRAY_SIZE);
    Metadata m;

    put<uint8_t>(m, ANDROID_CONTROL_CAPTURE_INTENT, {*intent});
    put<uint8_t>(m, ANDROID_CONTROL_MODE, {ANDROID_CONTROL_MODE_AUTO});
    put<uint8_t>(m, ANDROID_CONTROL_AE_MODE, {ANDROID_CONTROL_AE_MODE_ON});
    put<int32_t>(m, ANDROID_CONTROL_AE_TARGET_FPS_RANGE, {video ? 30 : 15, 30});
    put<uint8_t>(m, ANDROID_CONTROL_AE_ANTIBANDING_MODE, {ANDROID_CONTROL_AE_ANTIBANDING_MODE_AUTO});
    put<int32_t>(m, ANDROID_CONTROL_AE_EXPOSURE_COMPENSATION, {0});
    put<uint8_t>(m, ANDROID_CONTROL_AE_LOCK, {ANDROID_CONTROL_AE_LOCK_OFF});
    put<uint8_t>(m, ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER, {ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER_IDLE});
    const uint8_t afMode = facing == Facing::Front ? ANDROID_CONTROL_AF_MODE_OFF
                           : video                ? ANDROID_CONTROL_AF_MODE_CONTINUOUS_VIDEO
                                                  : ANDROID_CONTROL_AF_MODE_CONTINUOUS_PICTURE;
    put<uint8_t>(m, ANDROID_CONTROL_AF_MODE, {afMode});
    put<uint8_t>(m, ANDROID_CONTROL_AF_TRIGGER, {ANDROID_CONTROL_AF_TRIGGER_IDLE});
    put<uint8_t>(m, ANDROID_CONTROL_AWB_MODE, {ANDROID_CONTROL_AWB_MODE_AUTO});
    put<uint8_t>(m, ANDROID_CONTROL_AWB_LOCK, {ANDROID_CONTROL_AWB_LOCK_OFF});
    put<uint8_t>(m, ANDROID_CONTROL_EFFECT_MODE, {ANDROID_CONTROL_EFFECT_MODE_OFF});
    put<uint8_t>(m, ANDROID_CONTROL_SCENE_MODE, {ANDROID_CONTROL_SCENE_MODE_DISABLED});
    put<uint8_t>(m, ANDROID_CONTROL_VIDEO_STABILIZATION_MODE, {ANDROID_CONTROL_VIDEO_STABILIZATION_MODE_OFF});
    put<float>(m, ANDROID_CONTROL_ZOOM_RATIO, {1.0f});
    m.set(ANDROID_SCALER_CROP_REGION, std::span<const int32_t>(active.data.i32, active.count));

    put<uint8_t>(m, ANDROID_JPEG_QUALITY, {95});
    put<uint8_t>(m, ANDROID_JPEG_THUMBNAIL_QUALITY, {85});
    put<int32_t>(m, ANDROID_JPEG_THUMBNAIL_SIZE, {256, 144});
    put<int32_t>(m, ANDROID_JPEG_ORIENTATION, {0});

    put<uint8_t>(m, ANDROID_NOISE_REDUCTION_MODE, {ANDROID_NOISE_REDUCTION_MODE_FAST});
    put<uint8_t>(m, ANDROID_EDGE_MODE, {ANDROID_EDGE_MODE_FAST});
    put<uint8_t>(m, ANDROID_COLOR_CORRECTION_ABERRATION_MODE, {ANDROID_COLOR_CORRECTION_ABERRATION_MODE_FAST});
    put<uint8_t>(m, ANDROID_HOT_PIXEL_MODE, {ANDROID_HOT_PIXEL_MODE_FAST});
    put<uint8_t>(m, ANDROID_SHADING_MODE, {ANDROID_SHADING_MODE_FAST});

    put<uint8_t>(m, ANDROID_STATISTICS_FACE_DETECT_MODE, {ANDROID_STATISTICS_FACE_DETECT_MODE_OFF});
    put<uint8_t>(m, ANDROID_STATISTICS_LENS_SHADING_MAP_MODE, {ANDROID_STATISTICS_LENS_SHADING_MAP_MODE_OFF});
    put<uint8_t>(m, ANDROID_FLASH_MODE, {ANDROID_FLASH_MODE_OFF});

    putFirst(m, ANDROID_LENS_FOCAL_LENGTH, info, ANDROID_LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
    putFirst(m, ANDROID_LENS_APERTURE, info, ANDROID_LENS_INFO_AVAILABLE_APERTURES);
    put<uint8_t>(m, ANDROID_LENS_OPTICAL_STABILIZATION_MODE, {ANDROID_LENS_OPTICAL_STABILIZATION_MODE_OFF});
    put<int32_t>(m, ANDROID_SENSOR_TEST_PATTERN_MODE, {ANDROID_SENSOR_TEST_PATTERN_MODE_OFF});
    return m;
}
