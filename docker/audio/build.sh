#!/bin/sh
# SPDX-License-Identifier: MIT
# Android's primary audio HAL (audio_hw.c) as docker/audio.primary.undroid.so.gz,
# which android-init.sh mounts over redroid's, and the sound test's tone
# player (tone.c) as test/e2e/fixtures/android-tone. Needs the Android NDK;
# the AOSP headers of the legacy HAL (android-16.0.0_r1) are fetched, pinned.
#   ANDROID_NDK=~/Library/Android/sdk/ndk/30.0.16248370 docker/audio/build.sh
set -eu
cd "$(dirname "$0")/../.."
: "${ANDROID_NDK:?set ANDROID_NDK to the NDK (r30)}"
CLANG=$(echo "$ANDROID_NDK"/toolchains/llvm/prebuilt/*/bin/clang)
[ -x "$CLANG" ] || { echo "no clang in $ANDROID_NDK" >&2; exit 1; }
INC=.build/audio/include
TAG=android-16.0.0_r1

sha256() { (sha256sum "$1" 2>/dev/null || shasum -a 256 "$1") | cut -d' ' -f1; }

get() {
	project=$1 remote=$2 local=$3 sha=$4
	f=$INC/$local
	if [ -f "$f" ] && [ "$(sha256 "$f")" = "$sha" ]; then return; fi
	mkdir -p "$(dirname "$f")"
	curl -fsSL --retry 3 -o "$f.b64" "https://android.googlesource.com/$project/+/refs/tags/$TAG/$remote?format=TEXT"
	base64 -d < "$f.b64" > "$f.part"
	rm -f "$f.b64"
	h=$(sha256 "$f.part")
	[ "$h" = "$sha" ] || { echo "$f: SHA-256 $h, expected $sha" >&2; exit 1; }
	mv "$f.part" "$f"
}

LH=platform/hardware/libhardware
SM=platform/system/media
SC=platform/system/core
get $LH include_all/hardware/audio.h hardware/audio.h 8f9245d34b8c441e590342cd57f012b6a45eab2e0b2aa18488a14f03d9003ba9
get $LH include_all/hardware/audio_effect.h hardware/audio_effect.h 35465295c44521ee7e548bb73c4980d0641d670651328f2002b56b5f5f5d1e81
get $LH include_all/hardware/hardware.h hardware/hardware.h 05cc2f0108d6c87e36384380559943d34acd104e3c2ade9aeba4415cfb23aee8
get $SM audio/include/system/audio.h system/audio.h e0aacbcd87e43ef604b3a828a7cbc415cd3de8ae3c4b15e49a6e576badb4cac9
get $SM audio/include/system/audio-base-utils.h system/audio-base-utils.h ad281b938ece3c60b161ef53a2de9bd6be5672336ebab87777450ccc91058bdf
get $SM audio/include/system/audio-base.h system/audio-base.h b69115e8a38b11830937016d5b5feb15dc5d4745409545a50f1b17015a4de379
get $SM audio/include/system/audio-hal-enums.h system/audio-hal-enums.h b112ccb00c3df58d257bfdf3e141e92d2e7bcc1d6ee22e464f8b9b6587288e9e
get $SM audio/include/system/audio_common-base.h system/audio_common-base.h 42cf7549b19fe820aeea1428403910a8e0e586bc542c3e3c5b756f98a9288aab
get $SM audio/include/system/audio_effect.h system/audio_effect.h 4279ef33d0d0cc29f38c78ef4bc41affd1d0937f6f7d2de56ddc367c549fae01
get $SM audio/include/system/audio_effect-base.h system/audio_effect-base.h 0dc8d6260e9cad4e2b26a06806a5b38732ad45bcf5963aa7d80359ea9dd9702e
get $SC libcutils/include/cutils/bitops.h cutils/bitops.h 98cc23dc740cf827c27804f3f221abe7842c5c157cbb5f7a579294fe0c1b9dcd
get $SC libcutils/include/cutils/native_handle.h cutils/native_handle.h af0277ffd3756c4c1047071742c362ef1b3f036552eefad98980266fc4660e9c
get $SC libsystem/include/system/graphics.h system/graphics.h 3ad78e6b394e080fb034e1ae4ff6f893e2ecf6c093235990b3d9e8d0daf8250d
get $SC libsystem/include/system/graphics-base.h system/graphics-base.h 58dadf516c74c48ebf0ca652f5eb5fb15a0f432fe7b4d18888bf36b42444fa4a
get $SC libsystem/include/system/graphics-base-v1.0.h system/graphics-base-v1.0.h 1950723d8660b2c00cf5685f51031e79af0814ad4c00b94ef48caf4af3646d1f
get $SC libsystem/include/system/graphics-base-v1.1.h system/graphics-base-v1.1.h 8e22bfdc66a7ec548e972238b53e827574303ea3c066a7cd4e9708159b5b6d39
get $SC libsystem/include/system/graphics-base-v1.2.h system/graphics-base-v1.2.h 37cc94dc65e7cd6cf370332c7c580a831f53b3a8e80b701a6c5777caf54e3b4f
get $SC libsystem/include/system/graphics-sw.h system/graphics-sw.h 957e089937f69aee425c4a2de7995ab42bfbee606567963af625fa429e7f5497

cc() { "$CLANG" --target=aarch64-linux-android34 -std=c23 -O2 -Wall -Wextra -Werror "$@"; }
OUT=.build/audio
cc -shared -fPIC -fvisibility=hidden -I$INC -o $OUT/audio.primary.so docker/audio/audio_hw.c -llog
gzip -9 -n -c $OUT/audio.primary.so > docker/audio.primary.undroid.so.gz
mkdir -p test/e2e/fixtures
cc -s -o test/e2e/fixtures/android-tone docker/audio/tone.c -laaudio -lm
ls -l docker/audio.primary.undroid.so.gz test/e2e/fixtures/android-tone
