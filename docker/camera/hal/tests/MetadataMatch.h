// SPDX-License-Identifier: MIT
#pragma once

#include "../Metadata.h"

#include <system/camera_metadata.h>

#include <cstring>
#include <initializer_list>
#include <string>
#include <type_traits>
#include <variant>
#include <vector>

using Rational = camera_metadata_rational_t;
using Values = std::variant<std::vector<uint8_t>, std::vector<int32_t>, std::vector<int64_t>, std::vector<float>,
                            std::vector<Rational>>;

struct Expected {
    uint32_t tag;
    Values values;
};

inline Values u8(std::initializer_list<uint8_t> v) { return std::vector<uint8_t>(v); }
inline Values i32(std::initializer_list<int32_t> v) { return std::vector<int32_t>(v); }
inline Values i64(std::initializer_list<int64_t> v) { return std::vector<int64_t>(v); }
inline Values f32(std::initializer_list<float> v) { return std::vector<float>(v); }
inline Values rational(int32_t numerator, int32_t denominator) { return std::vector<Rational>{{numerator, denominator}}; }

inline std::string tagName(uint32_t tag) {
    const char* section = get_camera_metadata_section_name(tag);
    const char* name = get_camera_metadata_tag_name(tag);
    return std::string(section ? section : "?") + "." + (name ? name : std::to_string(tag));
}

inline std::string describe(const camera_metadata_ro_entry_t& e) {
    std::string s = "{";
    for (size_t i = 0; i < e.count; i++) {
        if (i) s += ",";
        switch (e.type) {
        case TYPE_BYTE: s += std::to_string(e.data.u8[i]); break;
        case TYPE_INT32: s += std::to_string(e.data.i32[i]); break;
        case TYPE_INT64: s += std::to_string(e.data.i64[i]); break;
        case TYPE_FLOAT: s += std::to_string(e.data.f[i]); break;
        case TYPE_DOUBLE: s += std::to_string(e.data.d[i]); break;
        case TYPE_RATIONAL: s += std::to_string(e.data.r[i].numerator) + "/" + std::to_string(e.data.r[i].denominator); break;
        }
    }
    return s + "}";
}

inline std::string mismatch(const Metadata& m, const Expected& want) {
    const camera_metadata_ro_entry_t got = m.find(want.tag);
    if (got.count == 0) return tagName(want.tag) + " missing";
    return std::visit(
        [&](const auto& values) -> std::string {
            using T = typename std::decay_t<decltype(values)>::value_type;
            camera_metadata_ro_entry_t expected{};
            expected.type = static_cast<uint8_t>(kMetadataType<T>);
            expected.count = values.size();
            expected.data.u8 = reinterpret_cast<const uint8_t*>(values.data());
            if (got.type == expected.type && got.count == expected.count &&
                std::memcmp(got.data.u8, values.data(), values.size() * sizeof(T)) == 0)
                return "";
            return tagName(want.tag) + " is " + describe(got) + " (type " + std::to_string(got.type) + "), want " +
                   describe(expected) + " (type " + std::to_string(expected.type) + ")";
        },
        want.values);
}

inline std::vector<int32_t> int32s(const Metadata& m, uint32_t tag) {
    const camera_metadata_ro_entry_t e = m.find(tag);
    return std::vector<int32_t>(e.data.i32, e.data.i32 + (e.type == TYPE_INT32 ? e.count : 0));
}

inline std::vector<uint32_t> tagsOf(const Metadata& m) {
    std::vector<uint32_t> tags;
    for (size_t i = 0; m.get() && i < get_camera_metadata_entry_count(m.get()); i++) {
        camera_metadata_ro_entry_t entry;
        get_camera_metadata_ro_entry(m.get(), i, &entry);
        tags.push_back(entry.tag);
    }
    return tags;
}
