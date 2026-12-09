// SPDX-License-Identifier: MIT
#include "../StaticInfo.h"
#include "MetadataMatch.h"
#include "Test.h"

#include <system/camera_metadata.h>
#include <system/graphics.h>

#include <algorithm>
#include <array>
#include <compare>
#include <cstdio>
#include <string>
#include <vector>

namespace {

struct Config {
    int32_t format, width, height;
    auto operator<=>(const Config&) const = default;
};

constexpr std::array kFacings = {Facing::Back, Facing::Front};

std::string facingName(Facing facing) { return facing == Facing::Back ? "back" : "front"; }

std::vector<Expected> required(Facing facing) {
    const bool back = facing == Facing::Back;
    return {
        {ANDROID_CONTROL_AE_AVAILABLE_MODES, u8({ANDROID_CONTROL_AE_MODE_ON})},
        {ANDROID_CONTROL_AE_AVAILABLE_ANTIBANDING_MODES,
         u8({ANDROID_CONTROL_AE_ANTIBANDING_MODE_OFF, ANDROID_CONTROL_AE_ANTIBANDING_MODE_AUTO})},
        {ANDROID_CONTROL_AE_COMPENSATION_RANGE, i32({0, 0})},
        {ANDROID_CONTROL_AE_COMPENSATION_STEP, rational(1, 3)},
        {ANDROID_CONTROL_AE_LOCK_AVAILABLE, u8({ANDROID_CONTROL_AE_LOCK_AVAILABLE_TRUE})},
        {ANDROID_CONTROL_AWB_AVAILABLE_MODES, u8({ANDROID_CONTROL_AWB_MODE_AUTO})},
        {ANDROID_CONTROL_AWB_LOCK_AVAILABLE, u8({ANDROID_CONTROL_AWB_LOCK_AVAILABLE_TRUE})},
        {ANDROID_CONTROL_AF_AVAILABLE_MODES,
         back ? u8({ANDROID_CONTROL_AF_MODE_OFF, ANDROID_CONTROL_AF_MODE_AUTO, ANDROID_CONTROL_AF_MODE_CONTINUOUS_VIDEO,
                    ANDROID_CONTROL_AF_MODE_CONTINUOUS_PICTURE})
              : u8({ANDROID_CONTROL_AF_MODE_OFF})},
        {ANDROID_CONTROL_AVAILABLE_MODES, u8({ANDROID_CONTROL_MODE_OFF, ANDROID_CONTROL_MODE_AUTO})},
        {ANDROID_CONTROL_AVAILABLE_SCENE_MODES, u8({ANDROID_CONTROL_SCENE_MODE_DISABLED})},
        {ANDROID_CONTROL_AVAILABLE_EFFECTS, u8({ANDROID_CONTROL_EFFECT_MODE_OFF})},
        {ANDROID_CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES, u8({ANDROID_CONTROL_VIDEO_STABILIZATION_MODE_OFF})},
        {ANDROID_CONTROL_MAX_REGIONS, i32({0, 0, 0})},
        {ANDROID_CONTROL_ZOOM_RATIO_RANGE, f32({1.0f, 4.0f})},
        {ANDROID_CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES, i32({15, 30, 30, 30})},
        {ANDROID_SCALER_AVAILABLE_MAX_DIGITAL_ZOOM, f32({4.0f})},
        {ANDROID_SCALER_CROPPING_TYPE, u8({ANDROID_SCALER_CROPPING_TYPE_CENTER_ONLY})},
        {ANDROID_SENSOR_INFO_ACTIVE_ARRAY_SIZE, i32({0, 0, 1280, 720})},
        {ANDROID_SENSOR_INFO_PIXEL_ARRAY_SIZE, i32({1280, 720})},
        {ANDROID_SENSOR_INFO_PHYSICAL_SIZE, f32({4.8f, 2.7f})},
        {ANDROID_SENSOR_INFO_COLOR_FILTER_ARRANGEMENT, u8({ANDROID_SENSOR_INFO_COLOR_FILTER_ARRANGEMENT_RGGB})},
        {ANDROID_SENSOR_INFO_EXPOSURE_TIME_RANGE, i64({100000, 100000000})},
        {ANDROID_SENSOR_INFO_SENSITIVITY_RANGE, i32({100, 1600})},
        {ANDROID_SENSOR_INFO_MAX_FRAME_DURATION, i64({66666666})},
        {ANDROID_SENSOR_ORIENTATION, i32({back ? 90 : 270})},
        {ANDROID_SENSOR_INFO_TIMESTAMP_SOURCE, u8({ANDROID_SENSOR_INFO_TIMESTAMP_SOURCE_UNKNOWN})},
        {ANDROID_SENSOR_AVAILABLE_TEST_PATTERN_MODES, i32({ANDROID_SENSOR_TEST_PATTERN_MODE_OFF})},
        {ANDROID_LENS_FACING, back ? u8({ANDROID_LENS_FACING_BACK}) : u8({ANDROID_LENS_FACING_FRONT})},
        {ANDROID_LENS_INFO_AVAILABLE_FOCAL_LENGTHS, f32({back ? 4.0f : 2.8f})},
        {ANDROID_LENS_INFO_AVAILABLE_APERTURES, f32({2.0f})},
        {ANDROID_LENS_INFO_AVAILABLE_FILTER_DENSITIES, f32({0.0f})},
        {ANDROID_LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION, u8({ANDROID_LENS_OPTICAL_STABILIZATION_MODE_OFF})},
        {ANDROID_LENS_INFO_MINIMUM_FOCUS_DISTANCE, f32({back ? 10.0f : 0.0f})},
        {ANDROID_LENS_INFO_HYPERFOCAL_DISTANCE, f32({back ? 0.2f : 0.0f})},
        {ANDROID_LENS_INFO_FOCUS_DISTANCE_CALIBRATION, u8({ANDROID_LENS_INFO_FOCUS_DISTANCE_CALIBRATION_UNCALIBRATED})},
        {ANDROID_NOISE_REDUCTION_AVAILABLE_NOISE_REDUCTION_MODES,
         u8({ANDROID_NOISE_REDUCTION_MODE_OFF, ANDROID_NOISE_REDUCTION_MODE_FAST})},
        {ANDROID_EDGE_AVAILABLE_EDGE_MODES, u8({ANDROID_EDGE_MODE_OFF, ANDROID_EDGE_MODE_FAST})},
        {ANDROID_SHADING_AVAILABLE_MODES, u8({ANDROID_SHADING_MODE_OFF, ANDROID_SHADING_MODE_FAST})},
        {ANDROID_COLOR_CORRECTION_AVAILABLE_ABERRATION_MODES,
         u8({ANDROID_COLOR_CORRECTION_ABERRATION_MODE_OFF, ANDROID_COLOR_CORRECTION_ABERRATION_MODE_FAST})},
        {ANDROID_HOT_PIXEL_AVAILABLE_HOT_PIXEL_MODES, u8({ANDROID_HOT_PIXEL_MODE_OFF, ANDROID_HOT_PIXEL_MODE_FAST})},
        {ANDROID_STATISTICS_INFO_AVAILABLE_FACE_DETECT_MODES, u8({ANDROID_STATISTICS_FACE_DETECT_MODE_OFF})},
        {ANDROID_STATISTICS_INFO_MAX_FACE_COUNT, i32({0})},
        {ANDROID_STATISTICS_INFO_AVAILABLE_HOT_PIXEL_MAP_MODES, u8({ANDROID_STATISTICS_HOT_PIXEL_MAP_MODE_OFF})},
        {ANDROID_STATISTICS_INFO_AVAILABLE_LENS_SHADING_MAP_MODES, u8({ANDROID_STATISTICS_LENS_SHADING_MAP_MODE_OFF})},
        {ANDROID_FLASH_INFO_AVAILABLE, u8({ANDROID_FLASH_INFO_AVAILABLE_FALSE})},
        {ANDROID_SYNC_MAX_LATENCY, i32({ANDROID_SYNC_MAX_LATENCY_PER_FRAME_CONTROL})},
        {ANDROID_REQUEST_MAX_NUM_OUTPUT_STREAMS, i32({0, 3, 1})},
        {ANDROID_REQUEST_MAX_NUM_INPUT_STREAMS, i32({0})},
        {ANDROID_REQUEST_PIPELINE_MAX_DEPTH, u8({4})},
        {ANDROID_REQUEST_PARTIAL_RESULT_COUNT, i32({1})},
        {ANDROID_REQUEST_AVAILABLE_CAPABILITIES, u8({ANDROID_REQUEST_AVAILABLE_CAPABILITIES_BACKWARD_COMPATIBLE})},
        {ANDROID_INFO_SUPPORTED_HARDWARE_LEVEL, u8({ANDROID_INFO_SUPPORTED_HARDWARE_LEVEL_LIMITED})},
        {ANDROID_JPEG_MAX_SIZE, i32({1280 * 720 * 3 / 2 + 65536})},
        {ANDROID_JPEG_AVAILABLE_THUMBNAIL_SIZES, i32({0, 0, 160, 120, 256, 144})},
    };
}

std::vector<Config> specTable() {
    constexpr std::array<std::array<int32_t, 2>, 5> streamSizes = {{{1280, 720}, {960, 720}, {640, 480}, {640, 360}, {320, 240}}};
    constexpr std::array<std::array<int32_t, 2>, 4> jpegSizes = {{{1280, 720}, {960, 720}, {640, 480}, {320, 240}}};
    std::vector<Config> table;
    for (const auto& [w, h] : streamSizes) {
        table.push_back({HAL_PIXEL_FORMAT_IMPLEMENTATION_DEFINED, w, h});
        table.push_back({HAL_PIXEL_FORMAT_YCBCR_420_888, w, h});
    }
    for (const auto& [w, h] : jpegSizes) table.push_back({HAL_PIXEL_FORMAT_BLOB, w, h});
    std::sort(table.begin(), table.end());
    return table;
}

std::string describeConfigs(const std::vector<Config>& configs) {
    std::string s;
    for (const Config& c : configs) {
        char text[48];
        std::snprintf(text, sizeof text, " 0x%x:%dx%d", c.format, c.width, c.height);
        s += text;
    }
    return s;
}

}

