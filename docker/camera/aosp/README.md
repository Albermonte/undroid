# AOSP inputs

Files copied from AOSP at tag `android-16.0.0_r2`, the tag of
build `BP2A.250605.031.A3` (redroid 16's system), per
[source.android.com's build list](https://source.android.com/docs/setup/reference/build-numbers).
All are unchanged except `../etc/media_profiles_V1_0.xml` (see below).
They are under the Apache License 2.0, except libdrm's `gralloc_handle.h`,
which is MIT, with its license in the file. The files that carry no header
(`graphics-base*.h`, `graphics-sw.h` and the AIDL `.hash` files) have none
upstream either.

Each path below mirrors `<project>/<path>` in AOSP, with two exceptions:

- libhardware's `include/hardware/*.h` are symlinks upstream, to
  `include_all/hardware/*.h`, so their targets are copied in their place.
- The camera feature files from `frameworks/native/data/etc/` go to
  `../etc/` (`docker/camera/etc/`), next to the other files `build.sh`
  installs.

A path ending in `/` is a whole directory, copied with everything under it.
The AIDL directories are the frozen API versions (`aidl_api/<package>/<version>/`)
that `build.sh` generates the NDK backend from: the camera provider V1, and
each version its `Android.bp` imports, directly or through another import.

| Here | AOSP project | Upstream path |
| --- | --- | --- |
| `hardware/libhardware/include/hardware/fb.h` | `platform/hardware/libhardware` | `include_all/hardware/fb.h` |
| `hardware/libhardware/include/hardware/gralloc.h` | `platform/hardware/libhardware` | `include_all/hardware/gralloc.h` |
| `hardware/libhardware/include/hardware/hardware.h` | `platform/hardware/libhardware` | `include_all/hardware/hardware.h` |
| `hardware/interfaces/camera/provider/aidl/aidl_api/android.hardware.camera.provider/1/` | `platform/hardware/interfaces` | `camera/provider/aidl/aidl_api/android.hardware.camera.provider/1/` |
| `hardware/interfaces/camera/device/aidl/aidl_api/android.hardware.camera.device/1/` | `platform/hardware/interfaces` | `camera/device/aidl/aidl_api/android.hardware.camera.device/1/` |
| `hardware/interfaces/camera/common/aidl/aidl_api/android.hardware.camera.common/1/` | `platform/hardware/interfaces` | `camera/common/aidl/aidl_api/android.hardware.camera.common/1/` |
| `hardware/interfaces/camera/metadata/aidl/aidl_api/android.hardware.camera.metadata/1/` | `platform/hardware/interfaces` | `camera/metadata/aidl/aidl_api/android.hardware.camera.metadata/1/` |
| `hardware/interfaces/common/aidl/aidl_api/android.hardware.common/2/` | `platform/hardware/interfaces` | `common/aidl/aidl_api/android.hardware.common/2/` |
| `hardware/interfaces/common/fmq/aidl/aidl_api/android.hardware.common.fmq/1/` | `platform/hardware/interfaces` | `common/fmq/aidl/aidl_api/android.hardware.common.fmq/1/` |
| `hardware/interfaces/graphics/common/aidl/aidl_api/android.hardware.graphics.common/6/` | `platform/hardware/interfaces` | `graphics/common/aidl/aidl_api/android.hardware.graphics.common/6/` |
| `frameworks/native/libs/binder/ndk/include_cpp/` | `platform/frameworks/native` | `libs/binder/ndk/include_cpp/` |
| `frameworks/native/libs/binder/ndk/include_ndk/` | `platform/frameworks/native` | `libs/binder/ndk/include_ndk/` |
| `frameworks/native/libs/binder/ndk/include_platform/` | `platform/frameworks/native` | `libs/binder/ndk/include_platform/` |
| `frameworks/native/libs/nativewindow/include/vndk/hardware_buffer.h` | `platform/frameworks/native` | `libs/nativewindow/include/vndk/hardware_buffer.h` |
| `external/libdrm/android/gralloc_handle.h` | `platform/external/libdrm` | `android/gralloc_handle.h` |
| `../etc/android.hardware.camera.autofocus.xml` | `platform/frameworks/native` | `data/etc/android.hardware.camera.autofocus.xml` |
| `../etc/android.hardware.camera.front.xml` | `platform/frameworks/native` | `data/etc/android.hardware.camera.front.xml` |
| `../etc/media_profiles_V1_0.xml` (changed) | `device/generic/goldfish` | `codecs/media/profiles.xml` |
| `system/media/camera/src/camera_metadata.c` | `platform/system/media` | `camera/src/camera_metadata.c` |
| `system/media/camera/src/camera_metadata_tag_info.c` | `platform/system/media` | `camera/src/camera_metadata_tag_info.c` |
| `system/media/camera/include/system/camera_metadata.h` | `platform/system/media` | `camera/include/system/camera_metadata.h` |
| `system/media/camera/include/system/camera_metadata_tags.h` | `platform/system/media` | `camera/include/system/camera_metadata_tags.h` |
| `system/media/camera/include/system/camera_vendor_tags.h` | `platform/system/media` | `camera/include/system/camera_vendor_tags.h` |
| `system/media/private/camera/include/camera_metadata_hidden.h` | `platform/system/media` | `private/camera/include/camera_metadata_hidden.h` |
| `system/core/libcutils/include/cutils/compiler.h` | `platform/system/core` | `libcutils/include/cutils/compiler.h` |
| `system/core/libcutils/include/cutils/native_handle.h` | `platform/system/core` | `libcutils/include/cutils/native_handle.h` |
| `system/core/libsystem/include/system/graphics.h` | `platform/system/core` | `libsystem/include/system/graphics.h` |
| `system/core/libsystem/include/system/graphics-base.h` | `platform/system/core` | `libsystem/include/system/graphics-base.h` |
| `system/core/libsystem/include/system/graphics-base-v1.0.h` | `platform/system/core` | `libsystem/include/system/graphics-base-v1.0.h` |
| `system/core/libsystem/include/system/graphics-base-v1.1.h` | `platform/system/core` | `libsystem/include/system/graphics-base-v1.1.h` |
| `system/core/libsystem/include/system/graphics-base-v1.2.h` | `platform/system/core` | `libsystem/include/system/graphics-base-v1.2.h` |
| `system/core/libsystem/include/system/graphics-sw.h` | `platform/system/core` | `libsystem/include/system/graphics-sw.h` |

To refresh them, run from this directory. Gitiles serves each file base64
encoded with `?format=TEXT`, and each directory as a gzipped tarball of its
contents with `+archive`:

```sh
T=android-16.0.0_r2
while read -r project src dest; do
	mkdir -p "$(dirname "$dest")"
	curl -fsS "https://android.googlesource.com/platform/$project/+/refs/tags/$T/$src?format=TEXT" | base64 -d > "$dest"
done <<EOF
hardware/libhardware include_all/hardware/fb.h hardware/libhardware/include/hardware/fb.h
hardware/libhardware include_all/hardware/gralloc.h hardware/libhardware/include/hardware/gralloc.h
hardware/libhardware include_all/hardware/hardware.h hardware/libhardware/include/hardware/hardware.h
frameworks/native libs/nativewindow/include/vndk/hardware_buffer.h frameworks/native/libs/nativewindow/include/vndk/hardware_buffer.h
external/libdrm android/gralloc_handle.h external/libdrm/android/gralloc_handle.h
frameworks/native data/etc/android.hardware.camera.autofocus.xml ../etc/android.hardware.camera.autofocus.xml
frameworks/native data/etc/android.hardware.camera.front.xml ../etc/android.hardware.camera.front.xml
system/media camera/src/camera_metadata.c system/media/camera/src/camera_metadata.c
system/media camera/src/camera_metadata_tag_info.c system/media/camera/src/camera_metadata_tag_info.c
system/media camera/include/system/camera_metadata.h system/media/camera/include/system/camera_metadata.h
system/media camera/include/system/camera_metadata_tags.h system/media/camera/include/system/camera_metadata_tags.h
system/media camera/include/system/camera_vendor_tags.h system/media/camera/include/system/camera_vendor_tags.h
system/media private/camera/include/camera_metadata_hidden.h system/media/private/camera/include/camera_metadata_hidden.h
system/core libcutils/include/cutils/compiler.h system/core/libcutils/include/cutils/compiler.h
system/core libcutils/include/cutils/native_handle.h system/core/libcutils/include/cutils/native_handle.h
system/core libsystem/include/system/graphics-base-v1.0.h system/core/libsystem/include/system/graphics-base-v1.0.h
system/core libsystem/include/system/graphics-base-v1.1.h system/core/libsystem/include/system/graphics-base-v1.1.h
system/core libsystem/include/system/graphics-base-v1.2.h system/core/libsystem/include/system/graphics-base-v1.2.h
system/core libsystem/include/system/graphics-base.h system/core/libsystem/include/system/graphics-base.h
system/core libsystem/include/system/graphics-sw.h system/core/libsystem/include/system/graphics-sw.h
system/core libsystem/include/system/graphics.h system/core/libsystem/include/system/graphics.h
EOF
while read -r project src dest; do
	rm -rf "$dest"
	mkdir -p "$dest"
	curl -fsS "https://android.googlesource.com/platform/$project/+archive/refs/tags/$T/$src.tar.gz" | tar -xz -C "$dest"
done <<EOF
hardware/interfaces camera/provider/aidl/aidl_api/android.hardware.camera.provider/1 hardware/interfaces/camera/provider/aidl/aidl_api/android.hardware.camera.provider/1
hardware/interfaces camera/device/aidl/aidl_api/android.hardware.camera.device/1 hardware/interfaces/camera/device/aidl/aidl_api/android.hardware.camera.device/1
hardware/interfaces camera/common/aidl/aidl_api/android.hardware.camera.common/1 hardware/interfaces/camera/common/aidl/aidl_api/android.hardware.camera.common/1
hardware/interfaces camera/metadata/aidl/aidl_api/android.hardware.camera.metadata/1 hardware/interfaces/camera/metadata/aidl/aidl_api/android.hardware.camera.metadata/1
hardware/interfaces common/aidl/aidl_api/android.hardware.common/2 hardware/interfaces/common/aidl/aidl_api/android.hardware.common/2
hardware/interfaces common/fmq/aidl/aidl_api/android.hardware.common.fmq/1 hardware/interfaces/common/fmq/aidl/aidl_api/android.hardware.common.fmq/1
hardware/interfaces graphics/common/aidl/aidl_api/android.hardware.graphics.common/6 hardware/interfaces/graphics/common/aidl/aidl_api/android.hardware.graphics.common/6
frameworks/native libs/binder/ndk/include_cpp frameworks/native/libs/binder/ndk/include_cpp
frameworks/native libs/binder/ndk/include_ndk frameworks/native/libs/binder/ndk/include_ndk
frameworks/native libs/binder/ndk/include_platform frameworks/native/libs/binder/ndk/include_platform
EOF
```

`../etc/media_profiles_V1_0.xml` starts from the goldfish emulator's
`codecs/media/profiles.xml`, which goldfish installs as
`/vendor/etc/media_profiles_V1_0.xml` (`product/generic.mk`). It keeps the
license header, the DTD and the encoder and decoder capabilities, adds a
line saying what changed, and replaces the camcorder profiles: cameras 0
and 1 only, each with `low` and `480p` at 640x480 (512 kbps) and `720p`
and `high` at 1280x720 (1.2 Mbps), H.264 video at 30 fps and AAC audio
(96 kbps, 48 kHz, mono) in MP4. The bit rates are goldfish's. The refresh
above leaves it alone; to compare it with upstream:

```sh
curl -fsS "https://android.googlesource.com/device/generic/goldfish/+/refs/tags/android-16.0.0_r2/codecs/media/profiles.xml?format=TEXT" |
	base64 -d | diff - ../etc/media_profiles_V1_0.xml
```
