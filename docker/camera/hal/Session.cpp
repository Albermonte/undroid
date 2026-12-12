// SPDX-License-Identifier: MIT
#define LOG_TAG "undroid-camera"

#include "Session.h"

#include "Device.h"
#include "Fill.h"
#include "Jpeg.h"
#include "Results.h"
#include "Templates.h"
#include "Validate.h"

#include <aidl/android/hardware/camera/common/Status.h>
#include <aidl/android/hardware/camera/device/BufferStatus.h>
#include <aidl/android/hardware/camera/device/CameraBlob.h>
#include <aidl/android/hardware/camera/device/CaptureResult.h>
#include <aidl/android/hardware/camera/device/ErrorCode.h>
#include <aidl/android/hardware/camera/device/NotifyMsg.h>
#include <aidl/android/hardware/camera/device/StreamConfigurationMode.h>
#include <aidl/android/hardware/graphics/common/BufferUsage.h>
#include <log/log.h>

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <ctime>
#include <poll.h>
#include <string>
#include <sys/eventfd.h>
#include <type_traits>
#include <unistd.h>

using aidl::android::hardware::camera::common::Status;
using aidl::android::hardware::camera::device::BufferStatus;
using aidl::android::hardware::camera::device::CameraBlob;
using aidl::android::hardware::camera::device::CameraBlobId;
using aidl::android::hardware::camera::device::CaptureResult;
using aidl::android::hardware::camera::device::ErrorCode;
using aidl::android::hardware::camera::device::ErrorMsg;
using aidl::android::hardware::camera::device::NotifyMsg;
using aidl::android::hardware::camera::device::ShutterMsg;
using aidl::android::hardware::camera::device::StreamConfigurationMode;
using aidl::android::hardware::common::NativeHandle;
using aidl::android::hardware::graphics::common::BufferUsage;

namespace {

constexpr size_t kMaxInFlight = 4;
constexpr int32_t kMaxBuffers = 4;
constexpr auto kIdle = std::chrono::milliseconds(2000);
constexpr auto kFrameTimeout = std::chrono::milliseconds(1000);
constexpr int kDequeueSliceMs = 100;
constexpr int kFenceTimeoutMs = 1000;
constexpr auto kRetryFirst = std::chrono::milliseconds(50);
constexpr auto kRetryMax = std::chrono::milliseconds(1000);
constexpr uint32_t kRetryDoublings = 5;
constexpr uint32_t kStatsEvery = 30;
constexpr uint32_t kRgbaBytes = 4;
constexpr uint32_t kPlaneCount = 3;
constexpr int32_t kNoStream = -1;

static_assert(std::is_trivially_copyable_v<CameraBlob> && sizeof(CameraBlob) == 8);

int64_t monotonicNs() {
    timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return static_cast<int64_t>(ts.tv_sec) * 1000000000 + ts.tv_nsec;
}

std::string exifDateTime() {
    const std::time_t now = std::time(nullptr);
    std::tm local{};
    char text[32] = "";
    if (localtime_r(&now, &local)) std::strftime(text, sizeof text, "%Y:%m:%d %H:%M:%S", &local);
    return text;
}

ndk::ScopedAStatus ok() {
    return ndk::ScopedAStatus::ok();
}

void report(const char* call, const ndk::ScopedAStatus& status) {
    if (!status.isOk()) ALOGE("%s: %s", call, status.getDescription().c_str());
}

}

Session::Session(Facing facing, std::shared_ptr<ICameraDeviceCallback> callback)
    : facing_(facing), callback_(std::move(callback)) {}

Session::~Session() {
    close();
}

bool Session::start(const char* videoDevice) {
    fenceWake_.set(eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK));
    if (fenceWake_.get() < 0) {
        ALOGE("eventfd: %s", strerror(errno));
        return false;
    }
    if (!capture_.open(videoDevice)) return false;
    thread_ = std::thread(&Session::run, this);
    return true;
}

ndk::ScopedAStatus Session::close() {
    {
        std::lock_guard lock(mutex_);
        if (closed_) return ok();
        closed_ = true;
    }
    wakeFenceWaits();
    changed_.notify_all();
    if (thread_.joinable()) thread_.join();
    std::deque<PendingRequest> dropped;
    {
        std::lock_guard lock(mutex_);
        dropped.swap(queue_);
    }
    for (PendingRequest& request : dropped) fail(request);
    capture_.close();
    std::lock_guard lock(mutex_);
    cache_.clear();
    streams_.clear();
    return ok();
}

