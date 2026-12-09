// SPDX-License-Identifier: MIT
#pragma once

#include "Metadata.h"
#include "Modes.h"
#include "ThreeA.h"

#include <cstdint>

Metadata buildResult(const Metadata& settings, const ThreeAState& threeA, int64_t timestampNs, Rect cropActiveArray);
