// SPDX-License-Identifier: MIT
#include "../Settings.h"
#include "Test.h"

#include <string>

namespace {

Metadata quality(uint8_t value) {
    Metadata m;
    m.set(ANDROID_JPEG_QUALITY, std::span<const uint8_t>(&value, 1));
    return m;
}

int qualityOf(const Metadata& m) {
    const camera_metadata_ro_entry_t e = m.find(ANDROID_JPEG_QUALITY);
    return e.count == 1 ? e.data.u8[0] : -1;
}

}

TEST(emptyFirstRequestFails) {
    RequestSettings settings;
    EXPECT(!settings.apply(Metadata()), "");
}

TEST(emptyRequestsRepeatTheLastSettings) {
    RequestSettings settings;
    EXPECT(settings.apply(quality(90)), "");
    EXPECT(settings.apply(Metadata()), "");
    EXPECT(settings.apply(Metadata()), "");
    EXPECT(qualityOf(settings.snapshot()) == 90, std::to_string(qualityOf(settings.snapshot())));
}

TEST(newSettingsReplaceTheOld) {
    RequestSettings settings;
    settings.apply(quality(90));
    settings.apply(Metadata());
    EXPECT(settings.apply(quality(70)), "");
    EXPECT(qualityOf(settings.snapshot()) == 70, std::to_string(qualityOf(settings.snapshot())));
}

TEST(snapshotKeepsItsValues) {
    RequestSettings settings;
    settings.apply(quality(90));
    const Metadata before = settings.snapshot();
    settings.apply(quality(70));
    EXPECT(qualityOf(before) == 90, std::to_string(qualityOf(before)));
    EXPECT(qualityOf(settings.snapshot()) == 70, std::to_string(qualityOf(settings.snapshot())));
}

TEST(cropRegionAndZoomRatioAreRead) {
    Metadata m;
    EXPECT(!cropRegionOf(m).has_value(), "");
    EXPECT(zoomRatioOf(m) == 1.0f, std::to_string(zoomRatioOf(m)));
    const int32_t crop[] = {-10, 20, 640, 360};
    m.set(ANDROID_SCALER_CROP_REGION, std::span<const int32_t>(crop));
    const float zoom = 2.5f;
    m.set(ANDROID_CONTROL_ZOOM_RATIO, std::span<const float>(&zoom, 1));
    const std::optional<Rect> r = cropRegionOf(m);
    EXPECT((r == Rect{0, 20, 630, 360}), r ? std::to_string(r->x) + "," + std::to_string(r->w) : "none");
    EXPECT(zoomRatioOf(m) == 2.5f, std::to_string(zoomRatioOf(m)));
}

TEST(jpegSettingsAreRead) {
    const JpegSettings defaults = jpegSettingsOf(Metadata());
    EXPECT(defaults.quality == 95 && defaults.thumbnailWidth == 0 && defaults.thumbnailHeight == 0 && defaults.orientation == 0 &&
               !defaults.gpsCoordinates && !defaults.gpsTimestamp && !defaults.gpsProcessingMethod,
           "defaults");
    Metadata m = quality(80);
    const uint8_t thumbnailQuality = 70;
    m.set(ANDROID_JPEG_THUMBNAIL_QUALITY, std::span<const uint8_t>(&thumbnailQuality, 1));
    const int32_t thumbnail[] = {160, 120};
    m.set(ANDROID_JPEG_THUMBNAIL_SIZE, std::span<const int32_t>(thumbnail));
    const int32_t orientation = 270;
    m.set(ANDROID_JPEG_ORIENTATION, std::span<const int32_t>(&orientation, 1));
    const double coordinates[] = {37.5, -122.25, 8.0};
    m.set(ANDROID_JPEG_GPS_COORDINATES, std::span<const double>(coordinates));
    const int64_t timestamp = 1765290605;
    m.set(ANDROID_JPEG_GPS_TIMESTAMP, std::span<const int64_t>(&timestamp, 1));
    const uint8_t method[] = {'G', 'P', 'S', 0};
    m.set(ANDROID_JPEG_GPS_PROCESSING_METHOD, std::span<const uint8_t>(method));
    const JpegSettings j = jpegSettingsOf(m);
    EXPECT(j.quality == 80 && j.thumbnailQuality == 70, std::to_string(j.quality) + " " + std::to_string(j.thumbnailQuality));
    EXPECT(j.thumbnailWidth == 160 && j.thumbnailHeight == 120,
           std::to_string(j.thumbnailWidth) + "x" + std::to_string(j.thumbnailHeight));
    EXPECT(j.orientation == 270, std::to_string(j.orientation));
    EXPECT(j.gpsCoordinates && *j.gpsCoordinates == (std::array<double, 3>{37.5, -122.25, 8.0}), "coordinates");
    EXPECT(j.gpsTimestamp == 1765290605, "timestamp");
    EXPECT(j.gpsProcessingMethod == "GPS", j.gpsProcessingMethod.value_or("<none>"));
}
