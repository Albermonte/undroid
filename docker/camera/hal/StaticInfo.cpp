// SPDX-License-Identifier: MIT
#include "StaticInfo.h"

#include <system/graphics.h>

#include <array>
#include <initializer_list>
#include <vector>

namespace {

struct Size {
    int32_t width, height;
};

constexpr Size kActiveArray = {1280, 720};
constexpr std::array<Size, 5> kStreamSizes = {{{1280, 720}, {960, 720}, {640, 480}, {640, 360}, {320, 240}}};
constexpr std::array<Size, 4> kJpegSizes = {{{1280, 720}, {960, 720}, {640, 480}, {320, 240}}};
constexpr int64_t kMinFrameDurationNs = 33333333;
constexpr int64_t kJpegStallNs = 200000000;
constexpr int32_t kJpegMaxSize = kActiveArray.width * kActiveArray.height * 3 / 2 + 65536;

struct StreamConfig {
    int32_t format;
    Size size;
};

std::vector<StreamConfig> streamConfigs() {
    std::vector<StreamConfig> configs;
    for (int32_t format : {HAL_PIXEL_FORMAT_IMPLEMENTATION_DEFINED, HAL_PIXEL_FORMAT_YCBCR_420_888})
        for (Size size : kStreamSizes) configs.push_back({format, size});
    for (Size size : kJpegSizes) configs.push_back({HAL_PIXEL_FORMAT_BLOB, size});
    return configs;
}

template <class T>
void put(Metadata& m, uint32_t tag, std::initializer_list<T> values) {
    m.set(tag, std::span<const T>(values.begin(), values.size()));
}

template <class T>
void put(Metadata& m, uint32_t tag, const std::vector<T>& values) {
    m.set(tag, std::span<const T>(values));
}

void putStreams(Metadata& m) {
    std::vector<int32_t> configurations;
    std::vector<int64_t> minFrameDurations;
    std::vector<int64_t> stallDurations;
    for (const auto& [format, size] : streamConfigs()) {
        configurations.insert(configurations.end(),
                              {format, size.width, size.height, ANDROID_SCALER_AVAILABLE_STREAM_CONFIGURATIONS_OUTPUT});
        minFrameDurations.insert(minFrameDurations.end(), {format, size.width, size.height, kMinFrameDurationNs});
        const int64_t stall = format == HAL_PIXEL_FORMAT_BLOB ? kJpegStallNs : 0;
        stallDurations.insert(stallDurations.end(), {format, size.width, size.height, stall});
    }
    put(m, ANDROID_SCALER_AVAILABLE_STREAM_CONFIGURATIONS, configurations);
    put(m, ANDROID_SCALER_AVAILABLE_MIN_FRAME_DURATIONS, minFrameDurations);
    put(m, ANDROID_SCALER_AVAILABLE_STALL_DURATIONS, stallDurations);
}

const std::vector<int32_t> kRequestKeys = {
    ANDROID_COLOR_CORRECTION_ABERRATION_MODE,
    ANDROID_CONTROL_AE_ANTIBANDING_MODE,
    ANDROID_CONTROL_AE_EXPOSURE_COMPENSATION,
    ANDROID_CONTROL_AE_LOCK,
    ANDROID_CONTROL_AE_MODE,
    ANDROID_CONTROL_AE_PRECAPTURE_TRIGGER,
    ANDROID_CONTROL_AE_TARGET_FPS_RANGE,
    ANDROID_CONTROL_AF_MODE,
    ANDROID_CONTROL_AF_TRIGGER,
    ANDROID_CONTROL_AWB_LOCK,
    ANDROID_CONTROL_AWB_MODE,
    ANDROID_CONTROL_CAPTURE_INTENT,
    ANDROID_CONTROL_EFFECT_MODE,
    ANDROID_CONTROL_MODE,
    ANDROID_CONTROL_SCENE_MODE,
    ANDROID_CONTROL_VIDEO_STABILIZATION_MODE,
    ANDROID_CONTROL_ZOOM_RATIO,
    ANDROID_EDGE_MODE,
    ANDROID_FLASH_MODE,
    ANDROID_HOT_PIXEL_MODE,
    ANDROID_JPEG_GPS_COORDINATES,
    ANDROID_JPEG_GPS_PROCESSING_METHOD,
    ANDROID_JPEG_GPS_TIMESTAMP,
    ANDROID_JPEG_ORIENTATION,
    ANDROID_JPEG_QUALITY,
    ANDROID_JPEG_THUMBNAIL_QUALITY,
    ANDROID_JPEG_THUMBNAIL_SIZE,
    ANDROID_LENS_APERTURE,
    ANDROID_LENS_FILTER_DENSITY,
    ANDROID_LENS_FOCAL_LENGTH,
    ANDROID_LENS_OPTICAL_STABILIZATION_MODE,
    ANDROID_NOISE_REDUCTION_MODE,
    ANDROID_SCALER_CROP_REGION,
    ANDROID_SENSOR_TEST_PATTERN_MODE,
    ANDROID_SHADING_MODE,
    ANDROID_STATISTICS_FACE_DETECT_MODE,
    ANDROID_STATISTICS_HOT_PIXEL_MAP_MODE,
    ANDROID_STATISTICS_LENS_SHADING_MAP_MODE,
};

const std::vector<int32_t> kResultOnlyKeys = {
    ANDROID_CONTROL_AE_PRECAPTURE_ID,
    ANDROID_CONTROL_AE_STATE,
    ANDROID_CONTROL_AF_STATE,
    ANDROID_CONTROL_AF_TRIGGER_ID,
    ANDROID_CONTROL_AWB_STATE,
    ANDROID_FLASH_STATE,
    ANDROID_LENS_FOCUS_DISTANCE,
    ANDROID_LENS_STATE,
    ANDROID_REQUEST_PIPELINE_DEPTH,
    ANDROID_SENSOR_EXPOSURE_TIME,
    ANDROID_SENSOR_FRAME_DURATION,
    ANDROID_SENSOR_ROLLING_SHUTTER_SKEW,
    ANDROID_SENSOR_SENSITIVITY,
    ANDROID_SENSOR_TIMESTAMP,
    ANDROID_STATISTICS_SCENE_FLICKER,
};

void putKeys(Metadata& m) {
    put(m, ANDROID_REQUEST_AVAILABLE_REQUEST_KEYS, kRequestKeys);
    std::vector<int32_t> resultKeys = kRequestKeys;
    resultKeys.insert(resultKeys.end(), kResultOnlyKeys.begin(), kResultOnlyKeys.end());
    put(m, ANDROID_REQUEST_AVAILABLE_RESULT_KEYS, resultKeys);

    std::vector<int32_t> characteristicsKeys = {ANDROID_REQUEST_AVAILABLE_CHARACTERISTICS_KEYS};
    for (size_t i = 0; i < get_camera_metadata_entry_count(m.get()); i++) {
        camera_metadata_ro_entry_t entry;
        get_camera_metadata_ro_entry(m.get(), i, &entry);
        characteristicsKeys.push_back(static_cast<int32_t>(entry.tag));
    }
    put(m, ANDROID_REQUEST_AVAILABLE_CHARACTERISTICS_KEYS, characteristicsKeys);
}

}

