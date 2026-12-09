// SPDX-License-Identifier: MIT
#pragma once

#include "StaticInfo.h"

#include <aidl/android/hardware/camera/device/RequestTemplate.h>

Metadata buildTemplate(aidl::android::hardware::camera::device::RequestTemplate type, Facing facing);
