#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu
SDK=/tmp/sdk
AOSP=/c/aosp
HAL=/c/hal
WORK=/tmp/work
mkdir -p $SDK
unzip -q -o /dl/android-ndk-r30-linux.zip -d $SDK
unzip -q -o /dl/build-tools_r37_linux.zip -d $SDK
TOOLCHAIN=$SDK/android-ndk-r30/toolchains/llvm/prebuilt/linux-x86_64
CLANG=$TOOLCHAIN/bin/clang
AIDL=$SDK/android-37.0/aidl
$CLANG --version | head -n 1

METADATA_INC="-I/c/compat-include -I$AOSP/system/media/camera/include -I$AOSP/system/media/private/camera/include -I$AOSP/system/core/libcutils/include -I$AOSP/system/core/libsystem/include"
WARN="-Wall -Wextra -Werror"

GEN=$WORK/aidl
API=$AOSP/hardware/interfaces
COMMON=$API/common/aidl/aidl_api/android.hardware.common/2
FMQ=$API/common/fmq/aidl/aidl_api/android.hardware.common.fmq/1
GRAPHICS=$API/graphics/common/aidl/aidl_api/android.hardware.graphics.common/6
CAMERA_COMMON=$API/camera/common/aidl/aidl_api/android.hardware.camera.common/1
CAMERA_METADATA=$API/camera/metadata/aidl/aidl_api/android.hardware.camera.metadata/1
CAMERA_DEVICE=$API/camera/device/aidl/aidl_api/android.hardware.camera.device/1
CAMERA_PROVIDER=$API/camera/provider/aidl/aidl_api/android.hardware.camera.provider/1

aidl_ndk() {
	dir=$1
	version=$2
	shift 2
	imports=""
	for i in "$@"; do imports="$imports -I$i"; done
	find "$dir" -name '*.aidl' | sort | xargs $AIDL --lang=ndk --structured --stability=vintf \
		--version="$version" --hash="$(tail -n 1 "$dir/.hash")" -I"$dir" $imports -h $GEN/include -o $GEN/src
}

rm -rf $GEN
aidl_ndk $COMMON 2
aidl_ndk $FMQ 1 $COMMON
aidl_ndk $GRAPHICS 6 $COMMON
aidl_ndk $CAMERA_COMMON 1
aidl_ndk $CAMERA_METADATA 1
aidl_ndk $CAMERA_DEVICE 1 $COMMON $FMQ $GRAPHICS $CAMERA_COMMON $CAMERA_METADATA
aidl_ndk $CAMERA_PROVIDER 1 $CAMERA_DEVICE $CAMERA_COMMON $COMMON $FMQ $GRAPHICS $CAMERA_METADATA

JPEG_VERSION=3.1.4.1
JPEG_SRC=$WORK/libjpeg-turbo-$JPEG_VERSION
rm -rf "$JPEG_SRC"
mkdir -p $WORK
tar -xzf /dl/libjpeg-turbo-$JPEG_VERSION.tar.gz -C $WORK

jpeg_build() {
	prefix=$1
	shift
	rm -rf "$prefix"
	cmake -S "$JPEG_SRC" -B "$prefix/build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$prefix" \
		-DCMAKE_INSTALL_LIBDIR=lib -DCMAKE_INSTALL_INCLUDEDIR=include -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
		-DENABLE_SHARED=OFF -DWITH_TURBOJPEG=OFF -DWITH_TOOLS=OFF -DWITH_TESTS=OFF "$@" > "$prefix.cmake.log"
	cmake --build "$prefix/build" > "$prefix.build.log"
	cmake --install "$prefix/build" > /dev/null
}

JPEG_HOST=$WORK/jpeg-host
JPEG_ANDROID=$WORK/jpeg-android
jpeg_build $JPEG_HOST -DWITH_SIMD=OFF
jpeg_build $JPEG_ANDROID -DCMAKE_TOOLCHAIN_FILE=$SDK/android-ndk-r30/build/cmake/android.toolchain.cmake \
	-DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-36 -DREQUIRE_SIMD=ON
grep -E 'SIMD|NEON' $JPEG_ANDROID.cmake.log

BINDER=$AOSP/frameworks/native/libs/binder/ndk
AIDL_INC="-I$BINDER/include_cpp -I$BINDER/include_ndk -I$BINDER/include_platform -I$GEN/include"
HOST_SOURCES="$HAL/Metadata.cpp $HAL/MetadataAidl.cpp $HAL/StaticInfo.cpp $HAL/Modes.cpp $HAL/Fill.cpp $HAL/ThreeA.cpp
	$HAL/Settings.cpp $HAL/Validate.cpp $HAL/Templates.cpp $HAL/Results.cpp $HAL/Jpeg.cpp $HAL/Exif.cpp"

