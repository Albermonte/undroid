// SPDX-License-Identifier: MIT
#include "Device.h"

#include "Session.h"
#include "Validate.h"

#include <aidl/android/hardware/camera/device/StreamConfigurationMode.h>

using aidl::android::hardware::camera::common::Status;
using aidl::android::hardware::camera::device::StreamConfigurationMode;

namespace {

constexpr char kVideoDevice[] = "/dev/video0";

}

std::string deviceName(Facing facing) {
    return facing == Facing::Back ? "device@1.1/internal/0" : "device@1.1/internal/1";
}

Device::Device(Facing facing) : facing_(facing), staticInfo_(buildStaticInfo(facing)) {}

ndk::ScopedAStatus Device::getCameraCharacteristics(CameraMetadata* out) {
    *out = staticInfo_.toAidl();
    return ndk::ScopedAStatus::ok();
}

ndk::ScopedAStatus Device::getPhysicalCameraCharacteristics(const std::string&, CameraMetadata*) {
    return statusOf(Status::ILLEGAL_ARGUMENT);
}

ndk::ScopedAStatus Device::getResourceCost(CameraResourceCost* out) {
    out->resourceCost = 100;
    out->conflictingDevices = {deviceName(facing_ == Facing::Back ? Facing::Front : Facing::Back)};
    return ndk::ScopedAStatus::ok();
}

ndk::ScopedAStatus Device::isStreamCombinationSupported(const StreamConfiguration& config, bool* out) {
    *out = config.operationMode == StreamConfigurationMode::NORMAL_MODE && !validateStreams(config.streams, facing_);
    return ndk::ScopedAStatus::ok();
}

ndk::ScopedAStatus Device::open(const std::shared_ptr<ICameraDeviceCallback>& callback,
                                std::shared_ptr<ICameraDeviceSession>* out) {
    if (!callback) return statusOf(Status::ILLEGAL_ARGUMENT);
    const auto session = ndk::SharedRefBase::make<Session>(facing_, callback);
    if (!session->start(kVideoDevice)) return statusOf(Status::INTERNAL_ERROR);
    *out = session;
    return ndk::ScopedAStatus::ok();
}

ndk::ScopedAStatus Device::openInjectionSession(const std::shared_ptr<ICameraDeviceCallback>&,
                                                std::shared_ptr<ICameraInjectionSession>*) {
    return statusOf(Status::OPERATION_NOT_SUPPORTED);
}

ndk::ScopedAStatus Device::setTorchMode(bool) {
    return statusOf(Status::OPERATION_NOT_SUPPORTED);
}

ndk::ScopedAStatus Device::turnOnTorchWithStrengthLevel(int32_t) {
    return statusOf(Status::OPERATION_NOT_SUPPORTED);
}

ndk::ScopedAStatus Device::getTorchStrengthLevel(int32_t*) {
    return statusOf(Status::OPERATION_NOT_SUPPORTED);
}
