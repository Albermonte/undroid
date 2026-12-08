#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Download what build.sh reads from .build/dl, checked against pinned SHA-256s:
# apktool, microG 0.3.18.252432 (GmsCore and Companion), microG's GsfProxy
# 0.1.0, Aurora Store 4.8.5 (preload build) and F-Droid 2.0.3.
#   docker/microg/fetch.sh
set -eu
cd "$(dirname "$0")/../.."
D=.build/dl
MG=https://github.com/microg/GmsCore/releases/download/v0.3.18.252432
AURORA=https://gitlab.com/-/project/6922885/uploads/ebeaaaed2c6d0ed69140591fbcdda22f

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

get apktool/apktool_3.0.3.jar https://github.com/iBotPeaches/Apktool/releases/download/v3.0.3/apktool_3.0.3.jar \
	dbf930b076c6b9be08d57c449cacefc3bdd6b71ebd59b3066fc0e1f5b14f9423
get microg/com.google.android.gms-252432036.apk $MG/com.google.android.gms-252432036.apk \
	1094fa60ace2367ac52bd08d1bd4f33fa8144ba930e355121b28234b8ebbf382
get microg/com.android.vending-84022636.apk $MG/com.android.vending-84022636.apk \
	3f1bde2f72bca746fbb53b61a32c2a85fcb026f886ee96d6fe9a05de9a6c6d5b
get microg/GsfProxy-0.1.0.apk https://github.com/microg/GsfProxy/releases/download/v0.1.0/GsfProxy.apk \
	86891b174301f06a1c84187b545a0a2a57044c6b768f3e84e865908743349692
get aurora/AuroraStore-preload-4.8.5.apk $AURORA/AuroraStore-preload-4.8.5.apk \
	fb9697d1dd0a82786093d8f8c4c88452852a80afa12ac0ebb03510b0bbb4416c
get fdroid/org.fdroid.fdroid_2000053.apk https://f-droid.org/repo/org.fdroid.fdroid_2000053.apk \
	dac55a0d17b1edf7e7286b48cfbd70c7c52fbb32a00af062c68830a437c47959
