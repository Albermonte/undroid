// SPDX-License-Identifier: MIT
#include "../Exif.h"
#include "../Jpeg.h"
#include "ExifRead.h"
#include "Test.h"

#include <array>
#include <csetjmp>
#include <cstdio>
#include <cstdlib>
#include <optional>
#include <string>
#include <vector>

#include <jpeglib.h>

namespace {

struct Yuv {
    uint8_t y, u, v;
};

struct Rgb {
    int r, g, b;
};

struct CardColour {
    Yuv yuv;
    Rgb rgb;
};

constexpr std::array<CardColour, 4> kCard = {
    {{{82, 90, 240}, {255, 0, 0}}, {{145, 54, 34}, {0, 255, 0}}, {{41, 240, 110}, {0, 0, 255}}, {{235, 128, 128}, {255, 255, 255}}}};
constexpr int kTolerance = 12;

std::vector<uint8_t> cardNv12(Mode m) {
    std::vector<uint8_t> nv12(m.width * m.height * 3 / 2);
    for (uint32_t y = 0; y < m.height; y++)
        for (uint32_t x = 0; x < m.width; x++) nv12[y * m.width + x] = kCard[(y >= m.height / 2) * 2 + (x >= m.width / 2)].yuv.y;
    uint8_t* uv = nv12.data() + m.width * m.height;
    for (uint32_t y = 0; y < m.height / 2; y++)
        for (uint32_t x = 0; x < m.width / 2; x++) {
            const Yuv c = kCard[(y >= m.height / 4) * 2 + (x >= m.width / 4)].yuv;
            uv[y * m.width + 2 * x] = c.u;
            uv[y * m.width + 2 * x + 1] = c.v;
        }
    return nv12;
}

struct Decoded {
    uint32_t width = 0, height = 0;
    std::vector<uint8_t> rgb;
    Rgb at(uint32_t x, uint32_t y) const {
        const uint8_t* p = &rgb[(y * width + x) * 3];
        return {p[0], p[1], p[2]};
    }
};

struct DecodeError {
    jpeg_error_mgr base;
    std::jmp_buf jump;
};

bool readJpeg(std::span<const uint8_t> jpeg, Decoded& out) {
    jpeg_decompress_struct cinfo{};
    DecodeError error;
    cinfo.err = jpeg_std_error(&error.base);
    error.base.error_exit = [](j_common_ptr c) { std::longjmp(reinterpret_cast<DecodeError*>(c->err)->jump, 1); };
    error.base.output_message = [](j_common_ptr) {};
    if (setjmp(error.jump)) {
        jpeg_destroy_decompress(&cinfo);
        return false;
    }
    jpeg_create_decompress(&cinfo);
    jpeg_mem_src(&cinfo, jpeg.data(), static_cast<unsigned long>(jpeg.size()));
    jpeg_read_header(&cinfo, TRUE);
    cinfo.out_color_space = JCS_RGB;
    jpeg_start_decompress(&cinfo);
    out.width = cinfo.output_width;
    out.height = cinfo.output_height;
    out.rgb.resize(static_cast<size_t>(out.width) * out.height * 3);
    while (cinfo.output_scanline < cinfo.output_height) {
        JSAMPROW row = out.rgb.data() + static_cast<size_t>(cinfo.output_scanline) * out.width * 3;
        jpeg_read_scanlines(&cinfo, &row, 1);
    }
    jpeg_finish_decompress(&cinfo);
    jpeg_destroy_decompress(&cinfo);
    return true;
}

std::optional<Decoded> decode(std::span<const uint8_t> jpeg) {
    Decoded out;
    if (jpeg.empty() || !readJpeg(jpeg, out)) return std::nullopt;
    return out;
}

std::string text(Rgb c) { return std::to_string(c.r) + "," + std::to_string(c.g) + "," + std::to_string(c.b); }

bool near(Rgb a, Rgb b) {
    return std::abs(a.r - b.r) <= kTolerance && std::abs(a.g - b.g) <= kTolerance && std::abs(a.b - b.b) <= kTolerance;
}

void expectCard(const Decoded& image, const std::string& what) {
    const uint32_t xs[] = {image.width / 4, image.width * 3 / 4};
    const uint32_t ys[] = {image.height / 4, image.height * 3 / 4};
    for (size_t q = 0; q < 4; q++) {
        const Rgb got = image.at(xs[q & 1], ys[q >> 1]);
        EXPECT(near(got, kCard[q].rgb), what + " quadrant " + std::to_string(q) + " is " + text(got));
    }
}

std::span<const uint8_t> app1Of(std::span<const uint8_t> jpeg) {
    if (jpeg.size() < 6 || jpeg[0] != 0xff || jpeg[1] != 0xd8 || jpeg[2] != 0xff || jpeg[3] != 0xe1) return {};
    const size_t length = jpeg[4] << 8 | jpeg[5];
    return length >= 2 && 4 + length <= jpeg.size() ? jpeg.subspan(6, length - 2) : std::span<const uint8_t>();
}

}

