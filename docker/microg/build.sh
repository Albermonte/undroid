#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Build android/redroid16/system-microg.img: redroid 16's system partition
# (sys-stage) with microG GmsCore and Companion as privileged product apps, and
# services.jar patched so the package manager reports Google's certificate for
# com.google.android.gms and com.android.vending only while they are signed
# with microG's own certificate, and so, unless a secure lock screen is set,
# the window manager does not wait 5 s before boot completes for a keyguard
# whose service is not bound yet: SystemUI's keyguard is up only after boot
# here, so that wait always timed out and delayed boot_completed. GsfProxy
# (com.google.android.gsf) is a product app: it hands old C2DM apps'
# registrations to GmsCore. Aurora Store
# (its preload build) is a privileged product app too: with INSTALL_PACKAGES
# and DELETE_PACKAGES it installs and removes apps without asking for each,
# and aurora.rc turns on its "Install unknown apps" after boot unless the
# user has turned it off.
#   docker/redroid16-images.sh && docker/microg/fetch.sh
#   docker build -t undroid-microg-tools -f docker/microg-tools.Dockerfile docker
#   docker run --rm -v unkernel-work:/src -v "$PWD/.build/dl:/dl:ro" \
#     -v "$PWD/docker/microg:/m:ro" undroid-microg-tools sh /m/build.sh
set -eu
R=/src/android/redroid16
W=$R/microg-build
S=$W/stage
GMS=/dl/microg/com.google.android.gms-252432036.apk
VENDING=/dl/microg/com.android.vending-84022636.apk
GSF=/dl/microg/GsfProxy-0.1.0.apk
AURORA=/dl/aurora/AuroraStore-preload-4.8.5.apk
FDROID=/dl/fdroid/org.fdroid.fdroid_2000053.apk
MICROG_SHA256=9bd06727e62796c0130eb6dab39b73157451582cbd138e86c468acc395d14165
GOOGLE_SHA256=f0fd6c5b410f25cb25c3b53346c8972fae30f8ee7411df910480ad6b2d60db83
AURORA_SHA256=4c626157ad02bda3401a7263555f68a79663fc3e13a4d4369a12570941aa280f
FDROID_SHA256=43238d512c1e5eb2d6569f4a3afbf5523418b82e0a3ed1552770abb9a9c9ccab

apktool() { java -jar /dl/apktool/apktool_3.0.3.jar "$@"; }
cert() { keytool -printcert -rfc -jarfile "$1" | awk '/BEGIN CERT/{f=1;next} /END CERT/{exit} f' | base64 -d; }
check() { echo "$2  $1" | sha256sum -c --quiet || { echo "$1: not the expected certificate" >&2; exit 1; }; }
verify() {
	apksigner verify --print-certs "$1" > signers.txt || { echo "$1: signature does not verify" >&2; exit 1; }
	[ "$(grep -c '^Signer #.* certificate SHA-256 digest:' signers.txt)" = 1 ] &&
		grep -qx "Signer #1 certificate SHA-256 digest: $2" signers.txt ||
		{ echo "$1: not signed by $2 alone" >&2; exit 1; }
}
hex() { od -An -v -tx1 "$1" | tr -d ' \n'; }

mkdir -p $W
cd $W

verify $GMS $MICROG_SHA256
verify $VENDING $MICROG_SHA256
verify $GSF $MICROG_SHA256
verify $AURORA $AURORA_SHA256
verify $FDROID $FDROID_SHA256
cert $GMS > microg.der
check microg.der $MICROG_SHA256
apktool d -q -f -s -o gms $GMS
apktool d -q -f --only-manifest -o vending $VENDING
apktool d -q -f --only-manifest -o aurora $AURORA
sed -n 's:.*<string name="fake_signature">\([0-9a-f]*\)</string>.*:\1:p' gms/res/values/strings.xml > google.hex
python3 -c 'import sys; sys.stdout.buffer.write(bytes.fromhex(open(sys.argv[1]).read()))' google.hex > google.der
check google.der $GOOGLE_SHA256

