// SPDX-License-Identifier: MIT
#pragma once

#include "Metadata.h"
#include "Modes.h"

#include <array>
#include <cstdint>
#include <optional>
#include <string>

class RequestSettings {
  public:
    bool apply(const Metadata& incoming);
    Metadata snapshot() const;

  private:
    Metadata last_;
    bool known_ = false;
};

struct JpegSettings {
    int quality = 95;
    int thumbnailQuality = 85;
    uint32_t thumbnailWidth = 0, thumbnailHeight = 0;
    int32_t orientation = 0;
    std::optional<std::array<double, 3>> gpsCoordinates;
    std::optional<int64_t> gpsTimestamp;
    std::optional<std::string> gpsProcessingMethod;
};

std::optional<Rect> cropRegionOf(const Metadata& settings);
float zoomRatioOf(const Metadata& settings);
JpegSettings jpegSettingsOf(const Metadata& settings);