TEST(encodeJpegKeepsTheQuadrantColours) {
    const Mode mode{640, 480};
    const std::vector<uint8_t> nv12 = cardNv12(mode);
    std::vector<uint8_t> out(640 * 480 * 3);
    const size_t size = encodeJpeg(nv12.data(), mode, {0, 0, 640, 480}, false, 640, 480, 95, {}, out.data(), out.size());
    EXPECT(size > 0, "no JPEG");
    const std::optional<Decoded> image = decode(std::span<const uint8_t>(out.data(), size));
    EXPECT(image.has_value(), "does not decode");
    if (!image) return;
    EXPECT(image->width == 640 && image->height == 480, std::to_string(image->width) + "x" + std::to_string(image->height));
    expectCard(*image, "640x480");
}

TEST(encodeJpegReturnsZeroWhenItDoesNotFit) {
    const Mode mode{640, 480};
    const std::vector<uint8_t> nv12 = cardNv12(mode);
    uint8_t out[1] = {};
    EXPECT(encodeJpeg(nv12.data(), mode, {0, 0, 640, 480}, false, 640, 480, 95, {}, out, sizeof out) == 0, "");
}

TEST(encodeStillCarriesExifAndThumbnail) {
    const Mode mode{1280, 720};
    const std::vector<uint8_t> nv12 = cardNv12(mode);
    JpegSettings settings;
    settings.thumbnailWidth = 160;
    settings.thumbnailHeight = 120;
    settings.orientation = 270;
    std::vector<uint8_t> out(1280 * 720 * 3 / 2);
    const Rect crop = cropFor(mode, 960, 720, modeRect(mode), 1.0f);
    const size_t size = encodeStill(nv12.data(), mode, crop, false, 960, 720, settings, "2026:12:09 14:30:05", out.data(), out.size());
    const std::span<const uint8_t> jpeg(out.data(), size);
    const std::optional<Decoded> image = decode(jpeg);
    EXPECT(image && image->width == 960 && image->height == 720, "main image");
    if (image) expectCard(*image, "960x720");
    const ExifReader exif(app1Of(jpeg));
    EXPECT(exif.valid(), "APP1 Exif does not follow SOI");
    const auto ifd0 = exif.entries(exif.ifd0());
    EXPECT(exif.number(ifd0, 0x0112) == 8u, std::to_string(exif.number(ifd0, 0x0112).value_or(0)));
    const auto ifd1 = exif.entries(exif.nextIfd(exif.ifd0()));
    const std::optional<uint32_t> offset = exif.number(ifd1, 0x0201);
    const std::optional<uint32_t> length = exif.number(ifd1, 0x0202);
    const std::optional<Decoded> thumbnail = decode(exif.bytes(offset.value_or(0), length.value_or(0)));
    EXPECT(thumbnail && thumbnail->width == 160 && thumbnail->height == 120, "thumbnail");
    if (thumbnail) expectCard(*thumbnail, "thumbnail");
}

TEST(encodeStillWithoutThumbnailSize) {
    const Mode mode{640, 480};
    const std::vector<uint8_t> nv12 = cardNv12(mode);
    std::vector<uint8_t> out(640 * 480 * 3 / 2);
    const size_t size = encodeStill(nv12.data(), mode, {0, 0, 640, 480}, false, 320, 240, JpegSettings(), "2026:12:09 14:30:05",
                                    out.data(), out.size());
    const std::span<const uint8_t> jpeg(out.data(), size);
    const std::optional<Decoded> image = decode(jpeg);
    EXPECT(image && image->width == 320 && image->height == 240, "main image");
    const ExifReader exif(app1Of(jpeg));
    EXPECT(exif.valid() && exif.nextIfd(exif.ifd0()) == 0, "IFD1 without a thumbnail");
}
