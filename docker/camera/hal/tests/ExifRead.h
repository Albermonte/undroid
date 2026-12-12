// SPDX-License-Identifier: MIT
#pragma once

#include <cstdint>
#include <cstring>
#include <map>
#include <optional>
#include <span>
#include <string>
#include <vector>

struct TiffEntry {
    uint16_t type;
    uint32_t count;
    size_t valueAt;
};

class ExifReader {
  public:
    explicit ExifReader(std::span<const uint8_t> app1) {
        static constexpr uint8_t kHeader[] = {'E', 'x', 'i', 'f', 0, 0, 'I', 'I', 0x2a, 0};
        if (app1.size() < sizeof kHeader + 4 || std::memcmp(app1.data(), kHeader, sizeof kHeader) != 0) return;
        tiff_ = app1.subspan(6);
    }

    bool valid() const { return !tiff_.empty(); }
    uint16_t u16(size_t at) const { return at + 2 <= tiff_.size() ? tiff_[at] | tiff_[at + 1] << 8 : 0; }
    uint32_t u32(size_t at) const { return at + 4 <= tiff_.size() ? u16(at) | static_cast<uint32_t>(u16(at + 2)) << 16 : 0; }
    std::span<const uint8_t> bytes(size_t at, size_t n) const {
        return at + n <= tiff_.size() ? tiff_.subspan(at, n) : std::span<const uint8_t>();
    }

    uint32_t ifd0() const { return u32(4); }
    uint32_t nextIfd(uint32_t ifd) const { return u32(ifd + 2 + 12 * u16(ifd)); }

    std::map<uint16_t, TiffEntry> entries(uint32_t ifd) const {
        std::map<uint16_t, TiffEntry> out;
        const uint16_t count = u16(ifd);
        for (uint16_t i = 0; i < count; i++) {
            const size_t at = ifd + 2 + 12 * i;
            const uint16_t type = u16(at + 2);
            const uint32_t n = u32(at + 4);
            const size_t size = n * unitSize(type);
            out[u16(at)] = {type, n, size <= 4 ? at + 8 : u32(at + 8)};
        }
        return out;
    }

    std::optional<uint32_t> number(const std::map<uint16_t, TiffEntry>& ifd, uint16_t tag) const {
        const auto it = ifd.find(tag);
        if (it == ifd.end() || it->second.count != 1) return std::nullopt;
        if (it->second.type == 3) return u16(it->second.valueAt);
        if (it->second.type == 4) return u32(it->second.valueAt);
        return std::nullopt;
    }

    std::string text(const std::map<uint16_t, TiffEntry>& ifd, uint16_t tag) const {
        const auto it = ifd.find(tag);
        if (it == ifd.end() || it->second.type != 2) return "<missing>";
        const std::span<const uint8_t> b = bytes(it->second.valueAt, it->second.count);
        return std::string(b.begin(), b.end());
    }

    std::vector<double> rationals(const std::map<uint16_t, TiffEntry>& ifd, uint16_t tag) const {
        std::vector<double> out;
        const auto it = ifd.find(tag);
        if (it == ifd.end() || it->second.type != 5) return out;
        for (uint32_t i = 0; i < it->second.count; i++)
            out.push_back(static_cast<double>(u32(it->second.valueAt + 8 * i)) / u32(it->second.valueAt + 8 * i + 4));
        return out;
    }

  private:
    static size_t unitSize(uint16_t type) {
        switch (type) {
        case 3: return 2;
        case 4: return 4;
        case 5: return 8;
        default: return 1;
        }
    }

    std::span<const uint8_t> tiff_;
};
