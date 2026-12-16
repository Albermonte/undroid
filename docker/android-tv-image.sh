#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Fit the WayDroid-ATV system image to Undroid: the guest's mount points, a
# key map that makes the keyboard's Enter the remote's centre button, no
# 32-bit userspace, an image shrunk to its files, and a 64-bit mediaserver
# from the phone's system image.
#   android-tv-image.sh system.img phone-system.img
# Loop-mounts, so run privileged (scripts/prepare-android-tv.sh does).
set -euo pipefail

image=${1:?usage: android-tv-image.sh system.img phone-system.img}
phone=${2:?usage: android-tv-image.sh system.img phone-system.img}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
layout=/system/usr/keylayout
remote=$layout/Vendor_6b77_Product_0001.kl

debugfs -R "cat $layout/Generic.kl" "$image" > "$work/generic.kl"
sed -E 's/^(key +28 +)ENTER$/\1DPAD_CENTER/' "$work/generic.kl" > "$work/remote.kl"
grep -Eq '^key +28 +DPAD_CENTER$' "$work/remote.kl"
debugfs -w -f - "$image" <<CMDS
mkdir /ipc
mkdir /metadata
write $work/remote.kl $remote
CMDS
# debugfs can exit zero after a failed command.
for dir in /ipc /metadata; do
	debugfs -R "stat $dir" "$image" | grep -q 'Type: directory'
done
debugfs -R "cat $remote" "$image" > "$work/written.kl"
cmp "$work/remote.kl" "$work/written.kl"

"$(dirname "$0")/android-strip32.sh" "$image"
"$(dirname "$0")/android-tv-media.sh" "$image" "$phone"
