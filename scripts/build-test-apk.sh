#!/bin/sh
set -eu

tools="${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK}/build-tools/36.0.0"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir -p .build
"$tools/aapt2" link -I "$ANDROID_HOME/platforms/android-36/android.jar" \
    --manifest test/fixtures/apk/AndroidManifest.xml -o "$work/unsigned.apk"
keytool -genkeypair -keystore "$work/test.p12" -storepass android -alias test \
    -keyalg RSA -dname "CN=Undroid Test" -validity 1
"$tools/apksigner" sign --ks "$work/test.p12" --ks-pass pass:android \
    --out .build/test.apk "$work/unsigned.apk"
