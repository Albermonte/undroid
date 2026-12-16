#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Give the TV image a 64-bit mediaserver. WayDroid-ATV's is 32-bit
# (android-strip32.sh drops it), and without its media.resource_manager every
# MediaCodec client (ExoPlayer, VLC) waits forever. redroid 16's phone build
# supplies the binary and libresourcemanagerservice, whose interfaces LineageOS
# leaves as AOSP has them. Its libmediaplayerservice does not fit: LineageOS
# adds IMediaPlayerService::makeHDCP mid-interface, which shifts every later
# transaction. A stub with a no-op MediaPlayerService::instantiate() takes its
# place, so media.player stays unregistered, as it was.
#   android-tv-media.sh tv-system.img phone-system.img
set -euo pipefail

image=${1:?usage: android-tv-media.sh tv-system.img phone-system.img}
phone=${2:?usage: android-tv-media.sh tv-system.img phone-system.img}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

debugfs -R "dump /system/bin/mediaserver $work/mediaserver" "$phone"
debugfs -R "dump /system/lib64/libresourcemanagerservice.so $work/libresourcemanagerservice.so" "$phone"
(cd "$work" && sha256sum -c) <<SUMS
f41158b43200a82908d458ecdb050a1454ac2490210681755f3e248b0e5cbafa  mediaserver
cbd0b339b9bb2e294f82f755157e8891d3b683ec95bdfbc364ed561918f1acf2  libresourcemanagerservice.so
SUMS

clang --target=aarch64-linux-android34 -O2 -Wall -Werror -fPIC -shared -nostdlib -fuse-ld=lld \
	-Wl,-soname,libmediaplayerservice.so -Wl,-z,now \
	-o "$work/libmediaplayerservice.so" "$(dirname "$0")/mediaplayerservice-stub.c"

printf '%s\0' u:object_r:mediaserver_exec:s0 > "$work/exec.label"
printf '%s\0' u:object_r:system_lib_file:s0 > "$work/lib.label"
# path, local file, label, mode, gid
files=(
	"/system/bin/mediaserver mediaserver exec 755 2000"
	"/system/lib64/libresourcemanagerservice.so libresourcemanagerservice.so lib 644 0"
	"/system/lib64/libmediaplayerservice.so libmediaplayerservice.so lib 644 0"
)
for f in "${files[@]}"; do
	read -r path src label mode gid <<<"$f"
	debugfs -w -f - "$image" >/dev/null <<CMDS
write $work/$src $path
ea_set -f $work/$label.label $path security.selinux
sif $path mode 0100$mode
sif $path uid 0
sif $path gid $gid
CMDS
done
# debugfs can exit zero after a failed command.
for f in "${files[@]}"; do
	read -r path src label mode gid <<<"$f"
	debugfs -R "dump $path $work/written" "$image"
	cmp "$work/$src" "$work/written"
	debugfs -R "ea_get -V $path security.selinux" "$image" | head -c -1 | cmp - "$work/$label.label"
	debugfs -R "stat $path" "$image" > "$work/stat"
	grep -Eq "Mode: +0$mode " "$work/stat"
	grep -Eq "User: +0 +Group: +$gid " "$work/stat"
done
