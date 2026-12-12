// SPDX-License-Identifier: MIT
#include "../Metadata.h"
#include "MetadataMatch.h"
#include "Test.h"

#include <aidl/android/hardware/camera/device/CameraMetadata.h>

#include <string>
#include <vector>

using aidl::android::hardware::camera::device::CameraMetadata;

namespace {

void putI32(Metadata& m, uint32_t tag, std::vector<int32_t> values) { m.set(tag, std::span<const int32_t>(values)); }

void putU8(Metadata& m, uint32_t tag, uint8_t value) { m.set(tag, std::span<const uint8_t>(&value, 1)); }

bool valid(const Metadata& m) {
    const size_t size = get_camera_metadata_size(m.get());
    return validate_camera_metadata_structure(m.get(), &size) == 0;
}

}

TEST(growthKeepsEveryEntry) {
    Metadata m;
    std::vector<uint32_t> tags;
    for (uint32_t tag = ANDROID_CONTROL_START; tag < ANDROID_CONTROL_END; tag++)
        if (get_camera_metadata_tag_type(tag) == TYPE_INT32) tags.push_back(tag);
    for (uint32_t tag = ANDROID_CONTROL_START; tag < ANDROID_CONTROL_END; tag++)
        if (get_camera_metadata_tag_type(tag) == TYPE_BYTE) tags.push_back(tag);
    EXPECT(tags.size() > 32, std::to_string(tags.size()));
    std::vector<int32_t> big(400);
    for (size_t i = 0; i < big.size(); i++) big[i] = static_cast<int32_t>(i * 7);
    putI32(m, ANDROID_SCALER_AVAILABLE_STREAM_CONFIGURATIONS, big);
    for (size_t i = 0; i < tags.size(); i++) {
        if (get_camera_metadata_tag_type(tags[i]) == TYPE_INT32)
            putI32(m, tags[i], {static_cast<int32_t>(i), static_cast<int32_t>(i + 1000)});
        else
            putU8(m, tags[i], static_cast<uint8_t>(i));
    }
    EXPECT(valid(m), "");
    EXPECT(tagsOf(m).size() == tags.size() + 1, std::to_string(tagsOf(m).size()));
    EXPECT(int32s(m, ANDROID_SCALER_AVAILABLE_STREAM_CONFIGURATIONS) == big, "big entry changed");
    for (size_t i = 0; i < tags.size(); i++) {
        const camera_metadata_ro_entry_t e = m.find(tags[i]);
        const bool kept = e.type == TYPE_INT32 ? e.count == 2 && e.data.i32[0] == static_cast<int32_t>(i) &&
                                                     e.data.i32[1] == static_cast<int32_t>(i + 1000)
                                               : e.count == 1 && e.data.u8[0] == static_cast<uint8_t>(i);
        EXPECT(kept, tagName(tags[i]) + " is " + describe(e));
    }
}

TEST(updateResizesAnEntry) {
    Metadata m;
    putI32(m, ANDROID_SCALER_CROP_REGION, {1, 2, 3, 4});
    putI32(m, ANDROID_CONTROL_AE_TARGET_FPS_RANGE, {15, 30});
    putI32(m, ANDROID_SCALER_AVAILABLE_STREAM_CONFIGURATIONS, std::vector<int32_t>(300, 5));
    putI32(m, ANDROID_SCALER_CROP_REGION, {9, 8, 7, 6});
    EXPECT(valid(m), "");
    EXPECT((int32s(m, ANDROID_SCALER_CROP_REGION) == std::vector<int32_t>{9, 8, 7, 6}), "");
    EXPECT((int32s(m, ANDROID_CONTROL_AE_TARGET_FPS_RANGE) == std::vector<int32_t>{15, 30}), "");
}

TEST(copiesAreIndependent) {
    Metadata a;
    putI32(a, ANDROID_SCALER_CROP_REGION, {1, 2, 3, 4});
    Metadata b(a);
    Metadata c;
    c = a;
    putI32(a, ANDROID_SCALER_CROP_REGION, {5, 6, 7, 8});
    putU8(a, ANDROID_CONTROL_MODE, ANDROID_CONTROL_MODE_OFF);
    EXPECT((int32s(b, ANDROID_SCALER_CROP_REGION) == std::vector<int32_t>{1, 2, 3, 4}), "copy constructor");
    EXPECT((int32s(c, ANDROID_SCALER_CROP_REGION) == std::vector<int32_t>{1, 2, 3, 4}), "copy assignment");
    EXPECT(b.find(ANDROID_CONTROL_MODE).count == 0 && c.find(ANDROID_CONTROL_MODE).count == 0, "");
    const Metadata none;
    EXPECT(Metadata(none).empty(), "copy of an empty Metadata");
}

TEST(mergeReplacesAndAdds) {
    Metadata older;
    putI32(older, ANDROID_SCALER_CROP_REGION, {1, 2, 3, 4});
    putU8(older, ANDROID_CONTROL_MODE, ANDROID_CONTROL_MODE_AUTO);
    Metadata newer;
    putU8(newer, ANDROID_CONTROL_MODE, ANDROID_CONTROL_MODE_OFF);
    putI32(newer, ANDROID_CONTROL_AE_TARGET_FPS_RANGE, {30, 30});
    older.merge(newer);
    EXPECT(valid(older), "");
    EXPECT((int32s(older, ANDROID_SCALER_CROP_REGION) == std::vector<int32_t>{1, 2, 3, 4}), "kept");
    EXPECT(older.find(ANDROID_CONTROL_MODE).data.u8[0] == ANDROID_CONTROL_MODE_OFF, "replaced");
    EXPECT((int32s(older, ANDROID_CONTROL_AE_TARGET_FPS_RANGE) == std::vector<int32_t>{30, 30}), "added");
    EXPECT(newer.find(ANDROID_SCALER_CROP_REGION).count == 0, "newer unchanged");
}

TEST(fromAidlRoundTrips) {
    Metadata m;
    putI32(m, ANDROID_SCALER_CROP_REGION, {1, 2, 3, 4});
    const std::optional<Metadata> back = Metadata::fromAidl(m.toAidl());
    EXPECT(back.has_value(), "");
    EXPECT(back && (int32s(*back, ANDROID_SCALER_CROP_REGION) == std::vector<int32_t>{1, 2, 3, 4}), "");
    const std::optional<Metadata> empty = Metadata::fromAidl(CameraMetadata());
    EXPECT(empty.has_value() && empty->empty(), "empty input is an empty Metadata");
}

TEST(fromAidlRejectsACorruptBuffer) {
    Metadata m;
    putI32(m, ANDROID_SCALER_CROP_REGION, {1, 2, 3, 4});
    CameraMetadata truncated = m.toAidl();
    truncated.metadata.resize(truncated.metadata.size() / 2);
    EXPECT(!Metadata::fromAidl(truncated).has_value(), "truncated");
    CameraMetadata garbage;
    garbage.metadata.assign(64, 0xab);
    EXPECT(!Metadata::fromAidl(garbage).has_value(), "garbage");
}
