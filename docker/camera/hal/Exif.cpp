// SPDX-License-Identifier: MIT
#include "Exif.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <ctime>
#include <initializer_list>
#include <map>
#include <string_view>

namespace {

enum Type : uint16_t { kByte = 1, kAscii = 2, kShort = 3, kLong = 4, kRational = 5, kUndefined = 7 };

constexpr uint16_t kImageWidth = 0x0100;
constexpr uint16_t kImageLength = 0x0101;
constexpr uint16_t kCompression = 0x0103;
constexpr uint16_t kMake = 0x010f;
constexpr uint16_t kModel = 0x0110;
constexpr uint16_t kOrientation = 0x0112;
constexpr uint16_t kXResolution = 0x011a;
constexpr uint16_t kYResolution = 0x011b;
constexpr uint16_t kResolutionUnit = 0x0128;
constexpr uint16_t kDateTime = 0x0132;
constexpr uint16_t kJpegOffset = 0x0201;
constexpr uint16_t kJpegLength = 0x0202;
constexpr uint16_t kYCbCrPositioning = 0x0213;
constexpr uint16_t kExifPointer = 0x8769;
constexpr uint16_t kGpsPointer = 0x8825;
constexpr uint16_t kExifVersion = 0x9000;
constexpr uint16_t kDateTimeOriginal = 0x9003;
constexpr uint16_t kDateTimeDigitized = 0x9004;
constexpr uint16_t kComponentsConfiguration = 0x9101;
constexpr uint16_t kFlashpixVersion = 0xa000;
constexpr uint16_t kColorSpace = 0xa001;
constexpr uint16_t kPixelXDimension = 0xa002;
constexpr uint16_t kPixelYDimension = 0xa003;
constexpr uint16_t kGpsVersionId = 0x0000;
constexpr uint16_t kGpsLatitudeRef = 0x0001;
constexpr uint16_t kGpsLatitude = 0x0002;
constexpr uint16_t kGpsLongitudeRef = 0x0003;
constexpr uint16_t kGpsLongitude = 0x0004;
constexpr uint16_t kGpsAltitudeRef = 0x0005;
constexpr uint16_t kGpsAltitude = 0x0006;
constexpr uint16_t kGpsTimeStamp = 0x0007;
constexpr uint16_t kGpsProcessingMethod = 0x001b;
constexpr uint16_t kGpsDateStamp = 0x001d;

constexpr uint8_t kExifHeader[] = {'E', 'x', 'i', 'f', 0, 0};
constexpr uint8_t kTiffHeader[] = {'I', 'I', 0x2a, 0, 8, 0, 0, 0};
constexpr uint8_t kExifVersionValue[] = {'0', '2', '3', '2'};
constexpr uint8_t kFlashpixVersionValue[] = {'0', '1', '0', '0'};
constexpr uint8_t kYCbCrComponents[] = {1, 2, 3, 0};
constexpr uint8_t kGpsVersion[] = {2, 2, 0, 0};
constexpr uint8_t kAsciiCharacterCode[] = {'A', 'S', 'C', 'I', 'I', 0, 0, 0};
constexpr uint32_t kDotsPerInch = 72;
constexpr uint16_t kInches = 2;
constexpr uint16_t kCentred = 1;
constexpr uint16_t kSrgb = 1;
constexpr uint16_t kJpegCompression = 6;
constexpr int64_t kArcMillisecondsPerDegree = 3600 * 1000;
constexpr uint32_t kAltitudeScale = 100;
constexpr double kMaxRationalNumerator = 4294967295.0;
constexpr int kTmYearBase = 1900;
constexpr int kFirstExifYear = 0;
constexpr int kLastExifYear = 9999;

struct Rational {
    uint32_t numerator, denominator;
};

void put16(std::vector<uint8_t>& out, size_t at, uint16_t v) {
    out[at] = static_cast<uint8_t>(v);
    out[at + 1] = static_cast<uint8_t>(v >> 8);
}

void put32(std::vector<uint8_t>& out, size_t at, uint32_t v) {
    put16(out, at, static_cast<uint16_t>(v));
    put16(out, at + 2, static_cast<uint16_t>(v >> 16));
}

class Ifd {
  public:
    void shortValue(uint16_t tag, uint16_t v) { add(tag, kShort, 1, {static_cast<uint8_t>(v), static_cast<uint8_t>(v >> 8)}); }

    void longValue(uint16_t tag, uint32_t v) {
        std::vector<uint8_t> b(4);
        put32(b, 0, v);
        add(tag, kLong, 1, std::move(b));
    }

