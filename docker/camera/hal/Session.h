// SPDX-License-Identifier: MIT
#pragma once

#include "Buffers.h"
#include "Metadata.h"
#include "Modes.h"
#include "Settings.h"
#include "StaticInfo.h"
#include "ThreeA.h"
#include "V4l2.h"

#include <aidl/android/hardware/camera/device/BnCameraDeviceSession.h>
#include <aidl/android/hardware/camera/device/ICameraDeviceCallback.h>
#include <aidl/android/hardware/graphics/common/PixelFormat.h>
#include <android/binder_auto_utils.h>

#include <condition_variable>
#include <cstdint>
#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <thread>
#include <vector>

class Session : public aidl::android::hardware::camera::device::BnCameraDeviceSession {
  public:
    using CachedBuffer = aidl::android::hardware::camera::device::BufferCache;
    using CameraMetadata = aidl::android::hardware::camera::device::CameraMetadata;
    using CameraOfflineSessionInfo = aidl::android::hardware::camera::device::CameraOfflineSessionInfo;
    using CaptureRequest = aidl::android::hardware::camera::device::CaptureRequest;
    using HalStream = aidl::android::hardware::camera::device::HalStream;
    using ICameraDeviceCallback = aidl::android::hardware::camera::device::ICameraDeviceCallback;
    using ICameraOfflineSession = aidl::android::hardware::camera::device::ICameraOfflineSession;
    using MetadataQueue = aidl::android::hardware::common::fmq::MQDescriptor<
        int8_t, aidl::android::hardware::common::fmq::SynchronizedReadWrite>;
    using RequestTemplate = aidl::android::hardware::camera::device::RequestTemplate;
    using Stream = aidl::android::hardware::camera::device::Stream;
    using StreamBuffer = aidl::android::hardware::camera::device::StreamBuffer;
    using StreamConfiguration = aidl::android::hardware::camera::device::StreamConfiguration;

    Session(Facing facing, std::shared_ptr<ICameraDeviceCallback> callback);
    ~Session() override;

    bool start(const char* videoDevice);

    ndk::ScopedAStatus close() override;
    ndk::ScopedAStatus configureStreams(const StreamConfiguration& config, std::vector<HalStream>* out) override;
    ndk::ScopedAStatus constructDefaultRequestSettings(RequestTemplate type, CameraMetadata* out) override;
    ndk::ScopedAStatus flush() override;
    ndk::ScopedAStatus getCaptureRequestMetadataQueue(MetadataQueue* out) override;
    ndk::ScopedAStatus getCaptureResultMetadataQueue(MetadataQueue* out) override;
    ndk::ScopedAStatus isReconfigurationRequired(const CameraMetadata& oldParams, const CameraMetadata& newParams,
                                                 bool* out) override;
    ndk::ScopedAStatus processCaptureRequest(const std::vector<CaptureRequest>& requests,
                                             const std::vector<CachedBuffer>& cachesToRemove, int32_t* out) override;
    ndk::ScopedAStatus signalStreamFlush(const std::vector<int32_t>& streamIds, int32_t streamConfigCounter) override;
    ndk::ScopedAStatus switchToOffline(const std::vector<int32_t>& streamsToKeep, CameraOfflineSessionInfo* info,
                                       std::shared_ptr<ICameraOfflineSession>* out) override;
    ndk::ScopedAStatus repeatingRequestEnd(int32_t frameNumber, const std::vector<int32_t>& streamIds) override;

  private:
    using PixelFormat = aidl::android::hardware::graphics::common::PixelFormat;

    struct ReleaseBuffer {
        void operator()(AHardwareBuffer* buffer) const { AHardwareBuffer_release(buffer); }
    };
    using BufferRef = std::unique_ptr<AHardwareBuffer, ReleaseBuffer>;

    struct Output {
        Stream stream;
        HalStream hal;
    };

    struct PendingBuffer {
        int32_t streamId;
        int64_t bufferId;
        BufferRef buffer;
        ndk::ScopedFileDescriptor acquireFence;
        uint32_t width, height;
        PixelFormat format;
    };

    struct PendingRequest {
        int32_t frameNumber;
        Metadata settings;
        std::vector<PendingBuffer> buffers;
    };

    struct StreamStats {
        uint32_t frames = 0;
        int64_t fillNs = 0;
    };

    std::optional<PendingRequest> accept(const CaptureRequest& request);
    size_t pendingLocked() const { return queue_.size() + (inFlight_ ? 1 : 0); }
    bool isClosed();
    bool aborting();
    void run();
    void process(PendingRequest& request, Mode mode);
    bool startCapture(Mode mode);
    std::optional<Frame> nextFrame();
    bool waitFence(const ndk::ScopedFileDescriptor& fence);
    bool fill(const PendingBuffer& out, const Frame& frame, Mode mode, Rect region, float zoom);
    bool fillJpeg(const PendingBuffer& out, const Frame& frame, Mode mode, Rect region, float zoom, const Metadata& settings);
    void fail(PendingRequest& request);
    void complete(PendingRequest& request, const std::vector<bool>& filled, int64_t timestampNs, const ThreeAState& threeA,
                  Rect cropActiveArray);
    void recordStats(const PendingRequest& request, const std::vector<bool>& filled, const std::vector<int64_t>& fillNs);
    void resetStats();
    static StreamBuffer returned(PendingBuffer& buffer, bool filled);
    void wakeFenceWaits();
    void clearFenceWake();

    const Facing facing_;
    const std::shared_ptr<ICameraDeviceCallback> callback_;

    std::mutex mutex_;
    std::condition_variable changed_;
    std::deque<PendingRequest> queue_;
    bool inFlight_ = false;
    int flushing_ = 0;
    bool closed_ = false;
    std::map<int32_t, Output> streams_;
    Mode mode_{640, 480};
    BufferCache cache_;
    RequestSettings settings_;

    V4l2Capture capture_;
    uint32_t captureFailures_ = 0;
    ThreeA threeA_;
    int64_t lastTimestampNs_ = 0;
    std::map<int32_t, StreamStats> stats_;
    int64_t statsStartNs_ = 0;
    uint32_t statsFrames_ = 0;

    ndk::ScopedFileDescriptor fenceWake_;
    std::thread thread_;
};
