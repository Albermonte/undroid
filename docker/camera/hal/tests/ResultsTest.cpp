// SPDX-License-Identifier: MIT
#include "../Results.h"
#include "../Templates.h"
#include "MetadataMatch.h"
#include "Test.h"

#include <algorithm>
#include <string>
#include <vector>

using aidl::android::hardware::camera::device::RequestTemplate;

namespace {

constexpr ThreeAState kState = {ANDROID_CONTROL_AE_STATE_CONVERGED, ANDROID_CONTROL_AF_STATE_PASSIVE_FOCUSED,
                                ANDROID_CONTROL_AWB_STATE_CONVERGED, 3, 4};

}

TEST(resultEchoesTheSettingsAndAddsTheDynamicTags) {
    const Metadata settings = buildTemplate(RequestTemplate::PREVIEW, Facing::Back);
    const Metadata result = buildResult(settings, kState, 123456789, {160, 0, 960, 720});
    for (uint32_t tag : tagsOf(settings)) {
        if (tag == ANDROID_SCALER_CROP_REGION) continue;
        const camera_metadata_ro_entry_t want = settings.find(tag);
        const camera_metadata_ro_entry_t got = result.find(tag);
        EXPECT(describe(got) == describe(want), tagName(tag) + " is " + describe(got) + ", want " + describe(want));
    }
    const std::vector<Expected> added = {
        {ANDROID_SENSOR_TIMESTAMP, i64({123456789})},
        {ANDROID_CONTROL_AE_STATE, u8({ANDROID_CONTROL_AE_STATE_CONVERGED})},
        {ANDROID_CONTROL_AF_STATE, u8({ANDROID_CONTROL_AF_STATE_PASSIVE_FOCUSED})},
        {ANDROID_CONTROL_AWB_STATE, u8({ANDROID_CONTROL_AWB_STATE_CONVERGED})},
        {ANDROID_CONTROL_AF_TRIGGER_ID, i32({3})},
        {ANDROID_CONTROL_AE_PRECAPTURE_ID, i32({4})},
        {ANDROID_SCALER_CROP_REGION, i32({160, 0, 960, 720})},
        {ANDROID_LENS_STATE, u8({ANDROID_LENS_STATE_STATIONARY})},
        {ANDROID_SENSOR_FRAME_DURATION, i64({33333333})},
        {ANDROID_SENSOR_EXPOSURE_TIME, i64({16666666})},
        {ANDROID_SENSOR_SENSITIVITY, i32({100})},
        {ANDROID_STATISTICS_FACE_DETECT_MODE, u8({ANDROID_STATISTICS_FACE_DETECT_MODE_OFF})},
        {ANDROID_REQUEST_PIPELINE_DEPTH, u8({4})},
    };
    for (const Expected& e : added) {
        const std::string error = mismatch(result, e);
        EXPECT(error.empty(), error);
    }
    const size_t size = get_camera_metadata_size(result.get());
    EXPECT(validate_camera_metadata_structure(result.get(), &size) == 0, "");
}

TEST(everyResultKeyIsAdvertised) {
    for (Facing facing : {Facing::Back, Facing::Front}) {
        const std::vector<int32_t> keys = int32s(buildStaticInfo(facing), ANDROID_REQUEST_AVAILABLE_RESULT_KEYS);
        for (RequestTemplate type : {RequestTemplate::PREVIEW, RequestTemplate::STILL_CAPTURE, RequestTemplate::VIDEO_RECORD,
                                     RequestTemplate::VIDEO_SNAPSHOT})
            for (uint32_t tag : tagsOf(buildResult(buildTemplate(type, facing), kState, 1, {0, 0, 1280, 720})))
                EXPECT(std::find(keys.begin(), keys.end(), static_cast<int32_t>(tag)) != keys.end(),
                       std::to_string(static_cast<int>(type)) + ": " + tagName(tag));
    }
}