ndk::ScopedAStatus Session::configureStreams(const StreamConfiguration& config, std::vector<HalStream>* out) {
    std::lock_guard lock(mutex_);
    if (closed_) return statusOf(Status::INTERNAL_ERROR);
    if (config.operationMode != StreamConfigurationMode::NORMAL_MODE) {
        ALOGE("configureStreams: operation mode %d is not supported", static_cast<int>(config.operationMode));
        return statusOf(Status::ILLEGAL_ARGUMENT);
    }
    if (const std::optional<std::string> error = validateStreams(config.streams, facing_)) {
        ALOGE("configureStreams: %s", error->c_str());
        return statusOf(Status::ILLEGAL_ARGUMENT);
    }
    std::map<int32_t, Output> streams;
    std::vector<OutputSpec> outputs;
    std::vector<HalStream> halStreams;
    for (const Stream& s : config.streams) {
        const StreamOverride o = overrideFor(static_cast<int32_t>(s.format), static_cast<int64_t>(s.usage));
        HalStream hal;
        hal.id = s.id;
        hal.overrideFormat = static_cast<PixelFormat>(o.format);
        hal.producerUsage = static_cast<BufferUsage>(o.usage);
        hal.consumerUsage = static_cast<BufferUsage>(0);
        hal.maxBuffers = kMaxBuffers;
        hal.overrideDataSpace = s.dataSpace;
        halStreams.push_back(hal);
        streams.emplace(s.id, Output{s, hal});
        outputs.push_back({static_cast<uint32_t>(s.width), static_cast<uint32_t>(s.height)});
    }
    for (const auto& [id, output] : streams_)
        if (!streams.contains(id)) cache_.removeStream(id);
    streams_ = std::move(streams);
    mode_ = pickMode(outputs);
    *out = std::move(halStreams);
    ALOGD("configureStreams: %zu streams, capture %ux%u", streams_.size(), mode_.width, mode_.height);
    return ok();
}

ndk::ScopedAStatus Session::constructDefaultRequestSettings(RequestTemplate type, CameraMetadata* out) {
    if (isClosed()) return statusOf(Status::INTERNAL_ERROR);
    const Metadata settings = buildTemplate(type, facing_);
    if (settings.empty()) return statusOf(Status::ILLEGAL_ARGUMENT);
    *out = settings.toAidl();
    return ok();
}

ndk::ScopedAStatus Session::flush() {
    std::unique_lock lock(mutex_);
    if (closed_) return statusOf(Status::INTERNAL_ERROR);
    flushing_++;
    wakeFenceWaits();
    changed_.notify_all();
    for (;;) {
        std::deque<PendingRequest> dropped;
        dropped.swap(queue_);
        if (dropped.empty() && !inFlight_) break;
        lock.unlock();
        for (PendingRequest& request : dropped) fail(request);
        lock.lock();
        changed_.wait(lock, [&] { return !inFlight_ || !queue_.empty(); });
    }
    if (--flushing_ == 0) clearFenceWake();
    changed_.notify_all();
    return ok();
}

ndk::ScopedAStatus Session::getCaptureRequestMetadataQueue(MetadataQueue* out) {
    if (isClosed()) return statusOf(Status::INTERNAL_ERROR);
    *out = MetadataQueue();
    return ok();
}

ndk::ScopedAStatus Session::getCaptureResultMetadataQueue(MetadataQueue* out) {
    if (isClosed()) return statusOf(Status::INTERNAL_ERROR);
    *out = MetadataQueue();
    return ok();
}

ndk::ScopedAStatus Session::isReconfigurationRequired(const CameraMetadata&, const CameraMetadata&, bool* out) {
    if (isClosed()) return statusOf(Status::INTERNAL_ERROR);
    *out = true;
    return ok();
}

