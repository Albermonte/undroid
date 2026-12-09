// SPDX-License-Identifier: MIT
#pragma once

#include <array>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <vector>

struct ExifInput {
    uint32_t width = 0, height = 0;
    int32_t orientation = 0;
    std::string dateTime;
    std::string make = "Undroid";
    std::string model = "Undroid camera";
    std::optional<std::array<double, 3>> gpsCoordinates;
    std::optional<int64_t> gpsTimestamp;
    std::optional<std::string> gpsProcessingMethod;
    std::span<const uint8_t> thumbnail;
};

uint16_t exifOrientation(int32_t degrees);
std::vector<uint8_t> buildExif(const ExifInput& in);
