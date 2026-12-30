# Notice

## Credits

- [Undroid](https://github.com/PycKamil/undroid) by [@KamilPyc](https://x.com/KamilPyc): the page, the guest scripts, the Worker and its network relay, kernel patches 0001 to 0010, the unkernel patches, and the Android 13 setup in [docker/README.md](docker/README.md). This project began as a copy of it at commit `af35b0a`.
- [unkernel](https://github.com/pithings/unkernel) by [@_pi0_](https://x.com/_pi0_): the Linux kernel compiled to WebAssembly, its AArch64 emulator and the browser SDK, including virglrenderer for the GPU. The build changes how its `virgl.mjs`, which is GPL-2.0-or-later, numbers GL objects ([scripts/gl-handles.mjs](scripts/gl-handles.mjs)).
- [wland](https://github.com/pithings/wland): Wayland frames in the page.
- [redroid](https://github.com/remote-android/redroid-doc): the Android 16 system and vendor images, built from [AOSP](https://source.android.com/). `redroid-scanout` speaks the stream protocol of redroid's composer.
- [microG](https://microg.org/) ([GmsCore](https://github.com/microg/GmsCore)): GmsCore and Companion, in place of Google Play services.
- The system image includes F-Droid 2.0.3, licensed under GPL-3.0-or-later. [Corresponding source](https://f-droid.org/repo/org.fdroid.fdroid_2000053_src.tar.gz)
- [Apktool](https://apktool.org/): takes services.jar apart and puts it back together for the patches.
- [AOSP](https://source.android.com/) (`android-16.0.0_r2`): for the camera, the camera HAL interfaces, the binder NDK headers, libcamera_metadata, and the other headers the HAL and the gralloc shim build against, copied under `docker/camera/aosp/`, the camera feature files in `docker/camera/etc/`, and `docker/camera/etc/media_profiles_V1_0.xml`, changed from the goldfish emulator's media profiles.
- [libjpeg-turbo](https://libjpeg-turbo.org/) 3.1.4.1: the camera's JPEG encoder, linked statically into the camera HAL and `camcheck`. This software is based in part on the work of the Independent JPEG Group.
- [libdrm](https://gitlab.freedesktop.org/mesa/drm): `android/gralloc_handle.h`, the buffer handle layout of redroid's gralloc, from AOSP's `external/libdrm`, copied under `docker/camera/aosp/external/libdrm/`.
- The [Android common kernel](https://android.googlesource.com/kernel/common/): xt_quota2 (patch 0006) and the memfd ashmem shim (patch 0012).
- The [Linux kernel](https://kernel.org/), which the patches under `patches/kernel/` change.
- [Alpine Linux](https://alpinelinux.org/): the userland that starts Android's init.
- [Manrope](https://github.com/googlefonts/manrope) and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono): the page's fonts.
- The [Wisp protocol](https://github.com/MercuryWorkshop/wisp-protocol) by Mercury Workshop: how the relay carries the guest's TCP connections.
- [LineageOS](https://lineageos.org/) and [Waydroid](https://waydro.id/): the images behind the Android 13 setup this started from.
- [WayDroid-ATV](https://sourceforge.net/projects/waydroid-atv/): the TV page's system image, the LineageOS 23.2 VANILLA build of 2026-03-15 for ARM64. [LineageOS source](https://github.com/LineageOS). `scripts/prepare-android-tv.sh` adds two mount points and a remote key map, removes the 32-bit files, and adds the phone image's 64-bit `mediaserver` and `libresourcemanagerservice.so` from AOSP with a stub `libmediaplayerservice.so`.
- The TV build adds Just (Video) Player, Flicky and BlocksTV from F-Droid. [Versions, licenses and source archives](web/tv-apps.txt)

## Licenses

This project is MIT, as in [LICENSE](LICENSE), which keeps Undroid's copyright notice. A file whose `SPDX-License-Identifier` line names another license is under that one instead. The guest scripts and build helpers in `docker/` marked GPL-2.0-or-later are under the GNU GPL, version 2 or later ([LICENSES/GPL-2.0.txt](LICENSES/GPL-2.0.txt)).

The AOSP files under `docker/camera/aosp/`, and the camera feature files and `media_profiles_V1_0.xml` in `docker/camera/etc/`, are under the Apache License 2.0 ([LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt)), except libdrm's `docker/camera/aosp/external/libdrm/android/gralloc_handle.h`, which is MIT, with its license in the file. libjpeg-turbo is under the IJG License, the Modified (3-clause) BSD License and the zlib License. The HAL and `camcheck` use only its libjpeg API, which the IJG License covers.

The fonts in `web/fonts/` (Manrope and JetBrains Mono) are under the SIL Open Font License 1.1, and their license files are in the same folder.

The patches under `patches/kernel/` change the Linux kernel, which is GPL-2.0-only. [unkernel](https://github.com/pithings/unkernel)'s SDK is MIT, its other code and its GL renderer (`virgl.mjs` and `virgl.wasm`) are GPL-2.0-or-later, and the Linux kernel in it is GPL-2.0-only. [wland](https://github.com/pithings/wland) is MPL-2.0 AND MIT. redroid, microG and the packages inside the images keep their own licenses.
