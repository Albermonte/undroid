// SPDX-License-Identifier: MIT
#include "Settings.h"

#include <algorithm>

bool RequestSettings::apply(const Metadata& incoming) {
    if (incoming.empty()) return known_;
    last_ = incoming;
    known_ = true;
    return true;
}

Metadata RequestSettings::snapshot() const {
    return last_;
}

std::optional<Rect> cropRegionOf(const Metadata& settings) {
    const camera_metadata_ro_entry_t e = settings.find(ANDROID_SCALER_CROP_REGION);
    if (e.count != 4 || e.type != TYPE_INT32) return std::nullopt;
    const int64_t x0 = std::max<int64_t>(e.data.i32[0], 0);
    const int64_t y0 = std::max<int64_t>(e.data.i32[1], 0);
    const int64_t x1 = static_cast<int64_t>(e.data.i32[0]) + e.data.i32[2];
    const int64_t y1 = static_cast<int64_t>(e.data.i32[1]) + e.data.i32[3];
    if (x1 <= x0 || y1 <= y0) return std::nullopt;
    return Rect{static_cast<uint32_t>(x0), static_cast<uint32_t>(y0), static_cast<uint32_t>(x1 - x0),
                static_cast<uint32_t>(y1 - y0)};
}

float zoomRatioOf(const Metadata& settings) {
    const camera_metadata_ro_entry_t e = settings.find(ANDROID_CONTROL_ZOOM_RATIO);
    return e.count == 1 && e.type == TYPE_FLOAT ? e.data.f[0] : 1.0f;
}

JpegSettings jpegSettingsOf(const Metadata& settings) {
    JpegSettings j;
    const auto quality = [](uint8_t q) { return std::clamp<int>(q, 1, 100); };
    if (const camera_metadata_ro_entry_t e = settings.find(ANDROID_JPEG_QUALITY); e.count == 1) j.quality = quality(e.data.u8[0]);
    if (const camera_metadata_ro_entry_t e = settings.find(ANDROID_JPEG_THUMBNAIL_QUALITY); e.count == 1)
        j.thumbnailQuality = quality(e.data.u8[0]);
    if (const camera_metadata_ro_entry_t e = settings.find(ANDROID_JPEG_THUMBNAIL_SIZE);
        e.count == 2 && e.data.i32[0] > 0 && e.data.i32[1] > 0) {
        j.thumbnailWidth = static_cast<uint32_t>(e.data.i32[0]);
        j.thumbnailHeight = static_cast<uint32_t>(e.data.i32[1]);
    }
    if (const camera_metadata_ro_entry_t e = settings.find(ANDROID_JPEG_ORIENTATION); e.count == 1) j.orientation = e.data.i32[0];
    if (const camera_metadata_ro_entry_t e = settings.find(ANDROID_JPEG_GPS_COORDINATES); e.count == 3)
        j.gpsCoordinates = std::array<double, 3>{e.data.d[0], e.data.d[1], e.data.d[2]};
    if (const camera_metadata_ro_entry_t e = settings.find(ANDROID_JPEG_GPS_TIMESTAMP); e.count == 1) j.gpsTimestamp = e.data.i64[0];
    if (const camera_metadata_ro_entry_t e = settings.find(ANDROID_JPEG_GPS_PROCESSING_METHOD); e.count > 0) {
        const char* text = reinterpret_cast<const char*>(e.data.u8);
        j.gpsProcessingMethod = std::string(text, std::find(text, text + e.count, '\0'));
    }
    return j;
}
