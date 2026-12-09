// SPDX-License-Identifier: MIT
#pragma once

#include <system/camera_metadata.h>

#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>

namespace aidl::android::hardware::camera::device {
class CameraMetadata;
}

template <class T>
inline constexpr int kMetadataType = -1;
template <>
inline constexpr int kMetadataType<uint8_t> = TYPE_BYTE;
template <>
inline constexpr int kMetadataType<int32_t> = TYPE_INT32;
template <>
inline constexpr int kMetadataType<int64_t> = TYPE_INT64;
template <>
inline constexpr int kMetadataType<float> = TYPE_FLOAT;
template <>
inline constexpr int kMetadataType<double> = TYPE_DOUBLE;
template <>
inline constexpr int kMetadataType<camera_metadata_rational_t> = TYPE_RATIONAL;

template <class T>
concept MetadataValue = kMetadataType<T> >= 0;

class Metadata {
  public:
    Metadata() = default;
    Metadata(const Metadata& other);
    Metadata(Metadata&& other) noexcept;
    Metadata& operator=(Metadata other) noexcept;
    ~Metadata();

    template <MetadataValue T>
    void set(uint32_t tag, std::span<const T> values) {
        setRaw(tag, kMetadataType<T>, values.data(), values.size());
    }

    camera_metadata_ro_entry_t find(uint32_t tag) const;
    bool empty() const;
    void merge(const Metadata& newer);
    const camera_metadata_t* get() const { return buffer_; }

    aidl::android::hardware::camera::device::CameraMetadata toAidl() const;
    static std::optional<Metadata> fromAidl(const aidl::android::hardware::camera::device::CameraMetadata& in);

  private:
    explicit Metadata(camera_metadata_t* adopted) : buffer_(adopted) {}
    void setRaw(uint32_t tag, int type, const void* data, size_t count);
    void reserve(size_t entries, size_t dataBytes);

    camera_metadata_t* buffer_ = nullptr;
};
