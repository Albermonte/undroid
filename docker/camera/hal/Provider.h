// SPDX-License-Identifier: MIT
#pragma once

#include "Device.h"

#include <aidl/android/hardware/camera/provider/BnCameraProvider.h>

#include <array>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

class Provider : public aidl::android::hardware::camera::provider::BnCameraProvider {
  public:
    using CameraIdAndStreamCombination = aidl::android::hardware::camera::provider::CameraIdAndStreamCombination;
    using ConcurrentCameraIdCombination = aidl::android::hardware::camera::provider::ConcurrentCameraIdCombination;
    using ICameraDevice = aidl::android::hardware::camera::device::ICameraDevice;
    using ICameraProviderCallback = aidl::android::hardware::camera::provider::ICameraProviderCallback;
    using VendorTagSection = aidl::android::hardware::camera::common::VendorTagSection;

    Provider();

    ndk::ScopedAStatus setCallback(const std::shared_ptr<ICameraProviderCallback>& callback) override;
    ndk::ScopedAStatus getVendorTags(std::vector<VendorTagSection>* out) override;
    ndk::ScopedAStatus getCameraIdList(std::vector<std::string>* out) override;
    ndk::ScopedAStatus getCameraDeviceInterface(const std::string& name, std::shared_ptr<ICameraDevice>* out) override;
    ndk::ScopedAStatus notifyDeviceStateChange(int64_t deviceState) override;
    ndk::ScopedAStatus getConcurrentCameraIds(std::vector<ConcurrentCameraIdCombination>* out) override;
    ndk::ScopedAStatus isConcurrentStreamCombinationSupported(const std::vector<CameraIdAndStreamCombination>& configs,
                                                              bool* out) override;

  private:
    std::mutex lock_;
    std::shared_ptr<ICameraProviderCallback> callback_;
    const std::array<std::shared_ptr<Device>, 2> devices_;
};