ndk::ScopedAStatus Session::processCaptureRequest(const std::vector<CaptureRequest>& requests,
                                                  const std::vector<CachedBuffer>& cachesToRemove, int32_t* out) {
    *out = 0;
    std::unique_lock lock(mutex_);
    if (closed_) return statusOf(Status::INTERNAL_ERROR);
    for (const CachedBuffer& c : cachesToRemove) cache_.remove(c.streamId, c.bufferId);
    std::vector<PendingRequest> accepted;
    for (const CaptureRequest& request : requests) {
        std::optional<PendingRequest> pending = accept(request);
        if (!pending) return statusOf(Status::ILLEGAL_ARGUMENT);
        accepted.push_back(std::move(*pending));
    }
    changed_.wait(lock, [&] { return closed_ || flushing_ > 0 || pendingLocked() < kMaxInFlight; });
    if (closed_) return statusOf(Status::INTERNAL_ERROR);
    for (PendingRequest& pending : accepted) queue_.push_back(std::move(pending));
    changed_.notify_all();
    *out = static_cast<int32_t>(requests.size());
    return ok();
}

ndk::ScopedAStatus Session::signalStreamFlush(const std::vector<int32_t>&, int32_t) {
    return ok();
}

ndk::ScopedAStatus Session::switchToOffline(const std::vector<int32_t>&, CameraOfflineSessionInfo*,
                                           std::shared_ptr<ICameraOfflineSession>*) {
    return statusOf(Status::OPERATION_NOT_SUPPORTED);
}

ndk::ScopedAStatus Session::repeatingRequestEnd(int32_t, const std::vector<int32_t>&) {
    return ok();
}

std::optional<Session::PendingRequest> Session::accept(const CaptureRequest& request) {
    const int32_t frame = request.frameNumber;
    if (request.outputBuffers.empty()) {
        ALOGE("frame %d: no output buffers", frame);
        return std::nullopt;
    }
    if (request.inputBuffer.streamId != kNoStream) {
        ALOGE("frame %d: input streams are not supported", frame);
        return std::nullopt;
    }
    if (request.fmqSettingsSize != 0) {
        ALOGE("frame %d: settings sent through a metadata queue this HAL does not offer", frame);
        return std::nullopt;
    }
    const std::optional<Metadata> incoming = Metadata::fromAidl(request.settings);
    if (!incoming) {
        ALOGE("frame %d: settings are not valid camera metadata", frame);
        return std::nullopt;
    }
    if (!settings_.apply(*incoming)) {
        ALOGE("frame %d: the first request has no settings", frame);
        return std::nullopt;
    }
    PendingRequest pending{frame, settings_.snapshot(), {}};
    for (const StreamBuffer& b : request.outputBuffers) {
        const auto it = streams_.find(b.streamId);
        if (it == streams_.end()) {
            ALOGE("frame %d: stream %d is not configured", frame, b.streamId);
            return std::nullopt;
        }
        const Output& output = it->second;
        BufferRef buffer(cache_.get(b.streamId, b.bufferId, b.buffer, output.stream, output.hal));
        if (!buffer) return std::nullopt;
        ndk::ScopedFileDescriptor fence;
        if (!b.acquireFence.fds.empty() && b.acquireFence.fds[0].get() >= 0) {
            fence = b.acquireFence.fds[0].dup();
            if (fence.get() < 0) {
                ALOGE("frame %d: dup acquire fence: %s", frame, strerror(errno));
                return std::nullopt;
            }
        }
        pending.buffers.push_back({b.streamId, b.bufferId, std::move(buffer), std::move(fence),
                                   static_cast<uint32_t>(output.stream.width), static_cast<uint32_t>(output.stream.height),
                                   output.hal.overrideFormat});
    }
    return pending;
}

bool Session::isClosed() {
    std::lock_guard lock(mutex_);
    return closed_;
}

bool Session::aborting() {
    std::lock_guard lock(mutex_);
    return closed_ || flushing_ > 0;
}

void Session::run() {
    std::unique_lock lock(mutex_);
    while (!closed_) {
        if (queue_.empty() || flushing_ > 0) {
            const bool idle = !changed_.wait_for(lock, kIdle, [&] { return closed_ || (!queue_.empty() && flushing_ == 0); });
            if (idle && capture_.streaming()) {
                lock.unlock();
                capture_.pause();
                resetStats();
                ALOGD("no request for %lld ms, capture paused", static_cast<long long>(kIdle.count()));
                lock.lock();
            }
            continue;
        }
        PendingRequest request = std::move(queue_.front());
        queue_.pop_front();
        inFlight_ = true;
        const Mode mode = mode_;
        lock.unlock();
        process(request, mode);
        lock.lock();
        inFlight_ = false;
        changed_.notify_all();
    }
}