    void ascii(uint16_t tag, std::string_view text) {
        std::vector<uint8_t> b(text.begin(), text.end());
        b.push_back(0);
        const auto count = static_cast<uint32_t>(b.size());
        add(tag, kAscii, count, std::move(b));
    }

    void bytes(uint16_t tag, Type type, std::span<const uint8_t> b) {
        add(tag, type, static_cast<uint32_t>(b.size()), std::vector<uint8_t>(b.begin(), b.end()));
    }

    void rationals(uint16_t tag, std::initializer_list<Rational> values) {
        std::vector<uint8_t> b(values.size() * 8);
        size_t at = 0;
        for (const Rational& r : values) {
            put32(b, at, r.numerator);
            put32(b, at + 4, r.denominator);
            at += 8;
        }
        add(tag, kRational, static_cast<uint32_t>(values.size()), std::move(b));
    }

    uint32_t size() const {
        size_t n = 2 + 12 * entries_.size() + 4;
        for (const auto& [tag, e] : entries_)
            if (e.value.size() > 4) n += e.value.size() + e.value.size() % 2;
        return static_cast<uint32_t>(n);
    }

    void write(std::vector<uint8_t>& tiff, uint32_t at, uint32_t next) const {
        put16(tiff, at, static_cast<uint16_t>(entries_.size()));
        size_t entry = at + 2;
        size_t data = entry + 12 * entries_.size() + 4;
        for (const auto& [tag, e] : entries_) {
            put16(tiff, entry, tag);
            put16(tiff, entry + 2, e.type);
            put32(tiff, entry + 4, e.count);
            if (e.value.size() <= 4) {
                std::copy(e.value.begin(), e.value.end(), tiff.begin() + static_cast<ptrdiff_t>(entry + 8));
            } else {
                put32(tiff, entry + 8, static_cast<uint32_t>(data));
                std::copy(e.value.begin(), e.value.end(), tiff.begin() + static_cast<ptrdiff_t>(data));
                data += e.value.size() + e.value.size() % 2;
            }
            entry += 12;
        }
        put32(tiff, entry, next);
    }

  private:
    struct Entry {
        Type type;
        uint32_t count;
        std::vector<uint8_t> value;
    };

    void add(uint16_t tag, Type type, uint32_t count, std::vector<uint8_t> value) {
        entries_[tag] = {type, count, std::move(value)};
    }

    std::map<uint16_t, Entry> entries_;
};

void putResolution(Ifd& ifd) {
    ifd.rationals(kXResolution, {{kDotsPerInch, 1}});
    ifd.rationals(kYResolution, {{kDotsPerInch, 1}});
    ifd.shortValue(kResolutionUnit, kInches);
}

void putAngle(Ifd& gps, uint16_t refTag, uint16_t tag, double degrees, const char* positive, const char* negative) {
    gps.ascii(refTag, degrees < 0 ? negative : positive);
    const int64_t total = std::llround(std::abs(degrees) * kArcMillisecondsPerDegree);
    const auto whole = static_cast<uint32_t>(total / kArcMillisecondsPerDegree);
    const auto minutes = static_cast<uint32_t>(total / 60000 % 60);
    const auto milliseconds = static_cast<uint32_t>(total % 60000);
    gps.rationals(tag, {{whole, 1}, {minutes, 1}, {milliseconds, 1000}});
}

void putGpsTime(Ifd& gps, int64_t timestamp) {
    const auto seconds = static_cast<std::time_t>(timestamp);
    std::tm utc{};
    if (!gmtime_r(&seconds, &utc)) return;
    if (utc.tm_year < kFirstExifYear - kTmYearBase || utc.tm_year > kLastExifYear - kTmYearBase) return;
    gps.rationals(kGpsTimeStamp, {{static_cast<uint32_t>(utc.tm_hour), 1},
                                  {static_cast<uint32_t>(utc.tm_min), 1},
                                  {static_cast<uint32_t>(utc.tm_sec), 1}});
    char date[sizeof "YYYY:MM:DD"];
    std::snprintf(date, sizeof date, "%04d:%02d:%02d", utc.tm_year + kTmYearBase, utc.tm_mon + 1, utc.tm_mday);
    gps.ascii(kGpsDateStamp, date);
}

void putGps(Ifd& gps, const ExifInput& in) {
    gps.bytes(kGpsVersionId, kByte, kGpsVersion);
    if (in.gpsCoordinates) {
        const auto [latitude, longitude, altitude] = *in.gpsCoordinates;
        if (std::isfinite(latitude) && std::isfinite(longitude)) {
            putAngle(gps, kGpsLatitudeRef, kGpsLatitude, latitude, "N", "S");
            putAngle(gps, kGpsLongitudeRef, kGpsLongitude, longitude, "E", "W");
        }
        if (std::isfinite(altitude)) {
            const uint8_t belowSeaLevel = altitude < 0;
            gps.bytes(kGpsAltitudeRef, kByte, std::span<const uint8_t>(&belowSeaLevel, 1));
            const double scaled = std::min(std::abs(altitude) * kAltitudeScale, kMaxRationalNumerator);
            gps.rationals(kGpsAltitude, {{static_cast<uint32_t>(std::lround(scaled)), kAltitudeScale}});
        }
    }
    if (in.gpsTimestamp) putGpsTime(gps, *in.gpsTimestamp);
    if (in.gpsProcessingMethod) {
        std::vector<uint8_t> method(std::begin(kAsciiCharacterCode), std::end(kAsciiCharacterCode));
        method.insert(method.end(), in.gpsProcessingMethod->begin(), in.gpsProcessingMethod->end());
        gps.bytes(kGpsProcessingMethod, kUndefined, method);
    }
}

}

