// SPDX-License-Identifier: MIT
#include "Test.h"

#include <cstdio>
#include <exception>
#include <utility>
#include <vector>

namespace {

std::vector<std::pair<const char*, void (*)()>>& registry() {
    static std::vector<std::pair<const char*, void (*)()>> tests;
    return tests;
}

int failures = 0;

}

TestRegistrar::TestRegistrar(const char* name, void (*run)()) {
    registry().emplace_back(name, run);
}

void fail(const char* file, int line, const std::string& message) {
    std::fprintf(stderr, "%s:%d: %s\n", file, line, message.c_str());
    failures++;
}

int main() {
    int failed = 0;
    for (const auto& [name, run] : registry()) {
        const int before = failures;
        try {
            run();
        } catch (const std::exception& e) {
            fail(name, 0, std::string("threw ") + e.what());
        }
        const bool ok = failures == before;
        std::printf("%s %s\n", ok ? "PASS" : "FAIL", name);
        failed += ok ? 0 : 1;
    }
    std::printf("%zu tests, %d failed\n", registry().size(), failed);
    return failed == 0 ? 0 : 1;
}
