// SPDX-License-Identifier: MIT
#include "../Exif.h"
#include "ExifRead.h"
#include "Test.h"

#include <cmath>
#include <limits>
#include <string>
#include <vector>

namespace {

constexpr uint16_t kOrientation = 0x0112;
constexpr uint16_t kExifIfd = 0x8769;
constexpr uint16_t kGpsIfd = 0x8825;
constexpr uint16_t kThumbnailOffset = 0x0201;
constexpr uint16_t kThumbnailLength = 0x0202;
constexpr uint16_t kGpsVersionId = 0x0000;
constexpr uint16_t kGpsTimeStamp = 0x0007;
constexpr uint16_t kGpsDateStamp = 0x001d;

ExifInput input(int32_t orientation) {
    ExifInput in;
    in.width = 1280;
    in.height = 720;
    in.orientation = orientation;
    in.dateTime = "2026:12:09 14:30:05";
    return in;
}

std::string text(const std::vector<double>& values) {
    std::string s;
    for (double v : values) s += std::to_string(v) + " ";
    return s;
}

}

TEST(exifOrientationMapsDegrees) {
    const struct {
        int32_t degrees;
        uint16_t exif;
    } cases[] = {{0, 1}, {90, 6}, {180, 3}, {270, 8}, {360, 1}, {-90, 8}, {450, 6}, {45, 1}};
    for (const auto& c : cases)
        EXPECT(exifOrientation(c.degrees) == c.exif,
               std::to_string(c.degrees) + " gives " + std::to_string(exifOrientation(c.degrees)));
}

TEST(buildExifPutsTheOrientationInIfd0) {
    const std::vector<uint8_t> app1 = buildExif(input(90));
    const ExifReader exif(app1);
    EXPECT(exif.valid(), "no Exif header");
    const auto ifd0 = exif.entries(exif.ifd0());
    EXPECT(exif.number(ifd0, kOrientation) == 6u, std::to_string(exif.number(ifd0, kOrientation).value_or(0)));
    EXPECT(ifd0.at(kOrientation).type == 3, std::to_string(ifd0.at(kOrientation).type));
    EXPECT(exif.number(ifd0, 0x0100) == 1280u, "ImageWidth");
    EXPECT(exif.number(ifd0, 0x0101) == 720u, "ImageLength");
    EXPECT(exif.text(ifd0, 0x010f) == std::string("Undroid", 8), exif.text(ifd0, 0x010f));
    EXPECT(exif.text(ifd0, 0x0110) == std::string("Undroid camera", 15), exif.text(ifd0, 0x0110));
    EXPECT(exif.text(ifd0, 0x0132) == std::string("2026:12:09 14:30:05", 20), exif.text(ifd0, 0x0132));
    const auto sub = exif.entries(exif.number(ifd0, kExifIfd).value_or(0));
    EXPECT(exif.number(sub, 0xa002) == 1280u, "PixelXDimension");
    EXPECT(exif.number(sub, 0xa003) == 720u, "PixelYDimension");
    EXPECT(exif.text(sub, 0x9003) == std::string("2026:12:09 14:30:05", 20), exif.text(sub, 0x9003));
    EXPECT(!ifd0.contains(kGpsIfd), "GPS IFD without GPS input");
    EXPECT(exif.nextIfd(exif.ifd0()) == 0, "IFD1 without a thumbnail");
}

TEST(buildExifLinksTheThumbnail) {
    const std::vector<uint8_t> thumbnail = {0xff, 0xd8, 1, 2, 3, 4, 5, 0xff, 0xd9};
    ExifInput in = input(0);
    in.thumbnail = thumbnail;
    const std::vector<uint8_t> app1 = buildExif(in);
    const ExifReader exif(app1);
    const uint32_t ifd1 = exif.nextIfd(exif.ifd0());
    EXPECT(ifd1 != 0, "no IFD1");
    const auto entries = exif.entries(ifd1);
    EXPECT(exif.number(entries, 0x0103) == 6u, "Compression");
    const std::optional<uint32_t> offset = exif.number(entries, kThumbnailOffset);
    EXPECT(exif.number(entries, kThumbnailLength) == thumbnail.size(), "JPEGInterchangeFormatLength");
    const std::span<const uint8_t> stored = exif.bytes(offset.value_or(0), thumbnail.size());
    EXPECT(std::vector<uint8_t>(stored.begin(), stored.end()) == thumbnail, "thumbnail bytes");
}

