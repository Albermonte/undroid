// SPDX-License-Identifier: MIT
#include "Jpeg.h"

#include "Exif.h"
#include "Fill.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <csetjmp>
#include <cstdio>
#include <vector>

#include <jpeglib.h>
#include <jerror.h>

namespace {

constexpr uint32_t kMcuSize = 16;
constexpr uint32_t kChromaMcuSize = kMcuSize / 2;
constexpr size_t kMaxApp1Bytes = 65533;
constexpr size_t kThumbnailBytes = 60000;

uint32_t roundUp(uint32_t v, uint32_t to) { return (v + to - 1) / to * to; }

std::array<uint8_t, 256> fullRangeTable(int limitedOrigin, int limitedSpan, int fullOrigin) {
    std::array<uint8_t, 256> table;
    for (int i = 0; i < 256; i++)
        table[i] = static_cast<uint8_t>(
            std::clamp<long>(std::lround((i - limitedOrigin) * 255.0 / limitedSpan + fullOrigin), 0, 255));
    return table;
}

const std::array<uint8_t, 256> kFullRangeLuma = fullRangeTable(16, 219, 0);
const std::array<uint8_t, 256> kFullRangeChroma = fullRangeTable(128, 224, 128);

struct Plane {
    uint32_t width, height, stride, rows;
    std::vector<uint8_t> data;

    Plane(uint32_t w, uint32_t h, uint32_t paddedW, uint32_t paddedH)
        : width(w), height(h), stride(paddedW), rows(paddedH), data(static_cast<size_t>(paddedW) * paddedH) {}

    uint8_t* row(uint32_t y) { return data.data() + static_cast<size_t>(y) * stride; }

    void finish(const std::array<uint8_t, 256>& range) {
        for (uint32_t y = 0; y < height; y++) {
            uint8_t* r = row(y);
            std::fill(r + width, r + stride, r[width - 1]);
        }
        for (uint32_t y = height; y < rows; y++) std::copy(row(height - 1), row(height - 1) + stride, row(y));
        for (uint8_t& v : data) v = range[v];
    }
};

struct RawFrame {
    Plane y, u, v;