TEST(metadataStructureIsValid) {
    for (Facing facing : kFacings) {
        const Metadata info = buildStaticInfo(facing);
        EXPECT(!info.empty(), facingName(facing));
        const size_t size = get_camera_metadata_size(info.get());
        EXPECT(validate_camera_metadata_structure(info.get(), &size) == 0, facingName(facing));
    }
}

TEST(everyRequiredTagHasItsValue) {
    for (Facing facing : kFacings) {
        const Metadata info = buildStaticInfo(facing);
        for (const Expected& want : required(facing)) {
            const std::string error = mismatch(info, want);
            EXPECT(error.empty(), facingName(facing) + ": " + error);
        }
        for (uint32_t keys : {ANDROID_REQUEST_AVAILABLE_REQUEST_KEYS, ANDROID_REQUEST_AVAILABLE_RESULT_KEYS,
                              ANDROID_REQUEST_AVAILABLE_CHARACTERISTICS_KEYS}) {
            const camera_metadata_ro_entry_t entry = info.find(keys);
            EXPECT(entry.count > 0 && entry.type == TYPE_INT32, facingName(facing) + ": " + tagName(keys));
        }
    }
}

TEST(everyPresentTagIsACharacteristicsKey) {
    for (Facing facing : kFacings) {
        const Metadata info = buildStaticInfo(facing);
        const camera_metadata_ro_entry_t keys = info.find(ANDROID_REQUEST_AVAILABLE_CHARACTERISTICS_KEYS);
        const std::vector<int32_t> listed(keys.data.i32, keys.data.i32 + keys.count);
        for (size_t i = 0; i < get_camera_metadata_entry_count(info.get()); i++) {
            camera_metadata_ro_entry_t entry;
            get_camera_metadata_ro_entry(info.get(), i, &entry);
            const bool found = std::find(listed.begin(), listed.end(), static_cast<int32_t>(entry.tag)) != listed.end();
            EXPECT(found, facingName(facing) + ": " + tagName(entry.tag));
        }
    }
}

