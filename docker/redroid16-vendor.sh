#!/bin/bash
# SPDX-License-Identifier: MIT
set -euo pipefail
[ $# = 2 ] || { echo "usage: docker/redroid16-vendor.sh <stock-vendor.img> <out.img>" >&2; exit 2; }

D=$(cd "$(dirname "$0")" && pwd)
[ -f "$1" ] || { echo "$1: no such image" >&2; exit 1; }
STOCK=$(realpath "$1")
OUT_DIR=$(cd "$(dirname "$2")" && pwd -P)
OUT_NAME=$(basename "$2")
for out in "$OUT_DIR/$OUT_NAME" "$(realpath "$2" 2>/dev/null || true)"; do
	[ "$out" != "$STOCK" ] || { echo "$2: the output must differ from the input" >&2; exit 1; }
done
[ -d "$D/../.build/camera/vendor" ] || { echo ".build/camera/vendor: missing, run docker/camera/build.sh first" >&2; exit 1; }

SCRIPT='. /c/overlay.sh
stage=$(mktemp -d)
debugfs -R "rdump / $stage" /stock.img
camera_overlay "$stage" /camera
size_mb() { echo $(( $(du -sm "$1" | cut -f1) * 115 / 100 + 64 )); }
part=/outdir/.$OUT_NAME.part
rm -f "$part"
mke2fs -q -t ext4 -O ^has_journal -L vendor -d "$stage" "$part" "$(size_mb "$stage")M"
mv "$part" "/outdir/$OUT_NAME"
ls -lsh "/outdir/$OUT_NAME"'

docker run --rm -e OUT_NAME="$OUT_NAME" -v "$STOCK:/stock.img:ro" -v "$OUT_DIR:/outdir" \
	-v "$D/../.build/camera:/camera:ro" -v "$D/camera:/c:ro" undroid-kernel-build bash -euo pipefail -c "$SCRIPT"