    RawFrame(const uint8_t* nv12, Mode mode, Rect crop, bool rotate180, uint32_t outW, uint32_t outH)
        : y(outW, outH, roundUp(outW, kMcuSize), roundUp(outH, kMcuSize)),
          u((outW + 1) / 2, (outH + 1) / 2, y.stride / 2, y.rows / 2),
          v((outW + 1) / 2, (outH + 1) / 2, y.stride / 2, y.rows / 2) {
        nv12ToPlanes(nv12, mode, crop, rotate180, outW, outH, {y.row(0), u.row(0), v.row(0), y.stride, u.stride, 1});
        y.finish(kFullRangeLuma);
        u.finish(kFullRangeChroma);
        v.finish(kFullRangeChroma);
    }
};

struct Encoder {
    jpeg_compress_struct cinfo;
    jpeg_error_mgr error;
    jpeg_destination_mgr destination;
    std::jmp_buf failed;
};

void fail(j_common_ptr cinfo) {
    std::longjmp(static_cast<Encoder*>(cinfo->client_data)->failed, 1);
}

void ignore(j_common_ptr) {}

void startOutput(j_compress_ptr) {}

boolean outputFull(j_compress_ptr cinfo) {
    ERREXIT(cinfo, JERR_BUFFER_SIZE);
    return FALSE;
}

void finishOutput(j_compress_ptr) {}

bool compress(Encoder& e, RawFrame& frame, int quality, std::span<const uint8_t> app1, uint8_t* out, size_t cap) {
    jpeg_compress_struct& c = e.cinfo;
    c.err = jpeg_std_error(&e.error);
    e.error.error_exit = fail;
    e.error.output_message = ignore;
    c.client_data = &e;
    if (setjmp(e.failed)) {
        jpeg_destroy_compress(&c);
        return false;
    }
    jpeg_create_compress(&c);
    e.destination = {out, cap, startOutput, outputFull, finishOutput};
    c.dest = &e.destination;
    c.image_width = frame.y.width;
    c.image_height = frame.y.height;
    c.input_components = 3;
    c.in_color_space = JCS_YCbCr;
    jpeg_set_defaults(&c);
    jpeg_set_colorspace(&c, JCS_YCbCr);
    jpeg_set_quality(&c, std::clamp(quality, 1, 100), TRUE);
    c.write_JFIF_header = FALSE;
    c.raw_data_in = TRUE;
    c.comp_info[0].h_samp_factor = 2;
    c.comp_info[0].v_samp_factor = 2;
    for (int i = 1; i < 3; i++) c.comp_info[i].h_samp_factor = c.comp_info[i].v_samp_factor = 1;
    jpeg_start_compress(&c, TRUE);
    if (!app1.empty()) jpeg_write_marker(&c, JPEG_APP0 + 1, app1.data(), static_cast<unsigned>(app1.size()));
    std::array<JSAMPROW, kMcuSize> yRows;
    std::array<JSAMPROW, kChromaMcuSize> uRows, vRows;
    std::array<JSAMPARRAY, 3> planes = {yRows.data(), uRows.data(), vRows.data()};
    for (uint32_t row = 0; row < frame.y.rows; row += kMcuSize) {
        for (uint32_t i = 0; i < kMcuSize; i++) yRows[i] = frame.y.row(row + i);
        for (uint32_t i = 0; i < kChromaMcuSize; i++) {
            uRows[i] = frame.u.row(row / 2 + i);
            vRows[i] = frame.v.row(row / 2 + i);
        }
        jpeg_write_raw_data(&c, planes.data(), kMcuSize);
    }
    jpeg_finish_compress(&c);
    jpeg_destroy_compress(&c);
    return true;
}

Rect centredCrop(Rect within, uint32_t outW, uint32_t outH) {
    uint64_t w = within.w, h = within.h;
    if (w * outH > h * outW)
        w = h * outW / outH;
    else
        h = w * outH / outW;
    w = std::max<uint64_t>(w, 1);
    h = std::max<uint64_t>(h, 1);
    return {within.x + static_cast<uint32_t>((within.w - w) / 2), within.y + static_cast<uint32_t>((within.h - h) / 2),
            static_cast<uint32_t>(w), static_cast<uint32_t>(h)};
}

}

size_t encodeJpeg(const uint8_t* nv12, Mode mode, Rect crop, bool rotate180, uint32_t outW, uint32_t outH, int quality,
                  std::span<const uint8_t> app1, uint8_t* out, size_t cap) {
    if (outW == 0 || outH == 0 || cap == 0 || app1.size() > kMaxApp1Bytes) return 0;
    RawFrame frame(nv12, mode, crop, rotate180, outW, outH);
    Encoder encoder{};
    if (!compress(encoder, frame, quality, app1, out, cap)) return 0;
    return cap - encoder.destination.free_in_buffer;
}

size_t encodeStill(const uint8_t* nv12, Mode mode, Rect crop, bool rotate180, uint32_t outW, uint32_t outH,
                   const JpegSettings& settings, const std::string& dateTime, uint8_t* out, size_t cap) {
    std::vector<uint8_t> thumbnail;
    const uint32_t thumbW = settings.thumbnailWidth, thumbH = settings.thumbnailHeight;
    if (thumbW > 0 && thumbH > 0 && thumbW <= outW && thumbH <= outH) {
        thumbnail.resize(kThumbnailBytes);
        thumbnail.resize(encodeJpeg(nv12, mode, centredCrop(crop, thumbW, thumbH), rotate180, thumbW, thumbH,
                                    settings.thumbnailQuality, {}, thumbnail.data(), thumbnail.size()));
    }
    ExifInput exif;
    exif.width = outW;
    exif.height = outH;
    exif.orientation = settings.orientation;
    exif.dateTime = dateTime;
    exif.gpsCoordinates = settings.gpsCoordinates;
    exif.gpsTimestamp = settings.gpsTimestamp;
    exif.gpsProcessingMethod = settings.gpsProcessingMethod;
    exif.thumbnail = thumbnail;
    std::vector<uint8_t> app1 = buildExif(exif);
    if (app1.size() > kMaxApp1Bytes) {
        exif.thumbnail = {};
        app1 = buildExif(exif);
    }
    return encodeJpeg(nv12, mode, crop, rotate180, outW, outH, settings.quality, app1, out, cap);
}