Metadata buildStaticInfo(Facing facing) {
    const bool back = facing == Facing::Back;
    Metadata m;

    put<uint8_t>(m, ANDROID_CONTROL_AE_AVAILABLE_MODES, {ANDROID_CONTROL_AE_MODE_ON});
    put<uint8_t>(m, ANDROID_CONTROL_AE_AVAILABLE_ANTIBANDING_MODES,
                 {ANDROID_CONTROL_AE_ANTIBANDING_MODE_OFF, ANDROID_CONTROL_AE_ANTIBANDING_MODE_AUTO});
    put<int32_t>(m, ANDROID_CONTROL_AE_COMPENSATION_RANGE, {0, 0});
    put<camera_metadata_rational_t>(m, ANDROID_CONTROL_AE_COMPENSATION_STEP, {{1, 3}});
    put<uint8_t>(m, ANDROID_CONTROL_AE_LOCK_AVAILABLE, {ANDROID_CONTROL_AE_LOCK_AVAILABLE_TRUE});
    put<int32_t>(m, ANDROID_CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES, {15, 30, 30, 30});
    put<uint8_t>(m, ANDROID_CONTROL_AWB_AVAILABLE_MODES, {ANDROID_CONTROL_AWB_MODE_AUTO});
    put<uint8_t>(m, ANDROID_CONTROL_AWB_LOCK_AVAILABLE, {ANDROID_CONTROL_AWB_LOCK_AVAILABLE_TRUE});
    if (back)
        put<uint8_t>(m, ANDROID_CONTROL_AF_AVAILABLE_MODES,
                     {ANDROID_CONTROL_AF_MODE_OFF, ANDROID_CONTROL_AF_MODE_AUTO, ANDROID_CONTROL_AF_MODE_CONTINUOUS_VIDEO,
                      ANDROID_CONTROL_AF_MODE_CONTINUOUS_PICTURE});
    else
        put<uint8_t>(m, ANDROID_CONTROL_AF_AVAILABLE_MODES, {ANDROID_CONTROL_AF_MODE_OFF});
    put<uint8_t>(m, ANDROID_CONTROL_AVAILABLE_MODES, {ANDROID_CONTROL_MODE_OFF, ANDROID_CONTROL_MODE_AUTO});
    put<uint8_t>(m, ANDROID_CONTROL_AVAILABLE_SCENE_MODES, {ANDROID_CONTROL_SCENE_MODE_DISABLED});
    put<uint8_t>(m, ANDROID_CONTROL_AVAILABLE_EFFECTS, {ANDROID_CONTROL_EFFECT_MODE_OFF});
    put<uint8_t>(m, ANDROID_CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES, {ANDROID_CONTROL_VIDEO_STABILIZATION_MODE_OFF});
    put<int32_t>(m, ANDROID_CONTROL_MAX_REGIONS, {0, 0, 0});
    put<float>(m, ANDROID_CONTROL_ZOOM_RATIO_RANGE, {1.0f, 4.0f});

    put<float>(m, ANDROID_SCALER_AVAILABLE_MAX_DIGITAL_ZOOM, {4.0f});
    put<uint8_t>(m, ANDROID_SCALER_CROPPING_TYPE, {ANDROID_SCALER_CROPPING_TYPE_CENTER_ONLY});
    putStreams(m);

    put<int32_t>(m, ANDROID_SENSOR_INFO_ACTIVE_ARRAY_SIZE, {0, 0, kActiveArray.width, kActiveArray.height});
    put<int32_t>(m, ANDROID_SENSOR_INFO_PIXEL_ARRAY_SIZE, {kActiveArray.width, kActiveArray.height});
    put<float>(m, ANDROID_SENSOR_INFO_PHYSICAL_SIZE, {4.8f, 2.7f});
    put<uint8_t>(m, ANDROID_SENSOR_INFO_COLOR_FILTER_ARRANGEMENT, {ANDROID_SENSOR_INFO_COLOR_FILTER_ARRANGEMENT_RGGB});
    put<int64_t>(m, ANDROID_SENSOR_INFO_EXPOSURE_TIME_RANGE, {100000, 100000000});
    put<int32_t>(m, ANDROID_SENSOR_INFO_SENSITIVITY_RANGE, {100, 1600});
    put<int64_t>(m, ANDROID_SENSOR_INFO_MAX_FRAME_DURATION, {66666666});
    put<uint8_t>(m, ANDROID_SENSOR_INFO_TIMESTAMP_SOURCE, {ANDROID_SENSOR_INFO_TIMESTAMP_SOURCE_UNKNOWN});
    put<int32_t>(m, ANDROID_SENSOR_ORIENTATION, {back ? 90 : 270});
    put<int32_t>(m, ANDROID_SENSOR_AVAILABLE_TEST_PATTERN_MODES, {ANDROID_SENSOR_TEST_PATTERN_MODE_OFF});

    put<uint8_t>(m, ANDROID_LENS_FACING, {static_cast<uint8_t>(back ? ANDROID_LENS_FACING_BACK : ANDROID_LENS_FACING_FRONT)});
    put<float>(m, ANDROID_LENS_INFO_AVAILABLE_FOCAL_LENGTHS, {back ? 4.0f : 2.8f});
    put<float>(m, ANDROID_LENS_INFO_AVAILABLE_APERTURES, {2.0f});
    put<float>(m, ANDROID_LENS_INFO_AVAILABLE_FILTER_DENSITIES, {0.0f});
    put<uint8_t>(m, ANDROID_LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION, {ANDROID_LENS_OPTICAL_STABILIZATION_MODE_OFF});
    put<float>(m, ANDROID_LENS_INFO_MINIMUM_FOCUS_DISTANCE, {back ? 10.0f : 0.0f});
    put<float>(m, ANDROID_LENS_INFO_HYPERFOCAL_DISTANCE, {back ? 0.2f : 0.0f});
    put<uint8_t>(m, ANDROID_LENS_INFO_FOCUS_DISTANCE_CALIBRATION,
                 {ANDROID_LENS_INFO_FOCUS_DISTANCE_CALIBRATION_UNCALIBRATED});

    put<uint8_t>(m, ANDROID_NOISE_REDUCTION_AVAILABLE_NOISE_REDUCTION_MODES,
                 {ANDROID_NOISE_REDUCTION_MODE_OFF, ANDROID_NOISE_REDUCTION_MODE_FAST});
    put<uint8_t>(m, ANDROID_EDGE_AVAILABLE_EDGE_MODES, {ANDROID_EDGE_MODE_OFF, ANDROID_EDGE_MODE_FAST});
    put<uint8_t>(m, ANDROID_SHADING_AVAILABLE_MODES, {ANDROID_SHADING_MODE_OFF, ANDROID_SHADING_MODE_FAST});
    put<uint8_t>(m, ANDROID_COLOR_CORRECTION_AVAILABLE_ABERRATION_MODES,
                 {ANDROID_COLOR_CORRECTION_ABERRATION_MODE_OFF, ANDROID_COLOR_CORRECTION_ABERRATION_MODE_FAST});
    put<uint8_t>(m, ANDROID_HOT_PIXEL_AVAILABLE_HOT_PIXEL_MODES, {ANDROID_HOT_PIXEL_MODE_OFF, ANDROID_HOT_PIXEL_MODE_FAST});

    put<uint8_t>(m, ANDROID_STATISTICS_INFO_AVAILABLE_FACE_DETECT_MODES, {ANDROID_STATISTICS_FACE_DETECT_MODE_OFF});
    put<int32_t>(m, ANDROID_STATISTICS_INFO_MAX_FACE_COUNT, {0});
    put<uint8_t>(m, ANDROID_STATISTICS_INFO_AVAILABLE_HOT_PIXEL_MAP_MODES, {ANDROID_STATISTICS_HOT_PIXEL_MAP_MODE_OFF});
    put<uint8_t>(m, ANDROID_STATISTICS_INFO_AVAILABLE_LENS_SHADING_MAP_MODES,
                 {ANDROID_STATISTICS_LENS_SHADING_MAP_MODE_OFF});

    put<uint8_t>(m, ANDROID_FLASH_INFO_AVAILABLE, {ANDROID_FLASH_INFO_AVAILABLE_FALSE});
    put<int32_t>(m, ANDROID_SYNC_MAX_LATENCY, {ANDROID_SYNC_MAX_LATENCY_PER_FRAME_CONTROL});

    put<int32_t>(m, ANDROID_REQUEST_MAX_NUM_OUTPUT_STREAMS, {0, 3, 1});
    put<int32_t>(m, ANDROID_REQUEST_MAX_NUM_INPUT_STREAMS, {0});
    put<uint8_t>(m, ANDROID_REQUEST_PIPELINE_MAX_DEPTH, {4});
    put<int32_t>(m, ANDROID_REQUEST_PARTIAL_RESULT_COUNT, {1});
    put<uint8_t>(m, ANDROID_REQUEST_AVAILABLE_CAPABILITIES, {ANDROID_REQUEST_AVAILABLE_CAPABILITIES_BACKWARD_COMPATIBLE});
    put<uint8_t>(m, ANDROID_INFO_SUPPORTED_HARDWARE_LEVEL, {ANDROID_INFO_SUPPORTED_HARDWARE_LEVEL_LIMITED});

    put<int32_t>(m, ANDROID_JPEG_MAX_SIZE, {kJpegMaxSize});
    put<int32_t>(m, ANDROID_JPEG_AVAILABLE_THUMBNAIL_SIZES, {0, 0, 160, 120, 256, 144});

    putKeys(m);
    return m;
}
