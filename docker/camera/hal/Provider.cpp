// SPDX-License-Identifier: MIT
#include "Provider.h"

#include <unistd.h>

using aidl::android::hardware::camera::common::Status;

namespace {

constexpr char kVideoDevice[] = "/dev/video0";

}

Provider::Provider()
    : devices_{ndk::SharedRefBase::make<Device>(Facing::Back), ndk::SharedRefBase::make<Device>(Facing::Front)} {}

ndk::ScopedAStatus Provider::setCallback(const std::shared_ptr<ICameraProviderCallback>& callback) {
    std::lock_guard guard(lock_);
    callback_ = callback;
    return ndk::ScopedAStatus::ok();
}

ndk::ScopedAStatus Provider::getVendorTags(std::vector<VendorTagSection>* out) {
    out->clear();
    return ndk::ScopedAStatus::ok();
}

ndk::ScopedAStatus Provider::getCameraIdList(std::vector<std::string>* out) {
    out->clear();
    if (access(kVideoDevice, F_OK) == 0)
        for (const auto& device : devices_) out->push_back(device->name());
    return ndk::ScopedAStatus::ok();
}

ndk::ScopedAStatus Provider::getCameraDeviceInterface(const std::string& name, std::shared_ptr<ICameraDevice>* out) {
    for (const auto& device : devices_)
        if (device->name() == name) {
            *out = device;
            return ndk::ScopedAStatus::ok();
        }
    return statusOf(Status::ILLEGAL_ARGUMENT);
}

ndk::ScopedAStatus Provider::notifyDeviceStateChange(int64_t) {
    return ndk::ScopedAStatus::ok();
}

ndk::ScopedAStatus Provider::getConcurrentCameraIds(std::vector<ConcurrentCameraIdCombination>* out) {
    out->clear();
    return ndk::ScopedAStatus::ok();
}

ndk::ScopedAStatus Provider::isConcurrentStreamCombinationSupported(const std::vector<CameraIdAndStreamCombination>&,
                                                                    bool* out) {
    *out = false;
    return ndk::ScopedAStatus::ok();
}