F=$R/sys-stage/system/framework
mkdir -p dex one patched
unzip -q -o $F/services.jar 'classes*.dex' -d dex
dex=$(grep -l 'Lcom/android/server/pm/ComputerEngine;' dex/classes*.dex)
[ "$(echo "$dex" | wc -w)" = 1 ] || { echo "ComputerEngine in: $dex" >&2; exit 1; }
cp $dex one/classes.dex
(cd one && jar cfM0 ../one.jar classes.dex)
apktool d -q -f -r -o smali one.jar
python3 /m/hook.py smali/smali/com/android/server/pm/ComputerEngine.smali
python3 /m/keyguard.py smali/smali/com/android/server/policy/PhoneWindowManager.smali
sed -e "s/@MICROG_CERT@/$(hex microg.der)/" -e "s/@GOOGLE_CERT@/$(tr -d '\n' < google.hex)/" \
	/m/MicrogSpoof.smali.in > smali/smali/com/android/server/pm/MicrogSpoof.smali
apktool b -q -f -o patched.jar smali
unzip -q -o patched.jar classes.dex -d patched
python3 /m/repack.py $F/services.jar services.jar "${dex#dex/}=patched/classes.dex"

apktool d -q -f --only-manifest -o fwres $F/framework-res.apk
python3 /m/privperms.py fwres/AndroidManifest.xml gms/AndroidManifest.xml vending/AndroidManifest.xml > privapp-permissions-microg.xml
python3 /m/privperms.py fwres/AndroidManifest.xml aurora/AndroidManifest.xml > privapp-permissions-aurora.xml

rsync -aX --delete --link-dest=$R/sys-stage \
	--exclude=/system/framework/services.jar \
	--exclude='/system/framework/oat/*/services.*' \
	$R/sys-stage/ $S/
P=$S/system/product
install -D -m 644 services.jar $S/system/framework/services.jar
install -D -m 644 $GMS $P/priv-app/GmsCore/GmsCore.apk
install -D -m 644 $VENDING $P/priv-app/MicrogCompanion/MicrogCompanion.apk
install -D -m 644 $GSF $P/app/GsfProxy/GsfProxy.apk
install -D -m 644 $FDROID $P/app/FDroid/FDroid.apk
mkdir -p $P/app/FDroid/lib/arm64
unzip -q -o -j $FDROID 'lib/arm64-v8a/*.so' -d $P/app/FDroid/lib/arm64
chmod 644 $P/app/FDroid/lib/arm64/*.so
mkdir -p $P/priv-app/GmsCore/lib/arm64
unzip -q -o -j $GMS 'lib/arm64-v8a/*.so' -d $P/priv-app/GmsCore/lib/arm64
chmod 644 $P/priv-app/GmsCore/lib/arm64/*.so
install -D -m 644 $AURORA $P/priv-app/AuroraStore/AuroraStore.apk
mkdir -p $P/priv-app/AuroraStore/lib/arm64
unzip -q -o -j $AURORA 'lib/arm64-v8a/*.so' -d $P/priv-app/AuroraStore/lib/arm64
chmod 644 $P/priv-app/AuroraStore/lib/arm64/*.so
install -D -m 644 privapp-permissions-microg.xml $P/etc/permissions/privapp-permissions-microg.xml
install -D -m 644 privapp-permissions-aurora.xml $P/etc/permissions/privapp-permissions-aurora.xml
install -D -m 644 /m/default-permissions-microg.xml $P/etc/default-permissions/default-permissions-microg.xml
install -D -m 644 /m/default-permissions-aurora.xml $P/etc/default-permissions/default-permissions-aurora.xml
install -D -m 644 /m/aurora.rc $P/etc/init/aurora.rc
install -D -m 755 /m/aurora-install-sources.sh $P/bin/aurora-install-sources.sh
install -D -m 644 /m/sysconfig-microg.xml $P/etc/sysconfig/microg.xml

size=$(( $(du -sm $S | cut -f1) * 115 / 100 + 64 ))
mke2fs -q -F -t ext4 -O ^has_journal -L system -d $S $R/system-microg.img ${size}M
echo "system-microg.img: ${size}M"