void Session::process(PendingRequest& request, Mode mode) {
    if ((!capture_.streaming() || capture_.mode() != mode) && !startCapture(mode)) {
        fail(request);
        return;
    }
    const std::optional<Frame> frame = nextFrame();
    if (!frame) {
        if (!capture_.streaming()) captureFailures_++;
        fail(request);
        return;
    }
    captureFailures_ = 0;
    const ThreeAState threeA = threeA_.apply(request.settings, facing_);
    const Rect region = cropRegionOf(request.settings).value_or(modeRect(mode));
    const float zoom = zoomRatioOf(request.settings);
    std::vector<bool> filled(request.buffers.size(), false);
    std::vector<int64_t> fillNs(request.buffers.size(), 0);
    for (size_t i = 0; i < request.buffers.size(); i++) {
        PendingBuffer& b = request.buffers[i];
        if (!waitFence(b.acquireFence)) continue;
        b.acquireFence = ndk::ScopedFileDescriptor();
        const int64_t start = monotonicNs();
        filled[i] = b.format == PixelFormat::BLOB ? fillJpeg(b, *frame, mode, region, zoom, request.settings)
                                                  : fill(b, *frame, mode, region, zoom);
        fillNs[i] = monotonicNs() - start;
    }
    capture_.requeue(frame->index);
    const int64_t timestampNs = std::max(frame->timestampNs, lastTimestampNs_ + 1);
    lastTimestampNs_ = timestampNs;
    recordStats(request, filled, fillNs);
    complete(request, filled, timestampNs, threeA, clipToMode(mode, region));
}

bool Session::startCapture(Mode mode) {
    if (captureFailures_ > 0) {
        const auto delay = std::min(kRetryFirst * (1u << std::min(captureFailures_ - 1, kRetryDoublings)), kRetryMax);
        std::unique_lock lock(mutex_);
        if (changed_.wait_for(lock, delay, [&] { return closed_ || flushing_ > 0; })) return false;
    }
    if (capture_.start(mode)) return true;
    ALOGE("capture %ux%u did not start", mode.width, mode.height);
    captureFailures_++;
    return false;
}

std::optional<Frame> Session::nextFrame() {
    const auto deadline = std::chrono::steady_clock::now() + kFrameTimeout;
    while (!aborting()) {
        if (std::optional<Frame> frame = capture_.dequeue(kDequeueSliceMs)) return frame;
        if (!capture_.streaming()) break;
        if (std::chrono::steady_clock::now() >= deadline) {
            ALOGE("no frame within %lld ms", static_cast<long long>(kFrameTimeout.count()));
            break;
        }
    }
    return std::nullopt;
}

bool Session::waitFence(const ndk::ScopedFileDescriptor& fence) {
    if (fence.get() < 0) return true;
    pollfd fds[] = {{fence.get(), POLLIN, 0}, {fenceWake_.get(), POLLIN, 0}};
    int ready;
    do ready = poll(fds, 2, kFenceTimeoutMs);
    while (ready < 0 && errno == EINTR);
    if (ready > 0 && (fds[0].revents & POLLIN)) return true;
    if (ready < 0)
        ALOGE("poll acquire fence: %s", strerror(errno));
    else if (ready == 0)
        ALOGE("acquire fence not signaled within %d ms", kFenceTimeoutMs);
    else if (fds[0].revents & (POLLERR | POLLNVAL))
        ALOGE("acquire fence: poll revents 0x%x", fds[0].revents);
    return false;
}

