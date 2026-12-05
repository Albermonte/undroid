#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Guest side (Alpine, root), in the background for the whole boot: gives a
# debuggable app installed outside the page (adb install, Android Studio's
# Run) the verify compile android-install.sh gives the page's installs.
# Android skips the install-time dexopt of debuggable apps, so ART would
# verify every class at each start. Android rewrites packages.list (a rename)
# once an install commits; each install gets a new /data/app directory.
#   android-verify-watch.sh [ANDROID_ROOT [STATE_DIR]]   (/android, /tmp)
A=${1:-/android}
T=${2:-/tmp}
PIDF=$T/verify-watch.pid
[ -f $PIDF ] && kill -0 "$(cat $PIDF)" 2>/dev/null && exit 0
echo $$ > $PIDF
command -v inotifyd >/dev/null || { echo "verify-watch: no inotifyd"; exit 1; }
SEEN=$T/verify-watch.seen
NOW=$T/verify-watch.now
apps() { ls -d $A/data/app/*/* 2>/dev/null; }
apps > $SEEN
debuggable() { awk -v p="$1" '$1 == p { print $3; exit }' $A/data/system/packages.list 2>/dev/null; }
inotifyd - "$A/data/system:y" | while read -r _ _ name; do
	[ "$name" = packages.list ] || continue
	apps > $NOW
	IPID=$(ps -o pid,args | awk '$2 == "/system/bin/init" && $3 == "second_stage" {print $1; exit}')
	for d in $(grep -vxFf $SEEN $NOW); do
		base=${d##*/}
		# <package>-<random base64url>: the random part may hold '-', a package name never does
		pkg=${base%%-*}
		[ -n "$IPID" ] && [ "$(debuggable "$pkg")" = 1 ] || continue
		s=$(date +%s)
		nsenter -t "$IPID" -m -p -u -r -w /system/bin/cmd package compile -m verify "$pkg" 2>&1 | tail -1
		echo "verify-watch: $pkg verified in $(($(date +%s) - s)) s"
	done
	mv $NOW $SEEN
done
