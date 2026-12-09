// SPDX-License-Identifier: MIT
#include "Metadata.h"

#include <aidl/android/hardware/camera/device/CameraMetadata.h>

using aidl::android::hardware::camera::device::CameraMetadata;

CameraMetadata Metadata::toAidl() const {
    CameraMetadata out;
    if (buffer_) {
        const auto* bytes = reinterpret_cast<const uint8_t*>(buffer_);
        out.metadata.assign(bytes, bytes + get_camera_metadata_size(buffer_));
    }
    return out;
}

std::optional<Metadata> Metadata::fromAidl(const CameraMetadata& in) {
    if (in.metadata.empty()) return Metadata();
    const auto* src = reinterpret_cast<const camera_metadata_t*>(in.metadata.data());
    camera_metadata_t* copy = allocate_copy_camera_metadata_checked(src, in.metadata.size());
    if (!copy) return std::nullopt;
    return Metadata(copy);
}
