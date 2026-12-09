// SPDX-License-Identifier: MIT
#pragma once

#include "Modes.h"

#include <cstddef>
#include <cstdint>
#include <optional>
#include <vector>

struct Frame {
    const uint8_t* data;
    size_t size;
    int64_t timestampNs;
    int index;
};

class V4l2Capture {
  public:
    V4l2Capture() = default;
    V4l2Capture(const V4l2Capture&) = delete;
    V4l2Capture& operator=(const V4l2Capture&) = delete;
    ~V4l2Capture();

    bool open(const char* path);
    bool start(Mode mode);
    void pause();
    void close();
    std::optional<Frame> dequeue(int timeoutMs);
    void requeue(int index);

    bool streaming() const { return streaming_; }
    Mode mode() const { return mode_; }

  private:
    struct Buffer {
        void* data;
        size_t length;
        bool queued;
    };

    bool configure(Mode mode);
    bool queue(size_t index);
    std::nullopt_t stop(const char* call, const char* error);
    void streamOff();
    void release();

    int fd_ = -1;
    Mode mode_{};
    bool streaming_ = false;
    std::vector<Buffer> buffers_;
};