TEST(streamConfigurationsMatchTheSpecTable) {
    for (Facing facing : kFacings) {
        const Metadata info = buildStaticInfo(facing);
        const camera_metadata_ro_entry_t e = info.find(ANDROID_SCALER_AVAILABLE_STREAM_CONFIGURATIONS);
        EXPECT(e.count % 4 == 0, facingName(facing));
        std::vector<Config> configs;
        for (size_t i = 0; i + 3 < e.count; i += 4) {
            EXPECT(e.data.i32[i + 3] == ANDROID_SCALER_AVAILABLE_STREAM_CONFIGURATIONS_OUTPUT, facingName(facing));
            configs.push_back({e.data.i32[i], e.data.i32[i + 1], e.data.i32[i + 2]});
        }
        std::sort(configs.begin(), configs.end());
        EXPECT(configs == specTable(), facingName(facing) + ":" + describeConfigs(configs));
    }
}

TEST(frameAndStallDurationsCoverEveryConfiguration) {
    for (Facing facing : kFacings) {
        const Metadata info = buildStaticInfo(facing);
        for (uint32_t tag : {ANDROID_SCALER_AVAILABLE_MIN_FRAME_DURATIONS, ANDROID_SCALER_AVAILABLE_STALL_DURATIONS}) {
            const camera_metadata_ro_entry_t e = info.find(tag);
            EXPECT(e.count % 4 == 0, facingName(facing) + ": " + tagName(tag));
            std::vector<Config> configs;
            for (size_t i = 0; i + 3 < e.count; i += 4) {
                const Config c{static_cast<int32_t>(e.data.i64[i]), static_cast<int32_t>(e.data.i64[i + 1]),
                               static_cast<int32_t>(e.data.i64[i + 2])};
                const int64_t want = tag == ANDROID_SCALER_AVAILABLE_MIN_FRAME_DURATIONS ? 33333333
                                     : c.format == HAL_PIXEL_FORMAT_BLOB                 ? 200000000
                                                                                         : 0;
                EXPECT(e.data.i64[i + 3] == want, facingName(facing) + ": " + tagName(tag) + describeConfigs({c}) + " is " +
                                                      std::to_string(e.data.i64[i + 3]));
                configs.push_back(c);
            }
            std::sort(configs.begin(), configs.end());
            EXPECT(configs == specTable(), facingName(facing) + ": " + tagName(tag) + describeConfigs(configs));
        }
    }
}

TEST(facingAndOrientation) {
    const Metadata back = buildStaticInfo(Facing::Back);
    const Metadata front = buildStaticInfo(Facing::Front);
    EXPECT(back.find(ANDROID_LENS_FACING).count == 1 && back.find(ANDROID_LENS_FACING).data.u8[0] == ANDROID_LENS_FACING_BACK, "");
    EXPECT(back.find(ANDROID_SENSOR_ORIENTATION).count == 1 && back.find(ANDROID_SENSOR_ORIENTATION).data.i32[0] == 90, "");
    EXPECT(front.find(ANDROID_LENS_FACING).count == 1 && front.find(ANDROID_LENS_FACING).data.u8[0] == ANDROID_LENS_FACING_FRONT, "");
    EXPECT(front.find(ANDROID_SENSOR_ORIENTATION).count == 1 && front.find(ANDROID_SENSOR_ORIENTATION).data.i32[0] == 270, "");
}
