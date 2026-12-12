// SPDX-License-Identifier: MIT
#define LOG_TAG "undroid-camera"

#include "Buffers.h"

#include <aidl/android/hardware/graphics/common/PixelFormat.h>
#include <android/gralloc_handle.h>
#include <log/log.h>
#include <vndk/hardware_buffer.h>

#include <algorithm>
#include <cstddef>
#include <cstring>
#include <optional>
#include <vector>

using aidl::android::hardware::graphics::common::PixelFormat;

namespace {

constexpr uint32_t kRgbaBytes = 4;

std::vector<int> nativeHandleOf(const aidl::android::hardware::common::NativeHandle& handle) {
    std::vector<int> words(sizeof(native_handle_t) / sizeof(int) + handle.fds.size() + handle.ints.size());
    auto* nh = reinterpret_cast<native_handle_t*>(words.data());
    nh->version = sizeof(native_handle_t);
    nh->numFds = static_cast<int>(handle.fds.size());
    nh->numInts = static_cast<int>(handle.ints.size());
    for (size_t i = 0; i < handle.fds.size(); i++) nh->data[i] = handle.fds[i].get();
    std::copy(handle.ints.begin(), handle.ints.end(), nh->data + handle.fds.size());
    return words;
}

std::optional<uint32_t> grallocPitchBytes(const std::vector<int>& words) {
    const auto* nh = reinterpret_cast<const native_handle_t*>(words.data());
    const size_t bytes = words.size() * sizeof(int);
    if (nh->numFds != GRALLOC_HANDLE_NUM_FDS || bytes < offsetof(gralloc_handle_t, stride) + sizeof(uint32_t)) return std::nullopt;
    gralloc_handle_t handle = {};
    std::memcpy(&handle, words.data(), std::min(bytes, sizeof handle));
    if (handle.magic != GRALLOC_HANDLE_MAGIC || handle.version != GRALLOC_HANDLE_VERSION) {
        ALOGE("buffer handle magic 0x%x version %u, want 0x%x version %u", handle.magic, handle.version, GRALLOC_HANDLE_MAGIC,
              GRALLOC_HANDLE_VERSION);
        return std::nullopt;
    }
    return handle.stride;
}

AHardwareBuffer* import(const aidl::android::hardware::common::NativeHandle& handle,
                        const aidl::android::hardware::camera::device::Stream& stream,
                        const aidl::android::hardware::camera::device::HalStream& hal) {
    const std::vector<int> words = nativeHandleOf(handle);
    AHardwareBuffer_Desc desc = {};
    desc.layers = 1;
    desc.usage = static_cast<uint64_t>(hal.producerUsage) | static_cast<uint64_t>(stream.usage);
    if (stream.format == PixelFormat::BLOB) {
        desc.width = static_cast<uint32_t>(stream.bufferSize);
        desc.height = 1;
        desc.format = AHARDWAREBUFFER_FORMAT_BLOB;
        desc.stride = desc.width;
    } else {
        desc.width = static_cast<uint32_t>(stream.width);
        desc.height = static_cast<uint32_t>(stream.height);
        desc.format = static_cast<uint32_t>(hal.overrideFormat);
        desc.stride = desc.width;
        if (hal.overrideFormat == PixelFormat::RGBA_8888) {
            const std::optional<uint32_t> pitch = grallocPitchBytes(words);
            if (!pitch || *pitch < desc.width * kRgbaBytes || *pitch % kRgbaBytes) {
                ALOGE("stream %d: RGBA row pitch %d bytes for width %u", stream.id, pitch ? static_cast<int>(*pitch) : -1,
                      desc.width);
                return nullptr;
            }
            desc.stride = *pitch / kRgbaBytes;
        }
    }
    AHardwareBuffer* buffer = nullptr;
    const int r = AHardwareBuffer_createFromHandle(&desc, reinterpret_cast<const native_handle_t*>(words.data()),
                                                   AHARDWAREBUFFER_CREATE_FROM_HANDLE_METHOD_CLONE, &buffer);
    if (r != 0) {
        ALOGE("stream %d: AHardwareBuffer_createFromHandle: %d", stream.id, r);
        return nullptr;
    }
    return buffer;
}

}

BufferCache::~BufferCache() {
    clear();
}

AHardwareBuffer* BufferCache::get(int64_t streamId, int64_t bufferId, const NativeHandle& handle, const Stream& stream,
                                  const HalStream& hal) {
    const auto key = std::make_pair(streamId, bufferId);
    if (handle.fds.empty() && handle.ints.empty()) {
        const auto it = buffers_.find(key);
        if (it == buffers_.end()) {
            ALOGE("stream %lld buffer %lld: no handle and not cached", static_cast<long long>(streamId),
                  static_cast<long long>(bufferId));
            return nullptr;
        }
        AHardwareBuffer_acquire(it->second);
        return it->second;
    }
    AHardwareBuffer* buffer = import(handle, stream, hal);
    if (!buffer) return nullptr;
    remove(streamId, bufferId);
    buffers_[key] = buffer;
    AHardwareBuffer_acquire(buffer);
    return buffer;
}

void BufferCache::remove(int64_t streamId, int64_t bufferId) {
    const auto it = buffers_.find(std::make_pair(streamId, bufferId));
    if (it == buffers_.end()) return;
    AHardwareBuffer_release(it->second);
    buffers_.erase(it);
}

void BufferCache::removeStream(int64_t streamId) {
    for (auto it = buffers_.begin(); it != buffers_.end();) {
        if (it->first.first == streamId) {
            AHardwareBuffer_release(it->second);
            it = buffers_.erase(it);
        } else {
            ++it;
        }
    }
}

void BufferCache::clear() {
    for (const auto& [key, buffer] : buffers_) AHardwareBuffer_release(buffer);
    buffers_.clear();
}
