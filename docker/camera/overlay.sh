#!/bin/sh
# SPDX-License-Identifier: MIT

camera_overlay() {
	stage=$1
	camera_out=$2
	hw=$stage/lib64/hw
	[ -d "$camera_out/vendor" ] || { echo "$camera_out/vendor: missing, run docker/camera/build.sh first" >&2; return 1; }
	[ ! -e "$hw/gralloc.gbm_real.so" ] || { echo "$stage: already has the camera overlay" >&2; return 1; }
	mv "$hw/gralloc.gbm.so" "$hw/gralloc.gbm_real.so" &&
		cp -R "$camera_out/vendor/." "$stage/"
}