bool Session::fill(const PendingBuffer& out, const Frame& frame, Mode mode, Rect region, float zoom) {
    if (out.format != PixelFormat::RGBA_8888 && out.format != PixelFormat::YCBCR_420_888) return false;
    AHardwareBuffer* buffer = out.buffer.get();
    const Rect crop = cropFor(mode, out.width, out.height, region, zoom);
    const bool rotate180 = facing_ == Facing::Front;
    if (out.format == PixelFormat::RGBA_8888) {
        AHardwareBuffer_Desc desc = {};
        AHardwareBuffer_describe(buffer, &desc);
        void* data = nullptr;
        if (const int r = AHardwareBuffer_lock(buffer, AHARDWAREBUFFER_USAGE_CPU_WRITE_OFTEN, -1, nullptr, &data); r != 0) {
            ALOGE("stream %d: AHardwareBuffer_lock: %d", out.streamId, r);
            return false;
        }
        nv12ToRgba(frame.data, mode, crop, rotate180, out.width, out.height, static_cast<uint8_t*>(data),
                   desc.stride * kRgbaBytes);
    } else {
        AHardwareBuffer_Planes planes = {};
        if (const int r = AHardwareBuffer_lockPlanes(buffer, AHARDWAREBUFFER_USAGE_CPU_WRITE_OFTEN, -1, nullptr, &planes);
            r != 0) {
            ALOGE("stream %d: AHardwareBuffer_lockPlanes: %d", out.streamId, r);
            return false;
        }
        const AHardwareBuffer_Plane& y = planes.planes[0];
        const AHardwareBuffer_Plane& u = planes.planes[1];
        const AHardwareBuffer_Plane& v = planes.planes[2];
        if (planes.planeCount != kPlaneCount || u.rowStride != v.rowStride || u.pixelStride != v.pixelStride) {
            ALOGE("stream %d: %u planes, chroma row strides %u/%u, pixel strides %u/%u", out.streamId, planes.planeCount,
                  u.rowStride, v.rowStride, u.pixelStride, v.pixelStride);
            AHardwareBuffer_unlock(buffer, nullptr);
            return false;
        }
        nv12ToPlanes(frame.data, mode, crop, rotate180, out.width, out.height,
                     {static_cast<uint8_t*>(y.data), static_cast<uint8_t*>(u.data), static_cast<uint8_t*>(v.data), y.rowStride,
                      u.rowStride, u.pixelStride});
    }
    if (const int r = AHardwareBuffer_unlock(buffer, nullptr); r != 0) {
        ALOGE("stream %d: AHardwareBuffer_unlock: %d", out.streamId, r);
        return false;
    }
    return true;
}

bool Session::fillJpeg(const PendingBuffer& out, const Frame& frame, Mode mode, Rect region, float zoom,
                       const Metadata& settings) {
    AHardwareBuffer* buffer = out.buffer.get();
    AHardwareBuffer_Desc desc = {};
    AHardwareBuffer_describe(buffer, &desc);
    if (desc.width <= sizeof(CameraBlob)) {
        ALOGE("stream %d: BLOB buffer of %u bytes", out.streamId, desc.width);
        return false;
    }
    const size_t cap = desc.width - sizeof(CameraBlob);
    void* data = nullptr;
    if (const int r = AHardwareBuffer_lock(buffer, AHARDWAREBUFFER_USAGE_CPU_WRITE_OFTEN, -1, nullptr, &data); r != 0) {
        ALOGE("stream %d: AHardwareBuffer_lock: %d", out.streamId, r);
        return false;
    }
    auto* bytes = static_cast<uint8_t*>(data);
    const int64_t start = monotonicNs();
    const size_t size = encodeStill(frame.data, mode, cropFor(mode, out.width, out.height, region, zoom), facing_ == Facing::Front,
                                    out.width, out.height, jpegSettingsOf(settings), exifDateTime(), bytes, cap);
    if (size > 0) {
        CameraBlob blob;
        blob.blobId = CameraBlobId::JPEG;
        blob.blobSizeBytes = static_cast<int32_t>(size);
        std::memcpy(bytes + cap, &blob, sizeof blob);
        ALOGD("stream %d: JPEG %ux%u, %zu bytes in %.1f ms", out.streamId, out.width, out.height, size,
              static_cast<double>(monotonicNs() - start) / 1e6);
    } else {
        ALOGE("stream %d: JPEG %ux%u did not fit in %zu bytes", out.streamId, out.width, out.height, cap);
    }
    if (const int r = AHardwareBuffer_unlock(buffer, nullptr); r != 0) {
        ALOGE("stream %d: AHardwareBuffer_unlock: %d", out.streamId, r);
        return false;
    }
    return size > 0;
}

