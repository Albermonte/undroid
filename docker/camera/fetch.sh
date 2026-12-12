#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu
cd "$(dirname "$0")/../.."
D=.build/dl/camera
SDK=https://dl.google.com/android/repository

get() {
	f=$D/$1
	mkdir -p "$(dirname "$f")"
	if [ ! -f "$f" ]; then
		curl -fL --retry 3 -o "$f.part" "$2"
		mv "$f.part" "$f"
	fi
	h=$( (sha256sum "$f" 2>/dev/null || shasum -a 256 "$f") | cut -d' ' -f1)
	[ "$h" = "$3" ] || { echo "$f: SHA-256 $h, expected $3" >&2; exit 1; }
	echo "$f: ok"
}

get android-ndk-r30-linux.zip $SDK/android-ndk-r30-linux.zip \
	753611f410d002cfcd3f3dc2ef49aad532089d3180b436c060a90bf0fcb64df2
get build-tools_r37_linux.zip $SDK/build-tools_r37_linux.zip \
	01af179347cbcd9c208b7f8171f7b21f6dd1d2f85bcd15e88caa51d5d7b86060
get libjpeg-turbo-3.1.4.1.tar.gz https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/3.1.4.1/libjpeg-turbo-3.1.4.1.tar.gz \
	ecae8008e2cc9ade2f2c1bb9d5e6d4fb73e7c433866a056bd82980741571a022
