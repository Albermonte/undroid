#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu

archive=${1:?usage: sh scripts/prepare-android-tv.sh WAYDROID_TV_SYSTEM.zip}
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
dest=$root/run/tv
[ ! -e "$dest" ] || { echo "$dest already exists" >&2; exit 1; }
mkdir -p "$root/run"
work=$(mktemp -d "$root/run/.prepare-tv.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/ready"

python3 - "$archive" "$work/ready/system.img" <<'PY'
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

cd "$work"
image=ready/system.img
layout=/system/usr/keylayout
remote=$layout/Vendor_6b77_Product_0001.kl
debugfs -R "cat $layout/Generic.kl" "$image" > generic.kl
sed -E 's/^(key +28 +)ENTER$/\1DPAD_CENTER/' generic.kl > remote.kl
grep -Eq '^key +28 +DPAD_CENTER$' remote.kl
debugfs -w -f - "$image" <<CMDS
mkdir /ipc
mkdir /metadata
write remote.kl $remote
CMDS
# debugfs can exit zero after a failed command.
for dir in /ipc /metadata; do
    debugfs -R "stat $dir" "$image" | grep -q 'Type: directory'
done
debugfs -R "cat $remote" "$image" > written.kl
cmp remote.kl written.kl

mke2fs -q -F -t ext4 -b 4096 -O '^metadata_csum,^metadata_csum_seed,^orphan_file' -L data data.img 524288
node "$root/scripts/make-data-template.mjs" data.img ready/data.kwsparse.gz
python3 -c 'import os, sys; os.rename("ready", sys.argv[1])' "$dest"
