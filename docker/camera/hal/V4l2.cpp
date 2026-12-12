// SPDX-License-Identifier: MIT
#define LOG_TAG "undroid-camera"

#include "V4l2.h"

#include <log/log.h>

#include <cerrno>
#include <cstring>
#include <ctime>
#include <fcntl.h>
#include <linux/videodev2.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <unistd.h>

namespace {

constexpr uint32_t kBufferCount = 4;
constexpr uint32_t kFps = 30;

int xioctl(int fd, unsigned long request, void* arg) {
    int r;
    do r = ioctl(fd, request, arg);
    while (r < 0 && errno == EINTR);
    return r;
}

int64_t monotonicNs() {
    timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return static_cast<int64_t>(ts.tv_sec) * 1000000000 + ts.tv_nsec;
}

size_t nv12Size(Mode mode) { return static_cast<size_t>(mode.width) * mode.height * 3 / 2; }

const char* pollError(short revents) {
    if (revents & POLLNVAL) return "POLLNVAL";
    if (revents & POLLERR) return "POLLERR";
    return "POLLHUP";
}

}

V4l2Capture::~V4l2Capture() {
    close();
}

bool V4l2Capture::open(const char* path) {
    fd_ = ::open(path, O_RDWR | O_NONBLOCK | O_CLOEXEC);
    if (fd_ < 0) ALOGE("open %s: %s", path, strerror(errno));
    return fd_ >= 0;
}

bool V4l2Capture::start(Mode mode) {
    if (fd_ < 0) return false;
    if (mode != mode_ || buffers_.empty()) {
        release();
        if (!configure(mode)) {
            release();
            return false;
        }
    }
    for (size_t i = 0; i < buffers_.size(); i++)
        if (!buffers_[i].queued && !queue(i)) return false;
    v4l2_buf_type type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    if (xioctl(fd_, VIDIOC_STREAMON, &type) < 0) {
        ALOGE("VIDIOC_STREAMON: %s", strerror(errno));
        return false;
    }
    streaming_ = true;
    return true;
}

void V4l2Capture::pause() {
    streamOff();
}

void V4l2Capture::close() {
    if (fd_ < 0) return;
    release();
    ::close(fd_);
    fd_ = -1;
}

std::optional<Frame> V4l2Capture::dequeue(int timeoutMs) {
    if (!streaming_) return std::nullopt;
    pollfd pfd = {fd_, POLLIN, 0};
    const int ready = poll(&pfd, 1, timeoutMs);
    if (ready < 0 && errno == EINTR) return std::nullopt;
    if (ready < 0) return stop("poll", strerror(errno));
    if (ready == 0) return std::nullopt;
    if (pfd.revents & (POLLERR | POLLHUP | POLLNVAL)) return stop("poll", pollError(pfd.revents));
    v4l2_buffer b = {};
    b.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    b.memory = V4L2_MEMORY_MMAP;
    if (xioctl(fd_, VIDIOC_DQBUF, &b) < 0) return errno == EAGAIN ? std::nullopt : stop("VIDIOC_DQBUF", strerror(errno));
    if (b.index >= buffers_.size()) return stop("VIDIOC_DQBUF", "buffer index out of range");
    buffers_[b.index].queued = false;
    const size_t size = b.bytesused ? b.bytesused : b.length;
    if (size < nv12Size(mode_)) {
        ALOGE("frame %u holds %zu bytes, NV12 %ux%u needs %zu", b.index, size, mode_.width, mode_.height, nv12Size(mode_));
        requeue(static_cast<int>(b.index));
        return std::nullopt;
    }
    const bool monotonic = (b.flags & V4L2_BUF_FLAG_TIMESTAMP_MASK) == V4L2_BUF_FLAG_TIMESTAMP_MONOTONIC;
    const int64_t timestampNs = monotonic ? static_cast<int64_t>(b.timestamp.tv_sec) * 1000000000 + b.timestamp.tv_usec * 1000
                                          : monotonicNs();
    return Frame{static_cast<const uint8_t*>(buffers_[b.index].data), size, timestampNs, static_cast<int>(b.index)};
}

void V4l2Capture::requeue(int index) {
    if (streaming_) queue(static_cast<size_t>(index));
}

