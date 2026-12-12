// SPDX-License-Identifier: MIT
#include "../Templates.h"
#include "MetadataMatch.h"
#include "Test.h"

#include <algorithm>
#include <array>
#include <string>
#include <vector>

using aidl::android::hardware::camera::device::RequestTemplate;

namespace {

constexpr std::array kTemplates = {RequestTemplate::PREVIEW, RequestTemplate::STILL_CAPTURE, RequestTemplate::VIDEO_RECORD,
                                   RequestTemplate::VIDEO_SNAPSHOT};
constexpr std::array kFacings = {Facing::Back, Facing::Front};

std::string name(RequestTemplate type, Facing facing) {
    return std::to_string(static_cast<int>(type)) + (facing == Facing::Back ? " back" : " front");
}

uint8_t intentOf(RequestTemplate type) {
    switch (type) {
    case RequestTemplate::STILL_CAPTURE: return ANDROID_CONTROL_CAPTURE_INTENT_STILL_CAPTURE;
    case RequestTemplate::VIDEO_RECORD: return ANDROID_CONTROL_CAPTURE_INTENT_VIDEO_RECORD;
    case RequestTemplate::VIDEO_SNAPSHOT: return ANDROID_CONTROL_CAPTURE_INTENT_VIDEO_SNAPSHOT;
    default: return ANDROID_CONTROL_CAPTURE_INTENT_PREVIEW;
    }
}

std::vector<Expected> expected(RequestTemplate type, Facing facing) {
    const bool video = type == RequestTemplate::VIDEO_RECORD || type == RequestTemplate::VIDEO_SNAPSHOT;
    const bool back = facing == Facing::Back;
    const uint8_t afMode = !back  ? ANDROID_CONTROL_AF_MODE_OFF
                           : video ? ANDROID_CONTROL_AF_MODE_CONTINUOUS_VIDEO
                                   : ANDROID_CONTROL_AF_MODE_CONTINUOUS_PICTURE;
    return {
        {ANDROID_CONTROL_CAPTURE_INTENT, u8({intentOf(type)})},
        {ANDROID_CONTROL_MODE, u8({ANDROID_CONTROL_MODE_AUTO})},
        {ANDROID_CONTROL_AE_MODE, u8({ANDROID_CONTROL_AE_MODE_ON})},
        {ANDROID_CONTROL_AE_TARGET_FPS_RANGE, video ? i32({30, 30}) : i32({15, 30})},
        {ANDROID_CONTROL_AE_ANTIBANDING_MODE, u8({ANDROID_CONTROL_AE_ANTIBANDING_MODE_AUTO})},
        {ANDROID_CONTROL_AE_EXPOSURE_COMPENSATION, i32({0})},
        {ANDROID_CONTROL_AE_LOCK, u8({ANDROID_CONTROL_AE_LOCK_OFF})},
        {ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER, u8({ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER_IDLE})},
        {ANDROID_CONTROL_AF_MODE, u8({afMode})},
        {ANDROID_CONTROL_AF_TRIGGER, u8({ANDROID_CONTROL_AF_TRIGGER_IDLE})},
        {ANDROID_CONTROL_AWB_MODE, u8({ANDROID_CONTROL_AWB_MODE_AUTO})},
        {ANDROID_CONTROL_AWB_LOCK, u8({ANDROID_CONTROL_AWB_LOCK_OFF})},
        {ANDROID_CONTROL_EFFECT_MODE, u8({ANDROID_CONTROL_EFFECT_MODE_OFF})},
        {ANDROID_CONTROL_SCENE_MODE, u8({ANDROID_CONTROL_SCENE_MODE_DISABLED})},
        {ANDROID_CONTROL_VIDEO_STABILIZATION_MODE, u8({ANDROID_CONTROL_VIDEO_STABILIZATION_MODE_OFF})},
        {ANDROID_CONTROL_ZOOM_RATIO, f32({1.0f})},
        {ANDROID_SCALER_CROP_REGION, i32({0, 0, 1280, 720})},
        {ANDROID_JPEG_QUALITY, u8({95})},
        {ANDROID_JPEG_THUMBNAIL_QUALITY, u8({85})},
        {ANDROID_JPEG_THUMBNAIL_SIZE, i32({256, 144})},
        {ANDROID_JPEG_ORIENTATION, i32({0})},
        {ANDROID_NOISE_REDUCTION_MODE, u8({ANDROID_NOISE_REDUCTION_MODE_FAST})},
        {ANDROID_EDGE_MODE, u8({ANDROID_EDGE_MODE_FAST})},
        {ANDROID_COLOR_CORRECTION_ABERRATION_MODE, u8({ANDROID_COLOR_CORRECTION_ABERRATION_MODE_FAST})},
        {ANDROID_HOT_PIXEL_MODE, u8({ANDROID_HOT_PIXEL_MODE_FAST})},
        {ANDROID_SHADING_MODE, u8({ANDROID_SHADING_MODE_FAST})},
        {ANDROID_STATISTICS_FACE_DETECT_MODE, u8({ANDROID_STATISTICS_FACE_DETECT_MODE_OFF})},
        {ANDROID_STATISTICS_LENS_SHADING_MAP_MODE, u8({ANDROID_STATISTICS_LENS_SHADING_MAP_MODE_OFF})},
        {ANDROID_FLASH_MODE, u8({ANDROID_FLASH_MODE_OFF})},
        {ANDROID_LENS_FOCAL_LENGTH, f32({back ? 4.0f : 2.8f})},
        {ANDROID_LENS_APERTURE, f32({2.0f})},
        {ANDROID_LENS_OPTICAL_STABILIZATION_MODE, u8({ANDROID_LENS_OPTICAL_STABILIZATION_MODE_OFF})},
        {ANDROID_SENSOR_TEST_PATTERN_MODE, i32({ANDROID_SENSOR_TEST_PATTERN_MODE_OFF})},
    };
}

}

TEST(everyTemplateHoldsItsControls) {
    for (Facing facing : kFacings)
        for (RequestTemplate type : kTemplates) {
            const Metadata m = buildTemplate(type, facing);
            const std::vector<Expected> want = expected(type, facing);
            for (const Expected& e : want) {
                const std::string error = mismatch(m, e);
                EXPECT(error.empty(), name(type, facing) + ": " + error);
            }
            EXPECT(tagsOf(m).size() == want.size(), name(type, facing) + ": " + std::to_string(tagsOf(m).size()) + " tags");
            const size_t size = get_camera_metadata_size(m.get());
            EXPECT(validate_camera_metadata_structure(m.get(), &size) == 0, name(type, facing));
        }
}

TEST(zslAndManualTemplatesAreEmpty) {
    for (Facing facing : kFacings)
        for (RequestTemplate type : {RequestTemplate::ZERO_SHUTTER_LAG, RequestTemplate::MANUAL})
            EXPECT(buildTemplate(type, facing).empty(), name(type, facing));
}

TEST(everyTemplateKeyIsARequestKey) {
    for (Facing facing : kFacings) {
        const std::vector<int32_t> keys = int32s(buildStaticInfo(facing), ANDROID_REQUEST_AVAILABLE_REQUEST_KEYS);
        for (RequestTemplate type : kTemplates)
            for (uint32_t tag : tagsOf(buildTemplate(type, facing)))
                EXPECT(std::find(keys.begin(), keys.end(), static_cast<int32_t>(tag)) != keys.end(),
                       name(type, facing) + ": " + tagName(tag));
    }
}