Session::StreamBuffer Session::returned(PendingBuffer& buffer, bool filled) {
    StreamBuffer b;
    b.streamId = buffer.streamId;
    b.bufferId = buffer.bufferId;
    b.status = filled ? BufferStatus::OK : BufferStatus::ERROR;
    if (buffer.acquireFence.get() >= 0) b.releaseFence.fds.push_back(std::move(buffer.acquireFence));
    return b;
}

void Session::fail(PendingRequest& request) {
    ErrorMsg error;
    error.frameNumber = request.frameNumber;
    error.errorStreamId = kNoStream;
    error.errorCode = ErrorCode::ERROR_REQUEST;
    CaptureResult result;
    result.frameNumber = request.frameNumber;
    result.inputBuffer.streamId = kNoStream;
    for (PendingBuffer& b : request.buffers) result.outputBuffers.push_back(returned(b, false));
    report("notify", callback_->notify({NotifyMsg::make<NotifyMsg::Tag::error>(error)}));
    std::vector<CaptureResult> results;
    results.push_back(std::move(result));
    report("processCaptureResult", callback_->processCaptureResult(results));
    request.buffers.clear();
}

void Session::complete(PendingRequest& request, const std::vector<bool>& filled, int64_t timestampNs,
                       const ThreeAState& threeA, Rect cropActiveArray) {
    ShutterMsg shutter;
    shutter.frameNumber = request.frameNumber;
    shutter.timestamp = timestampNs;
    shutter.readoutTimestamp = timestampNs;
    std::vector<NotifyMsg> messages;
    messages.push_back(NotifyMsg::make<NotifyMsg::Tag::shutter>(shutter));
    CaptureResult result;
    result.frameNumber = request.frameNumber;
    result.result = buildResult(request.settings, threeA, timestampNs, cropActiveArray).toAidl();
    result.inputBuffer.streamId = kNoStream;
    result.partialResult = 1;
    for (size_t i = 0; i < request.buffers.size(); i++) {
        PendingBuffer& b = request.buffers[i];
        if (!filled[i]) {
            ErrorMsg error;
            error.frameNumber = request.frameNumber;
            error.errorStreamId = b.streamId;
            error.errorCode = ErrorCode::ERROR_BUFFER;
            messages.push_back(NotifyMsg::make<NotifyMsg::Tag::error>(error));
        }
        result.outputBuffers.push_back(returned(b, filled[i]));
    }
    report("notify", callback_->notify(messages));
    std::vector<CaptureResult> results;
    results.push_back(std::move(result));
    report("processCaptureResult", callback_->processCaptureResult(results));
    request.buffers.clear();
}

void Session::recordStats(const PendingRequest& request, const std::vector<bool>& filled,
                          const std::vector<int64_t>& fillNs) {
    const int64_t now = monotonicNs();
    if (statsStartNs_ == 0) statsStartNs_ = now;
    for (size_t i = 0; i < request.buffers.size(); i++) {
        if (!filled[i]) continue;
        StreamStats& s = stats_[request.buffers[i].streamId];
        s.frames++;
        s.fillNs += fillNs[i];
    }
    if (++statsFrames_ < kStatsEvery) return;
    const double seconds = static_cast<double>(now - statsStartNs_) / 1e9;
    for (const auto& [id, s] : stats_)
        ALOGD("stream %d: %.1f fps, fill %.2f ms", id, seconds > 0 ? s.frames / seconds : 0.0,
              static_cast<double>(s.fillNs) / 1e6 / s.frames);
    stats_.clear();
    statsFrames_ = 0;
    statsStartNs_ = now;
}

void Session::resetStats() {
    stats_.clear();
    statsFrames_ = 0;
    statsStartNs_ = 0;
}

void Session::wakeFenceWaits() {
    if (fenceWake_.get() < 0) return;
    const uint64_t one = 1;
    if (write(fenceWake_.get(), &one, sizeof one) < 0 && errno != EAGAIN) ALOGE("eventfd write: %s", strerror(errno));
}

void Session::clearFenceWake() {
    if (fenceWake_.get() < 0) return;
    uint64_t count;
    if (read(fenceWake_.get(), &count, sizeof count) < 0 && errno != EAGAIN) ALOGE("eventfd read: %s", strerror(errno));
}
