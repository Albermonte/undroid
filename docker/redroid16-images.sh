#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Unpack redroid 16 (64-bit only, pinned by digest) into the unkernel-work
# volume and build its partitions in android/redroid16: system.img (the image's
# root without /vendor, plus /ipc for android-init.sh to mount), vendor.img
# (with redroid-scanout, which Alpine runs) and an empty 4 GB data.img.
# rootfs/ and sys-stage/ stay for docker/microg/build.sh. Refuses to
# overwrite: data.img holds Android's state.
#   docker/redroid16-images.sh
set -euo pipefail
IMAGE=redroid/redroid@sha256:7b1e389bd15f37af3bcd06138f5b2ffa7cfba4332bd5ef54c53e99c2f160a15b

D=$(cd "$(dirname "$0")" && pwd)

in_volume() { docker run "$@" --rm -v unkernel-work:/src -v "$D:/d:ro" -w /src/android undroid-kernel-build bash -euo pipefail -c "$SCRIPT"; }

SCRIPT='for f in rootfs sys-stage system.img vendor.img data.img; do
	[ ! -e redroid16/$f ] || { echo "android/redroid16/$f exists" >&2; exit 1; }
done'
in_volume

docker pull --platform linux/arm64 $IMAGE
C=$(docker create --platform linux/arm64 $IMAGE)
trap 'docker rm -f $C >/dev/null' EXIT

SCRIPT='mkdir -p redroid16
mkdir redroid16/rootfs
cd redroid16
tar --xattrs --xattrs-include="*" -x -C rootfs
rsync -aX --exclude=/vendor/* --exclude=/.dockerenv rootfs/ sys-stage/
mkdir -m 0755 sys-stage/ipc
zig cc -target aarch64-linux-musl -static -O2 -s -o rootfs/vendor/bin/redroid-scanout /d/redroid-scanout.c
size_mb() { echo $(( $(du -sm "$1" | cut -f1) * 115 / 100 + 64 )); }
mke2fs -q -t ext4 -O ^has_journal -L system -d sys-stage system.img $(size_mb sys-stage)M
mke2fs -q -t ext4 -O ^has_journal -L vendor -d rootfs/vendor vendor.img $(size_mb rootfs/vendor)M
truncate -s 4G data.img
mkfs.ext4 -q -L data -O ^metadata_csum data.img
ls -lsh system.img vendor.img data.img'
docker export $C | in_volume -i
