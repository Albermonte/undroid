// SPDX-License-Identifier: MIT
#pragma once

#include <aidl/android/hardware/camera/device/HalStream.h>
#include <aidl/android/hardware/camera/device/Stream.h>
#include <aidl/android/hardware/common/NativeHandle.h>
#include <android/hardware_buffer.h>

#include <cstdint>
#include <map>
#include <utility>

class BufferCache {
  public:
    using HalStream = aidl::android::hardware::camera::device::HalStream;
    using NativeHandle = aidl::android::hardware::common::NativeHandle;
    using Stream = aidl::android::hardware::camera::device::Stream;

    BufferCache() = default;
    BufferCache(const BufferCache&) = delete;
    BufferCache& operator=(const BufferCache&) = delete;
    ~BufferCache();

    AHardwareBuffer* get(int64_t streamId, int64_t bufferId, const NativeHandle& handle, const Stream& stream,
                         const HalStream& hal);
    void remove(int64_t streamId, int64_t bufferId);
    void removeStream(int64_t streamId);
    void clear();

  private:
    std::map<std::pair<int64_t, int64_t>, AHardwareBuffer*> buffers_;
};
