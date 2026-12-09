// SPDX-License-Identifier: MIT
#include "Metadata.h"

#include <algorithm>
#include <new>
#include <stdexcept>
#include <string>
#include <utility>

namespace {

constexpr size_t kInitialEntries = 32;
constexpr size_t kInitialDataBytes = 512;

}

Metadata::Metadata(const Metadata& other) : buffer_(other.buffer_ ? clone_camera_metadata(other.buffer_) : nullptr) {
    if (other.buffer_ && !buffer_) throw std::bad_alloc();
}

Metadata::Metadata(Metadata&& other) noexcept : buffer_(std::exchange(other.buffer_, nullptr)) {}

Metadata& Metadata::operator=(Metadata other) noexcept {
    std::swap(buffer_, other.buffer_);
    return *this;
}

Metadata::~Metadata() {
    if (buffer_) free_camera_metadata(buffer_);
}

camera_metadata_ro_entry_t Metadata::find(uint32_t tag) const {
    camera_metadata_ro_entry_t entry{};
    if (buffer_ && find_camera_metadata_ro_entry(buffer_, tag, &entry) == 0) return entry;
    camera_metadata_ro_entry_t missing{};
    missing.tag = tag;
    return missing;
}

bool Metadata::empty() const {
    return !buffer_ || get_camera_metadata_entry_count(buffer_) == 0;
}

void Metadata::merge(const Metadata& newer) {
    if (&newer == this || !newer.buffer_) return;
    for (size_t i = 0; i < get_camera_metadata_entry_count(newer.buffer_); i++) {
        camera_metadata_ro_entry_t entry;
        get_camera_metadata_ro_entry(newer.buffer_, i, &entry);
        setRaw(entry.tag, entry.type, entry.data.u8, entry.count);
    }
}

void Metadata::setRaw(uint32_t tag, int type, const void* data, size_t count) {
    if (get_camera_metadata_tag_type(tag) != type) {
        const char* name = get_camera_metadata_tag_name(tag);
        throw std::invalid_argument(std::string("metadata type mismatch: ") + (name ? name : std::to_string(tag)));
    }
    reserve(1, calculate_camera_metadata_entry_data_size(type, count));
    camera_metadata_entry_t entry;
    const int result = find_camera_metadata_entry(buffer_, tag, &entry) == 0
                           ? update_camera_metadata_entry(buffer_, entry.index, data, count, nullptr)
                           : add_camera_metadata_entry(buffer_, tag, data, count);
    if (result != 0) throw std::bad_alloc();
}

void Metadata::reserve(size_t entries, size_t dataBytes) {
    const size_t usedEntries = buffer_ ? get_camera_metadata_entry_count(buffer_) : 0;
    const size_t usedData = buffer_ ? get_camera_metadata_data_count(buffer_) : 0;
    const size_t entryCapacity = buffer_ ? get_camera_metadata_entry_capacity(buffer_) : 0;
    const size_t dataCapacity = buffer_ ? get_camera_metadata_data_capacity(buffer_) : 0;
    if (buffer_ && usedEntries + entries <= entryCapacity && usedData + dataBytes <= dataCapacity) return;
    camera_metadata_t* grown =
        allocate_camera_metadata(std::max({kInitialEntries, 2 * entryCapacity, usedEntries + entries}),
                                 std::max({kInitialDataBytes, 2 * dataCapacity, usedData + dataBytes}));
    if (!grown) throw std::bad_alloc();
    if (buffer_ && append_camera_metadata(grown, buffer_) != 0) {
        free_camera_metadata(grown);
        throw std::bad_alloc();
    }
    if (buffer_) free_camera_metadata(buffer_);
    buffer_ = grown;
}