TEST(buildExifWritesGps) {
    ExifInput in = input(0);
    in.gpsCoordinates = std::array<double, 3>{37.422, -122.084, -12.5};
    in.gpsTimestamp = 1765290605;
    in.gpsProcessingMethod = "GPS";
    const std::vector<uint8_t> app1 = buildExif(in);
    const ExifReader exif(app1);
    const auto gps = exif.entries(exif.number(exif.entries(exif.ifd0()), kGpsIfd).value_or(0));
    EXPECT(exif.text(gps, 0x0001) == std::string("N", 2), exif.text(gps, 0x0001));
    EXPECT(exif.text(gps, 0x0003) == std::string("W", 2), exif.text(gps, 0x0003));
    const std::vector<double> lat = exif.rationals(gps, 0x0002);
    const std::vector<double> lon = exif.rationals(gps, 0x0004);
    EXPECT(lat.size() == 3 && std::abs(lat[0] + lat[1] / 60 + lat[2] / 3600 - 37.422) < 1e-6, text(lat));
    EXPECT(lon.size() == 3 && std::abs(lon[0] + lon[1] / 60 + lon[2] / 3600 - 122.084) < 1e-6, text(lon));
    const std::vector<double> altitude = exif.rationals(gps, 0x0006);
    EXPECT(exif.bytes(gps.at(0x0005).valueAt, 1)[0] == 1, "AltitudeRef below sea level");
    EXPECT(altitude.size() == 1 && std::abs(altitude[0] - 12.5) < 1e-3, text(altitude));
    EXPECT(text(exif.rationals(gps, 0x0007)) == text({14, 30, 5}), text(exif.rationals(gps, 0x0007)));
    EXPECT(exif.text(gps, 0x001d) == std::string("2025:12:09", 11), exif.text(gps, 0x001d));
    const std::span<const uint8_t> method = exif.bytes(gps.at(0x001b).valueAt, gps.at(0x001b).count);
    EXPECT(std::string(method.begin(), method.end()) == std::string("ASCII\0\0\0GPS", 11), "GPSProcessingMethod");
}

TEST(buildExifWritesGpsDateAndTimeOnlyForYears0To9999) {
    const struct {
        int64_t seconds;
        const char* date;
    } cases[] = {
        {-62167219200, "0000:01:01"},
        {253402300799, "9999:12:31"},
        {-62167219201, nullptr},
        {253402300800, nullptr},
        {-9223372036854775, nullptr},
        {32000000000000000, nullptr},
        {std::numeric_limits<int64_t>::min(), nullptr},
        {std::numeric_limits<int64_t>::max(), nullptr},
    };
    for (const auto& c : cases) {
        ExifInput in = input(0);
        in.gpsTimestamp = c.seconds;
        const std::vector<uint8_t> app1 = buildExif(in);
        const ExifReader exif(app1);
        const auto gps = exif.entries(exif.number(exif.entries(exif.ifd0()), kGpsIfd).value_or(0));
        const std::string label = std::to_string(c.seconds) + ": ";
        const std::string date = exif.text(gps, kGpsDateStamp);
        EXPECT(gps.contains(kGpsVersionId), label + "no GPS IFD");
        if (c.date) {
            EXPECT(date == std::string(c.date, 11), label + date);
            EXPECT(exif.rationals(gps, kGpsTimeStamp).size() == 3, label + "no GPSTimeStamp");
        } else {
            EXPECT(!gps.contains(kGpsDateStamp), label + "GPSDateStamp of " + std::to_string(date.size()) + " bytes");
            EXPECT(!gps.contains(kGpsTimeStamp), label + "GPSTimeStamp without a GPSDateStamp");
        }
    }
}
