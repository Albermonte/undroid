// SPDX-License-Identifier: MIT
#pragma once

#ifdef __ANDROID__
#include <android/log.h>

#define ALOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)
#define ALOGW(...) __android_log_print(ANDROID_LOG_WARN, LOG_TAG, __VA_ARGS__)
#define ALOGD(...) __android_log_print(ANDROID_LOG_DEBUG, LOG_TAG, __VA_ARGS__)
#define android_errorWriteLog(tag, subTag) \
    __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, "errorWriteLog 0x%x %s", (unsigned)(tag), (subTag))
#else
#include <stddef.h>
#include <stdio.h>

#define ALOGE(...) (fprintf(stderr, "E %s: ", LOG_TAG), fprintf(stderr, __VA_ARGS__), fputc('\n', stderr))
#define android_errorWriteLog(tag, subTag) \
    fprintf(stderr, "E %s: errorWriteLog 0x%x %s\n", LOG_TAG, (unsigned)(tag), (subTag))
#endif
