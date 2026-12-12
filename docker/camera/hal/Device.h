// SPDX-License-Identifier: MIT
#pragma once

#include "StaticInfo.h"

#include <aidl/android/hardware/camera/common/Status.h>
#include <aidl/android/hardware/camera/device/BnCameraDevice.h>

#include <string>

std::string deviceName(Facing facing);

inline ndk::ScopedAStatus statusOf(aidl::android::hardware::camera::common::Status status) {
    return ndk::ScopedAStatus::fromServiceSpecificError(static_cast<int32_t>(status));
}

class Device : public aidl::android::hardware::camera::device::BnCameraDevice {
  public:
    using CameraMetadata = aidl::android::hardware::camera::device::CameraMetadata;
    using CameraResourceCost = aidl::android::hardware::camera::common::CameraResourceCost;
    using ICameraDeviceCallback = aidl::android::hardware::camera::device::ICameraDeviceCallback;
    using ICameraDeviceSession = aidl::android::hardware::camera::device::ICameraDeviceSession;
    using ICameraInjectionSession = aidl::android::hardware::camera::device::ICameraInjectionSession;
    using StreamConfiguration = aidl::android::hardware::camera::device::StreamConfiguration;

    explicit Device(Facing facing);

    std::string name() const { return deviceName(facing_); }

    ndk::ScopedAStatus getCameraCharacteristics(CameraMetadata* out) override;
    ndk::ScopedAStatus getPhysicalCameraCharacteristics(const std::string& physicalCameraId, CameraMetadata* out) override;
    ndk::ScopedAStatus getResourceCost(CameraResourceCost* out) override;
    ndk::ScopedAStatus isStreamCombinationSupported(const StreamConfiguration& streams, bool* out) override;
    ndk::ScopedAStatus open(const std::shared_ptr<ICameraDeviceCallback>& callback,
                            std::shared_ptr<ICameraDeviceSession>* out) override;
    ndk::ScopedAStatus openInjectionSession(const std::shared_ptr<ICameraDeviceCallback>& callback,
                                            std::shared_ptr<ICameraInjectionSession>* out) override;
    ndk::ScopedAStatus setTorchMode(bool on) override;
    ndk::ScopedAStatus turnOnTorchWithStrengthLevel(int32_t torchStrength) override;
    ndk::ScopedAStatus getTorchStrengthLevel(int32_t* out) override;

  private:
    const Facing facing_;
    const Metadata staticInfo_;
};
