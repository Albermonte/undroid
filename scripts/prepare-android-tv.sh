#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu

archive=${1:?usage: sh scripts/prepare-android-tv.sh WAYDROID_TV_SYSTEM.zip}
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
run=$root/run
template=$(cd "$root" && node -e 'import("./scripts/images.mjs").then(({ siteInputs }) => console.log(siteInputs(require("fs").readFileSync("web/android.js", "utf8")).tvTemplate))')
for f in tv-system.img "$template"; do
	[ ! -e "$run/$f" ] || { echo "$run/$f already exists" >&2; exit 1; }
done
[ -f "$run/system.img" ] || { echo "$run/system.img (the phone image) is missing" >&2; exit 1; }
mkdir -p "$run"
work=$(mktemp -d "$run/.prepare-tv.XXXXXX")
trap 'rm -rf "$work"' EXIT

python3 - "$archive" "$work/system.img" <<'PY'
import hashlib
import shutil
import sys
import zipfile

with open(sys.argv[1], "rb") as source:
    digest = hashlib.sha256()
    for chunk in iter(lambda: source.read(1024 * 1024), b""):
        digest.update(chunk)
    if digest.hexdigest() != "01ba4d41af924571e1c7633897a34ce62ea0dfe7f6fb40af61e834ddeb706d7d":
        sys.exit("Unexpected Android TV archive SHA-256")
    with zipfile.ZipFile(source) as archive, archive.open("system.img") as image, open(sys.argv[2], "xb") as out:
        shutil.copyfileobj(image, out, length=1024 * 1024)
PY

docker run --rm --privileged -v "$root/docker:/d:ro" -v "$run/system.img:/phone.img:ro" -v "$work:/img" undroid-kernel-build sh -c '
	/d/android-tv-image.sh /img/system.img /phone.img &&
	mke2fs -q -F -t ext4 -b 4096 -O "^metadata_csum,^metadata_csum_seed,^orphan_file" -L data /img/data.img 524288'
node "$root/scripts/make-data-template.mjs" "$work/data.img" "$work/data.kwsparse.gz"
mv "$work/data.kwsparse.gz" "$run/$template"
mv "$work/system.img" "$run/tv-system.img"
