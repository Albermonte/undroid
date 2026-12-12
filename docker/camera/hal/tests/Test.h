// SPDX-License-Identifier: MIT
#pragma once

#include <string>

struct TestRegistrar {
    TestRegistrar(const char* name, void (*run)());
};

void fail(const char* file, int line, const std::string& message);

#define TEST(name)                                                \
    static void name();                                           \
    static const TestRegistrar name##Registrar(#name, name);      \
    static void name()

#define EXPECT(condition, message) ((condition) ? void() : fail(__FILE__, __LINE__, std::string(#condition ": ") + (message)))