bool V4l2Capture::configure(Mode mode) {
    v4l2_format fmt = {};
    fmt.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    fmt.fmt.pix.width = mode.width;
    fmt.fmt.pix.height = mode.height;
    fmt.fmt.pix.pixelformat = V4L2_PIX_FMT_NV12;
    fmt.fmt.pix.field = V4L2_FIELD_NONE;
    if (xioctl(fd_, VIDIOC_S_FMT, &fmt) < 0) {
        ALOGE("VIDIOC_S_FMT %ux%u: %s", mode.width, mode.height, strerror(errno));
        return false;
    }
    if (fmt.fmt.pix.pixelformat != V4L2_PIX_FMT_NV12 || fmt.fmt.pix.width != mode.width || fmt.fmt.pix.height != mode.height ||
        fmt.fmt.pix.bytesperline != mode.width) {
        ALOGE("VIDIOC_S_FMT gave %.4s %ux%u bytesperline %u, want NV12 %ux%u", reinterpret_cast<const char*>(&fmt.fmt.pix.pixelformat),
              fmt.fmt.pix.width, fmt.fmt.pix.height, fmt.fmt.pix.bytesperline, mode.width, mode.height);
        return false;
    }
    v4l2_streamparm parm = {};
    parm.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    parm.parm.capture.timeperframe = {1, kFps};
    if (xioctl(fd_, VIDIOC_S_PARM, &parm) < 0) ALOGE("VIDIOC_S_PARM: %s", strerror(errno));
    v4l2_requestbuffers req = {};
    req.count = kBufferCount;
    req.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    req.memory = V4L2_MEMORY_MMAP;
    if (xioctl(fd_, VIDIOC_REQBUFS, &req) < 0) {
        ALOGE("VIDIOC_REQBUFS %u: %s", kBufferCount, strerror(errno));
        return false;
    }
    if (req.count == 0) {
        ALOGE("VIDIOC_REQBUFS %u: no buffers", kBufferCount);
        return false;
    }
    if (req.count < kBufferCount) ALOGW("VIDIOC_REQBUFS: %u of %u buffers", req.count, kBufferCount);
    for (uint32_t i = 0; i < req.count; i++) {
        v4l2_buffer b = {};
        b.index = i;
        b.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        b.memory = V4L2_MEMORY_MMAP;
        if (xioctl(fd_, VIDIOC_QUERYBUF, &b) < 0) {
            ALOGE("VIDIOC_QUERYBUF %u: %s", i, strerror(errno));
            return false;
        }
        void* data = mmap(nullptr, b.length, PROT_READ, MAP_SHARED, fd_, b.m.offset);
        if (data == MAP_FAILED) {
            ALOGE("mmap buffer %u: %s", i, strerror(errno));
            return false;
        }
        buffers_.push_back({data, b.length, false});
    }
    mode_ = mode;
    return true;
}

bool V4l2Capture::queue(size_t index) {
    v4l2_buffer b = {};
    b.index = static_cast<uint32_t>(index);
    b.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    b.memory = V4L2_MEMORY_MMAP;
    if (xioctl(fd_, VIDIOC_QBUF, &b) < 0) {
        ALOGE("VIDIOC_QBUF %zu: %s", index, strerror(errno));
        return false;
    }
    buffers_[index].queued = true;
    return true;
}

std::nullopt_t V4l2Capture::stop(const char* call, const char* error) {
    ALOGE("%s: %s, capture stopped", call, error);
    streamOff();
    return std::nullopt;
}

void V4l2Capture::streamOff() {
    if (!streaming_) return;
    v4l2_buf_type type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    if (xioctl(fd_, VIDIOC_STREAMOFF, &type) < 0) ALOGE("VIDIOC_STREAMOFF: %s", strerror(errno));
    streaming_ = false;
    for (Buffer& b : buffers_) b.queued = false;
}

void V4l2Capture::release() {
    streamOff();
    for (const Buffer& b : buffers_) munmap(b.data, b.length);
    if (!buffers_.empty()) {
        v4l2_requestbuffers req = {};
        req.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        req.memory = V4L2_MEMORY_MMAP;
        if (xioctl(fd_, VIDIOC_REQBUFS, &req) < 0) ALOGE("VIDIOC_REQBUFS 0: %s", strerror(errno));
    }
    buffers_.clear();
    mode_ = {};
}