uint16_t exifOrientation(int32_t degrees) {
    switch ((degrees % 360 + 360) % 360) {
    case 90: return 6;
    case 180: return 3;
    case 270: return 8;
    default: return 1;
    }
}

std::vector<uint8_t> buildExif(const ExifInput& in) {
    Ifd ifd0, exif, gps, ifd1;
    ifd0.longValue(kImageWidth, in.width);
    ifd0.longValue(kImageLength, in.height);
    ifd0.ascii(kMake, in.make);
    ifd0.ascii(kModel, in.model);
    ifd0.shortValue(kOrientation, exifOrientation(in.orientation));
    putResolution(ifd0);
    ifd0.ascii(kDateTime, in.dateTime);
    ifd0.shortValue(kYCbCrPositioning, kCentred);
    ifd0.longValue(kExifPointer, 0);

    exif.bytes(kExifVersion, kUndefined, kExifVersionValue);
    exif.ascii(kDateTimeOriginal, in.dateTime);
    exif.ascii(kDateTimeDigitized, in.dateTime);
    exif.bytes(kComponentsConfiguration, kUndefined, kYCbCrComponents);
    exif.bytes(kFlashpixVersion, kUndefined, kFlashpixVersionValue);
    exif.shortValue(kColorSpace, kSrgb);
    exif.longValue(kPixelXDimension, in.width);
    exif.longValue(kPixelYDimension, in.height);

    const bool hasGps = in.gpsCoordinates || in.gpsTimestamp || in.gpsProcessingMethod;
    if (hasGps) {
        ifd0.longValue(kGpsPointer, 0);
        putGps(gps, in);
    }
    const bool hasThumbnail = !in.thumbnail.empty();
    if (hasThumbnail) {
        ifd1.shortValue(kCompression, kJpegCompression);
        putResolution(ifd1);
        ifd1.longValue(kJpegOffset, 0);
        ifd1.longValue(kJpegLength, static_cast<uint32_t>(in.thumbnail.size()));
    }

    const uint32_t ifd0At = sizeof kTiffHeader;
    const uint32_t exifAt = ifd0At + ifd0.size();
    const uint32_t gpsAt = exifAt + exif.size();
    const uint32_t ifd1At = gpsAt + (hasGps ? gps.size() : 0);
    const uint32_t thumbnailAt = ifd1At + (hasThumbnail ? ifd1.size() : 0);
    ifd0.longValue(kExifPointer, exifAt);
    if (hasGps) ifd0.longValue(kGpsPointer, gpsAt);
    if (hasThumbnail) ifd1.longValue(kJpegOffset, thumbnailAt);

    std::vector<uint8_t> tiff(thumbnailAt + in.thumbnail.size());
    std::copy(std::begin(kTiffHeader), std::end(kTiffHeader), tiff.begin());
    ifd0.write(tiff, ifd0At, hasThumbnail ? ifd1At : 0);
    exif.write(tiff, exifAt, 0);
    if (hasGps) gps.write(tiff, gpsAt, 0);
    if (hasThumbnail) {
        ifd1.write(tiff, ifd1At, 0);
        std::copy(in.thumbnail.begin(), in.thumbnail.end(), tiff.begin() + thumbnailAt);
    }

    std::vector<uint8_t> app1(std::begin(kExifHeader), std::end(kExifHeader));
    app1.insert(app1.end(), tiff.begin(), tiff.end());
    return app1;
}
