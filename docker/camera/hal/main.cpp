// SPDX-License-Identifier: MIT
#define LOG_TAG "undroid-camera"

#include "Provider.h"

#include <android/binder_manager.h>
#include <android/binder_process.h>
#include <log/log.h>

#include <string>

namespace {

constexpr uint32_t kBinderThreads = 6;

}

int main() {
    ABinderProcess_setThreadPoolMaxThreadCount(kBinderThreads);
    const auto provider = ndk::SharedRefBase::make<Provider>();
    const std::string instance = std::string(Provider::descriptor) + "/internal/0";
    const binder_exception_t result = AServiceManager_addService(provider->asBinder().get(), instance.c_str());
    if (result != EX_NONE) {
        ALOGE("AServiceManager_addService %s: %d", instance.c_str(), result);
        return 1;
    }
    ABinderProcess_startThreadPool();
    ABinderProcess_joinThreadPool();
    return 1;
}