mkdir -p $WORK/host
clang -std=c17 -D_POSIX_C_SOURCE=200809L -O1 $WARN $METADATA_INC -c $AOSP/system/media/camera/src/camera_metadata.c -o $WORK/host/camera_metadata.o
clang++ -std=c++20 -O1 $WARN $AIDL_INC $METADATA_INC -I$JPEG_HOST/include -o $WORK/host/hal-tests \
	$HOST_SOURCES $HAL/tests/*.cpp $WORK/host/camera_metadata.o $JPEG_HOST/lib/libjpeg.a
$WORK/host/hal-tests

cc() { $CLANG --target=aarch64-linux-android36 -std=c23 -O2 $WARN "$@"; }

mkdir -p /out/tools /out/vendor/lib64/hw
cc -I$JPEG_ANDROID/include -o /out/tools/camcheck /c/camcheck/camcheck.c $JPEG_ANDROID/lib/libjpeg.a \
	-lnativewindow -ljnigraphics -lcamera2ndk -lmediandk -lEGL -lGLESv3
cc -shared -fPIC -fvisibility=hidden \
	-I$AOSP/hardware/libhardware/include -I$AOSP/system/core/libsystem/include -I$AOSP/system/core/libcutils/include \
	-o /out/vendor/lib64/hw/gralloc.gbm.so /c/gralloc-shim/gralloc_shim.c -llog -ldl
chmod 644 /out/vendor/lib64/hw/gralloc.gbm.so

DEVICE_LIBS=$WORK/device-libs
mkdir -p $DEVICE_LIBS
for lib in libbinder_ndk liblog libnativewindow; do
	rm -f $DEVICE_LIBS/$lib.so
	debugfs -R "dump /system/lib64/$lib.so $DEVICE_LIBS/$lib.so" /system.img
	[ -s $DEVICE_LIBS/$lib.so ] || { echo "/system/lib64/$lib.so: not in /system.img" >&2; exit 1; }
done

CXX="$CLANG++ --target=aarch64-linux-android36 -std=c++20 -O2 $WARN -D__ANDROID_VENDOR__ -DBINDER_STABILITY_SUPPORT
	$AIDL_INC $METADATA_INC"

find $GEN/src -name '*.cpp' -print0 | xargs -0 -P "$(nproc)" -I {} $CXX -c {} -o {}.o
rm -f $WORK/camera-aidl.a
find $GEN/src -name '*.o' | sort | xargs $TOOLCHAIN/bin/llvm-ar rcs $WORK/camera-aidl.a
$CLANG --target=aarch64-linux-android36 -std=c17 -O2 $WARN $METADATA_INC \
	-c $AOSP/system/media/camera/src/camera_metadata.c -o $WORK/camera_metadata.o

SERVICE=/out/vendor/bin/hw/android.hardware.camera.provider-service.undroid
mkdir -p /out/vendor/bin/hw /out/vendor/etc/init /out/vendor/etc/vintf/manifest /out/vendor/etc/permissions
$CXX -static-libstdc++ -I$AOSP/external/libdrm -I$AOSP/frameworks/native/libs/nativewindow/include -I$JPEG_ANDROID/include \
	-o $SERVICE $HAL/main.cpp $HAL/Provider.cpp $HAL/Device.cpp $HAL/Session.cpp $HAL/V4l2.cpp $HAL/Buffers.cpp $HOST_SOURCES \
	$WORK/camera_metadata.o $WORK/camera-aidl.a $JPEG_ANDROID/lib/libjpeg.a \
	$DEVICE_LIBS/libbinder_ndk.so $DEVICE_LIBS/libnativewindow.so $DEVICE_LIBS/liblog.so
chmod 755 $SERVICE

symbol_check() {
	defined=$WORK/defined-symbols
	: > "$defined"
	for lib in $($TOOLCHAIN/bin/llvm-readelf -d "$1" | sed -n 's/.*Shared library: \[\(.*\)\]/\1/p'); do
		path=$DEVICE_LIBS/$lib
		[ -f "$path" ] || path=$TOOLCHAIN/sysroot/usr/lib/aarch64-linux-android/36/$lib
		[ -f "$path" ] || { echo "$1 needs $lib, which is neither a device library nor in the NDK" >&2; return 1; }
		$TOOLCHAIN/bin/llvm-nm -D --defined-only "$path" | awk '{ sub(/@.*/, "", $3); print $3 }' >> "$defined"
	done
	missing=$($TOOLCHAIN/bin/llvm-nm -D --undefined-only "$1" | awk '$1 == "U" { sub(/@.*/, "", $2); print $2 }' |
		sort -u | grep -vxF -f "$defined" || true)
	[ -z "$missing" ] || { printf '%s: undefined in the libraries it needs:\n%s\n' "$1" "$missing" >&2; return 1; }
	echo "$1: every undefined symbol is in the libraries it needs"
}
symbol_check $SERVICE

install -m 644 $HAL/android.hardware.camera.provider-service.undroid.rc /out/vendor/etc/init/
install -m 644 $HAL/android.hardware.camera.provider-undroid.xml /out/vendor/etc/vintf/manifest/
install -m 644 /c/etc/codec2.undroid.rc /out/vendor/etc/init/
install -m 644 /c/etc/media_profiles_V1_0.xml /out/vendor/etc/
install -m 644 /c/etc/android.hardware.camera.front.xml /c/etc/android.hardware.camera.autofocus.xml /out/vendor/etc/permissions/
