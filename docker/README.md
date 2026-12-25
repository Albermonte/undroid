# Android on unkernel: build and bring-up

## Build the Android kernel

The page boots an Android SMP kernel built with Undroid's patches. To run
the published build, use the command in the [README](../README.md#run-it).
To rebuild it, start from the Undroid repo root with Node 24.2 or newer, pnpm and an
arm64 Docker builder.
Use a fresh source directory and a fresh Docker volume for each release.
The Linux kernel source needs a case-sensitive filesystem.

The image pins Zig, Node and the apt.llvm.org signing key by SHA-256. To bump
Zig or Node, take the new checksum from `ziglang.org/download/index.json` or
`nodejs.org/dist/vX/SHASUMS256.txt`. To bump the key, check its fingerprint
(6084 F3CF 814B 57C1 CF12 EFD5 15CF 4D18 AF4F 7421), then hash the file.

```sh
pnpm install --frozen-lockfile
version=$(node -p "require('./package.json').dependencies.unkernel")
src="$PWD/.build/unkernel-$version"
volume="undroid-kernel-$version"
git clone --depth 1 --branch "v$version" https://github.com/pithings/unkernel.git "$src"
docker build -f docker/kernel-build.Dockerfile -t undroid-kernel-build docker
docker volume create "$volume"
mkdir -p run

docker run --rm -v "$src:/upstream:ro" -v "$volume:/src" \
  -v "$PWD/patches:/patches:ro" -v "$PWD/run:/out" undroid-kernel-build bash -ec '
    rsync -a /upstream/ /src/
    git apply /patches/unkernel/*.patch
    kernel/build.sh android-prepare
    git -C vendor/src/linux-wasm-kernel -c user.name=undroid -c user.email=undroid@localhost \
      am /patches/kernel/*.patch
    kernel/build.sh android-smp
    cp vendor/build/kernel-android-smp/vmlinux32.wasm /out/kernel.wasm
  '

# Use the release initramfs paired with the installed SDK.
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const wasm = await WebAssembly.compile(readFileSync("node_modules/unkernel/dist/unkernel.wasm"));
const [initrd] = WebAssembly.Module.customSections(wasm, "unkernel.initrd");
writeFileSync("run/base.cpio", new Uint8Array(initrd));
JS
pnpm run fetch-alpine
```

The build also supports `kernel/build.sh android` for a single-CPU kernel.
Android 16 uses the SMP variant for its cpuset controller.

The patches:

- `patches/unkernel/0001`: kwemu top-byte-ignore (bionic tags heap pointers;
  only the TLB-miss path changes, so untagged code runs as before).
- `patches/unkernel/0002`: prepare the Linux tree and build the Android UP and SMP variants.
- `patches/kernel/0001-0003` (both kernels): a park point for kauditd, the
  tagged-address ABI, `mmap_rnd_compat_bits` and efficient unaligned access.
- `patches/kernel/0004`: the `selinux_permissive` boot parameter (writes to
  `/sys/fs/selinux/enforce` succeed and change nothing).
- `patches/kernel/0005`: `kw_android.config`: binder/binderfs, eBPF, SELinux
  (default LSM), audit, cgroup controllers, `ANON_VMA_NAME`, IPv6 with policy
  routing, netfilter (legacy iptables and ip6tables tables, the matches and
  targets netd uses, XFRM for `-m policy`), socket destroy, tc with BPF.

No new wasm imports in either kernel.

## Android 13 images

The Android 13 graphics work put hwcomposer.unkernel, our composer module,
in the vendor image, and its source is not in this repo. Graphics (step 4)
and the Waydroid images below record that work; they cannot be rebuilt
from here.

- System: the arm64 GSI, `system.img` from
  `aosp_arm64-exp-TQ3A.230805.001.A3-10454027-66e107ed.zip` (sha256
  `66e107edaf84b74ba1572be9a4216bf7ae45b3b7f0b516ba2b7aa365ba763905`, from
  developer.android.com/topic/generic-system-image/releases).
- Vendor: the vendor partition of the AOSP emulator image
  `arm64-v8a-33_r02.zip` (sha1 `69883e92b77f8705af135ee86e1d87589f8f113e`,
  dl.google.com/android/repository/sys-img/android/): same VNDK 33, software
  HALs (KeyMint, gatekeeper, health, power, ...), a device manifest and a
  vendor SELinux policy. Extract the GPT partition named `vendor` as
  `emu-vendor.img`, then `android-vendor.sh emu-vendor.img vendor.img` edits
  it with debugfs (keeping SELinux labels): `ro.zygote=zygote64` (kwemu runs
  AArch64 only), `ro.apex.updatable=false` (the GSI's flattened APEXes),
  `ro.crypto.state=unencrypted`, an empty `fstab.ranchu`, and
  `/etc/init/unkernel.rc`, which disables what cannot run yet (surfaceflinger
  and the composer: no OpenGL ES driver; the emulator HALs that need its
  virtual devices) so their deaths do not restart zygote.

Both go in the volume as `android/system.img` and `android/vendor.img`.

## Boot

```sh
docker run --rm -v unkernel-work:/src -v "$PWD/distros:/distros:ro" -v "$PWD/docker:/host:ro" \
  undroid-kernel-build node js/cli.ts --kernel vendor/build/kernel-android/vmlinux32.wasm \
  --distro /distros/alpine-2b4d5ce3a4eaec57.erofs \
  --disk android/system.img:ro --disk android/vendor.img:ro \
  --append "printk.devkmsg=on log_buf_len=16M selinux_permissive androidboot.hardware=ranchu" \
  --mount /host:/mnt/host:ro --user root --mem 2048 --no-net --timeout 600 \
  --input 'sleep 1; /mnt/host/android-init.sh 240; /mnt/host/android-status.sh; poweroff\n'
```

The guest is Alpine. `android-init.sh` assembles the Android root (system.img,
vendor.img, `/dev`, binderfs, `/data` on tmpfs), then in new PID and mount
namespaces makes it the real root (`pivot_root`) and execs Android's
`init selinux_setup`: init compiles and loads the SELinux policy (permissive,
`selinux_permissive`), then runs its second stage as PID 1 (its reboot ends
only the namespace). The script then reports init's log, processes,
properties, binder services, crashes and tombstones, and runs `hello.dex`
(`make-hello-dex.py`) on ART.

Inspection scripts (run in the guest after `android-init.sh`; they enter
init's namespaces with `nsenter -t <init> -m -p -r`): `android-status.sh`
(Java processes, zygote and system_server log), `android-ss.sh` (the first
system_server's log), `android-restarts.sh` (service deaths and onrestart
actions), `android-netd.sh` (netd's log), `android-cycle.sh` (one zygote
cycle). `android-chroot.sh` and `android-apex.py` run Android binaries
without init (an earlier stage of the bring-up). `android-smoke.c` checks
binder, eBPF and SELinux from a plain Linux guest on the Android kernel.

## Status (2026-11-30)

- init boots through all stages; apexd, linkerconfig, derive_classpath,
  bpfloader (every BPF program), logd, servicemanager, hwservicemanager,
  vold, keystore2 with the software KeyMint, netd (full iptables and
  ip6tables setup), statsd and about 25 vendor HALs run.
- zygote64 preloads 16,430 classes in about 4.5 s and forks system_server,
  which starts its bootstrap services (ActivityManager, PowerManager,
  ThermalManager, Lights, ...) and then waits in DisplayManagerService for
  SurfaceFlinger. Its watchdog restarts it while it waits.
- Graphics (step 4, 2026-12-01): first light. surfaceflinger renders the
  boot animation (Mesa llvmpipe in Node) and our composer shows it on
  virtio-gpu through KMS; `{fb=FILE}` captures it.
- ART runs Java: `dalvikvm64 -cp hello.dex Hello`, interpreter and JIT.
- Tests: kwtest gives the same result on both kernels as on the stock one
  (`vregs` fails on all three under Docker: preemption timing); `zig build
  test` passes; Alpine and snapshots work on both kernels. A park cycle
  right after running a binary from a 9p `--mount` returns EBUSY on the stock
  kernel too (a kworker in D state).

## Graphics (step 4)

- Waydroid's LineageOS 20 arm64 vendor image
  (`lineage-20.0-20261022-MAINLINE-waydroid_arm64-vendor.zip`, sha256
  `89d5fb9a5c977adcc9fc7755483d3762c397b9c8579524f9d1df052b51c83fb3`, from
  ota.waydro.id) gives Mesa 26.0.8 (EGL/GLES; virgl, llvmpipe), LLVM 22,
  libdrm and the minigbm gralloc (allocator and mapper 4.0, gbm_mesa).
  `android-deps.py` lists what they need.
- hwcomposer.unkernel, our HWC2 module (composer 2.1 to 2.4): one
  display from the virtio-gpu connector; surfaceflinger composes everything
  with GLES (client composition); the client target is shown with KMS on
  /dev/dri/card0. virtio-gpu scans out only XRGB8888/ARGB8888 and
  surfaceflinger renders RGBA, so the module copies each frame with R and B
  swapped into one of two XRGB8888 dumb buffers. Vsync is a 60 Hz timer.
- What it took on the Android side (android-vendor.sh): `ro.hardware.egl=mesa`,
  `ro.hardware.gralloc=minigbm`, `ro.hardware.hwcomposer=unkernel`,
  `gralloc.gbm.device=/dev/dri/card0` (Mesa's GBM falls back to kms_swrast
  and dumb buffers there; renderD128 needs 3D, which Node has not), the
  allocator started only after the composer holds card0 (DRM master),
  `sys.use_memfd=true` after init.rc's post-fs-data (no ashmem in mainline
  kernels: composer FMQs fail without it), `service.sf.prime_shader_cache=0`.

## Home screen (2026-12-01)

Android 13 boots to Launcher3 on the SMP Android kernel, 4 CPUs, in about
5 minutes (Node in Docker on Colima, software rendering):

```sh
kernel/build.sh android-smp     # kw_defconfig + kw_smp.config + kw_android.config + kw_android_smp.config
# data.img: a 4 GB sparse ext4 labelled "data" (persistent /data)
node js/cli.ts --kernel vendor/build/kernel-android-smp/vmlinux32.wasm --cpus 4 \
  --distro .../alpine.erofs --disk android/system.img:ro --disk android/vendor-gfx.img:ro \
  --disk android/data.img --gpu --display=540x960 --sound \
  --append "printk.devkmsg=on log_buf_len=16M selinux_permissive androidboot.hardware=ranchu" ...
```

What the boot needed beyond step 4's graphics (all in android-vendor.sh and
android-chroot.sh unless noted):

- no boot animation (`debug.sf.nobootanimation=1`): its 60 fps of software
  rendering starved zygote;
- an ext4 /data disk (`data.img`), and `trigger nonencrypted` at late-fs: with
  /data mounted before init, nothing else starts the main and late_start
  classes (installd, ...), and without installd SettingsProvider has no data
  directory;
- the sensors HAL undeclared (it needs the emulator's pipe), so sensorservice
  runs without sensors instead of the framework waiting for it;
- `media` (mediaserver) stopped: it exits 127 at once and init restarted it
  without pause;
- `xt_quota2` in the kernel (patches/kernel/0006, from Android's common
  kernel): netd's global data alert;
- `ro.hw_timeout_multiplier=10` and more CPUs (`android-smp`): on one CPU the
  watchdog killed system_server.

The "There's an internal problem with your device" dialog (Android's VINTF
check, Build.isBuildConsistent) is gone: Android's init runs in its own UTS
namespace with release `5.4.250-unkernel` (kernel UTS_NS_OSRELEASE) and
reads a /proc/config.gz written at boot (PROC_CONFIG_GZ_WRITABLE) that
`android-kconfig.py` makes from the kernel's .config plus the 117 options the
level-5 matrix requires for 5.4.61. Both are deliberate overrides for that
check only; the rest of the system sees the real kernel.

Open:
Bluetooth's crash, input (taps/keys), GPU rendering in the browser (virgl),
precompiled framework code (about 4 minutes of every 1-CPU boot is bytecode
verification).

## Browser with GPU rendering (2026-12-01)

`pnpm run dev` serves the page. The built images live in `run/`
(`kernel.wasm`, `base.cpio`, `system.img`, `vendor.img`, the `/data`
template). The page boots in a worker (4 CPUs), with `gl` and `gpu`: Mesa
in Android renders through virgl on the browser's WebGL 2, the composer
scans out the client target as it is (patches/kernel/0007: virtio-gpu takes
ABGR/XBGR), and the canvas paints the scanout.

Wayland: with wland's relay in the vendor image (`WLANDR=wlandr` to
waydroid-vendor.sh; the static `--link` build, wlandr
0.1.0-261125-0023837, is `android/wlandr` in the volume), android-init.sh
starts it outside Android at /dev/wayland/wayland-0 and the composer logs
`opened (wayland)`: client targets go to wland on the page as
zwp_linux_dmabuf_v1 buffers (zero-copy virtio-gpu), with vsync from the
page's frames. `?wayland=0` on the page, or a vendor image without wlandr,
falls back to KMS.

## Persistence, Bluetooth and networking (2026-12-01)

- /data persists in the browser: the page's data disk keeps the guest's
  writes in OPFS (IndexedDB in a private window). A boot counter on /data
  read 2 on the second launch.
- Bluetooth: with the feature files emptied and `android.hardware.bluetooth`
  removed from handheld_core_hardware.xml, nothing starts the stack (no more
  `bt_hci_ != nullptr` aborts).
- Network: eth0 is unkernel's kwnet on the SDK's user-mode stack (DHCP gives
  10.0.2.15/24, gateway 10.0.2.2, DNS 10.0.2.3; TCP to the internet, no
  UDP beyond DNS, no IPv6). The vendor declares `android.hardware.ethernet`,
  so EthernetService runs Android's own DHCP client on eth0, which
  android-init.sh leaves unconfigured. The emulator's
  `goldfish_overlay_connectivity_gsi.apk` is removed: its
  `config_ethernet_interfaces` ("eth0;11,12,14;;") makes eth0 a restricted
  network no app request matches. NetworkMonitor validates it (DNS, HTTP and
  HTTPS generate_204). In Node TCP goes straight to host sockets; on the
  site it goes through the Wisp relay at `/wisp/` (`cloudflare/worker.js`).
  `android-net.sh` reports it.

## Waydroid base: LineageOS 20, redistributable (2026-12-01)

The Google images (the GSI's system.img and the emulator's vendor image)
may not be redistributed (Android SDK License 3.4; the GSI page: "You
shouldn't redistribute GSIs"), so the system is now Waydroid's: LineageOS 20
(Android 13), open source and published by Waydroid. Sizes after dropping
the unused 32-bit trees (`android-strip32.sh`): system.img 1,744 MiB
(515 MiB gzip), vendor.img 336 MiB (81 MiB gzip). Vanilla Waydroid was
1,903 MiB / 448 MiB.

```sh
# .build/android/: lineage-20.0-20260927-VANILLA-waydroid_arm64-system.zip
# and lineage-20.0-20261022-MAINLINE-waydroid_arm64-vendor.zip from
# sourceforge.net/projects/waydroid (images/system/lineage/waydroid_arm64,
# images/vendor/waydroid_arm64); system.img and waydroid-vendor.img unzipped
# into the volume's android/
cd /src/android
SYSTEM_IMG=system.img HWC=hwcomposer.unkernel.so /d/waydroid-vendor.sh waydroid-vendor.img vendor.img
/d/android-strip32.sh system.img vendor.img
truncate -s 4G data.img && mkfs.ext4 -q -L data -O ^metadata_csum data.img
# boot: --disk android/system.img:ro --disk android/vendor.img:ro
#   --disk android/data.img --append "... androidboot.hardware=waydroid ..."
```

What Waydroid's host tool normally does, done here instead:
- `android-chroot.sh` mounts binderfs and opens its nodes (0666): Waydroid's
  init.rc leaves binder to its host.
- `waydroid-vendor.sh` writes the props of Waydroid's waydroid.prop into
  build.prop (minigbm_gbm_mesa gralloc, Mesa EGL, `ro.vndk.lite`).

kwemu runs AArch64 only and Waydroid's images are 64/32-bit:
- `android-strip32.sh` deletes `/system/lib`, flattened APEX `lib/`,
  `/vendor/lib` (32-bit Mesa), `oat/arm`, and ELF32 binaries (app_process32,
  the 32-bit linker, drmserver, mediaserver, 32-bit HAL services);
- the TV image gets a 64-bit mediaserver back (`android-tv-media.sh`): redroid
  16's binary and libresourcemanagerservice, so `media.resource_manager`
  registers and MediaCodec clients stop waiting for it, plus a stub
  libmediaplayerservice, since LineageOS's `IMediaPlayerService` adds
  `makeHDCP` mid-interface. `media.player` stays unregistered;
- build.prop sets the ABI lists to arm64-v8a explicitly and `ro.zygote=zygote64`;
- android-init.sh binds a primary-only `init.zygote64_32.rc` (there is no
  init.zygote64.rc), an init.rc without the 32-bit BoringSSL self-tests
  (their failure reboots), and an init.waydroid.rc whose 32-bit audio HAL
  services run `true`;
- the vendor's 32-bit BoringSSL test is dropped, the 32-bit services
  (drmserver, mediaserver, CAS, OMX) are stopped at early-init;
- audio: its HAL is loaded in audioserver (passthrough, `arch="32+64"`) from
  the 64-bit implementations, with AOSP's stub primary module
  (`ro.hardware.audio.primary=default`, no sound); the VNDK libraries the
  implementations need (libfmq, libaudioutils, ...) are copied to
  /vendor/lib64 for audioserver's sphal namespace.

Declared HALs nothing serves here are removed from the manifest, since a
client's getService() waits for a declared HAL: Waydroid's own (display,
window, task, clipboard), camera, sensors, CAS, OMX. The composer is ours
(hwcomposer.unkernel) instead of Waydroid's (Wayland).

android-init.sh also binds a null node of its own over /proc/sysrq-trigger
in Android's namespace: init's fatal path (a critical service crashing in a
loop) ends with sysrq "c", which crashed the whole machine. Not /dev/null
itself: init.rc makes /proc/sysrq-trigger root:system 0220. `KMSG=1` keeps
kernel messages on the console.

Result in Node (4 CPUs, llvmpipe): first boot on a blank /data,
boot_completed and Launcher3 at about 11 minutes; no crash loops; ethernet
validated (ping, DNS, HTTP 204).

## Pre-booted /data (2026-12-01)

The page's data.img is booted once in Node and shut down cleanly
(`android-preboot.sh`), so a visitor's first boot skips Android's first-boot
work and starts from a set-up /data (163 MB used of 4 GB, 64 MB sparse):

```sh
cd /src/android && truncate -s 4G data-preboot.img && mkfs.ext4 -q -L data -O ^metadata_csum data-preboot.img
# boot as above with --disk android/data-preboot.img and
#   --input "/mnt/host/android-preboot.sh 1800 120; poweroff\n"
cp --sparse=always data-preboot.img .../web/data.img   # then: fallocate --dig-holes
```

Every visitor starts from the same /data: the same Android ID, keystore and
adb keys. Fine for a demo, not for a product. The page's IndexedDB overlay
key (`persist: "waydroid-data-preboot-1"`) names this image: a new data.img
needs a new key, since an overlay only fits the image it was written on.

In the browser (4 CPUs, virgl on WebGL 2): boot_completed and Launcher3 in about
2 minutes (docs/android-waydroid-home.png), ethernet validated. A first
boot on a blank /data did not reach the launcher in 20 minutes there.

## Boot time (2026-12-01)

`android-timeline.sh` (also in the page's reports, `timeline-NN.txt`) prints
when init's services started (ro.boottime.*) and Android's boot milestones,
in seconds since the kernel started. Pre-booted /data, 4 CPUs:

| milestone                 | Node (llvmpipe) | browser (virgl, returning) |
|---------------------------|-----------------|------------------------|
| zygote starts             | 5.3             | 4.4                    |
| zygote preload            | 7.7 - 12.9      | 7.4 - 11.9             |
| system_server runs        | 14.4            | 13.3                   |
| activity manager ready    | 19.9            | 18.7                   |
| screen enabled            | 24.3            | 21.1                   |
| boot animation done       | 29.3            | 26.0                   |
| launcher resumed          | 42.1            | 29.7                   |

Fixed: vold tears down every mount under /mnt at start; the old root
pivot_root left at /mnt/.oldroot is busy, so it retried for 20 s while init
waited on `vdc checkpoint markBootAttempt`. The old root now goes under
/debug_ramdisk, which init detaches itself (launcher 65 s -> 42 s in Node).

A boot reads about 700 MB from the disks (the page's `blk=` stat).

## Installing APKs (2026-12-01)

Drop .apk files on the page (or use its "Install APK…" button): each is
copied into Android's /data/local/tmp in 8 MB pieces and installed with
`cmd package install -r -g` (`android-install.sh`); the result shows on the
screen. Android skips the install-time dexopt of a debuggable app, so the
script then runs `cmd package compile -m verify` on the installed package
(a no-op when the install compiled it). Without it ART verifies every class
at each start: a debug build of a 37 MB wallet app (Capacitor) took 9.9 s to
its first frame, 7.1 s after verify (1.8 s of compiling, once). Only APKs
with arm64-v8a native code (or none) install: kwemu runs 64-bit ARM only.
The app passes file drops to the page
(`disable_drag_drop_handler`). Test hook, on a dev server started with
`UNDROID_TEST_HOOKS=1`, for APKs that server serves: `installapk=URL@S`
(F-Droid, 12 MB: copied and installed in about 1.3 s).

## /data in OPFS (2026-12-01)

/data is the SDK's persistent data disk (`kind: "data"`), kept in the
visitor's browser: in OPFS (the browser's file storage for sites; faster
than IndexedDB for Android's many writes) where it is allowed, else in
IndexedDB (a private window). A first visit fills it from the template, the
pre-booted /data as a gzipped kwsparse image (3.3 MiB for 64 MiB of
blocks); later visits find the saved disk (`dataDiskInfo`) and skip the
download. data.img is no longer served.

```sh
node scripts/make-data-template.mjs data-preboot.img run/data-preboot-10.kwsparse.gz
```

A new template needs a new `DATA.version` (and file name) in android.js.
A visitor whose saved disk has a version in `DATA.earlier` keeps that disk
as /data, and Android updates it on boot as after a system update, without
what the new template adds. Other visitors start from the new template.
One tab at a time
owns /data (a Web Lock); a second tab says so instead of booting. Test
option: `data=idb` forces IndexedDB.

Tested in headless Chrome over the DevTools protocol (fresh profile): OPFS
disk created from the template in about 1 s, Android's window at 30 s;
the same profile's second boot reused the saved disk (boot number 2, no
template download); IndexedDB fallback; a second tab refused.

## Android 16: redroid and microG (2026-12-02)

The system here is redroid 16 (`redroid/redroid:16.0.0_64only-latest`,
pinned by digest) with microG 0.3.18.252432 (GmsCore and Companion) and
Aurora Store 4.8.5 as privileged product apps, and services.jar patched so
the package manager reports Google's certificate for microG's apps while
they carry microG's own (and so boot does not wait for the keyguard, see
"Boot time" below).

```sh
docker/redroid16-images.sh      # android/redroid16: rootfs, sys-stage, system.img, vendor.img, data.img
docker/microg/fetch.sh          # apktool, microG, Aurora Store and F-Droid into .build/dl, SHA-256 pinned
docker build -t undroid-microg-tools -f docker/microg-tools.Dockerfile docker
docker run --rm -v unkernel-work:/src -v "$PWD/.build/dl:/dl:ro" -v "$PWD/docker/microg:/m:ro" \
  undroid-microg-tools sh /m/build.sh      # android/redroid16/system-microg.img
```

For a headless, offline boot, run this from the repo root after building
the kernel. The CLI loads the kernel and initramfs from `run/` and the
Android disks from the `unkernel-work` volume. Resolve the Alpine symlink
on the host so Docker can mount its target.

```sh
docker run --rm -it -v unkernel-work:/images -w /images \
  -v "$PWD:/repo:ro" -v "$(realpath distros/alpine.erofs):/alpine.erofs:ro" \
  undroid-kernel-build /repo/node_modules/.bin/unkernel \
  --kernel /repo/run/kernel.wasm --initrd /repo/run/base.cpio --distro /alpine.erofs \
  --cpus 4 --mem 2048 --aslr --no-net --mount /repo/docker:/mnt/host:ro \
  --disk android/redroid16/system-microg.img:ro --disk android/redroid16/vendor.img:ro \
  --disk android/redroid16/data.img --user root \
  --append "printk.devkmsg=on log_buf_len=16M selinux_permissive kw.smp=boot"
```

At the Alpine prompt, run `/mnt/host/android-init.sh 1200; poweroff` to
start Android, print its diagnostics and shut down the guest.

What Android 16 needed on top of the Android 13 setup:
- libcutils and gralloc use memfd only when `ASHMEM_GET_SIZE` works on it:
  the memfd ashmem ioctl shim from Android's kernel (patches/kernel/0012-0013);
- NetBpfLoad refuses programs the kernel did not JIT, and WASM has no BPF
  JIT: interpreted programs report their bytecode as the JIT image
  (0014-0015), on full eBPF (0011);
- cgroups.json mounts the v1 cpuset controller: `CPUSETS_V1` in
  kw_android_smp.config (0016; cpusets need SMP);
- redroid sets `ro.cold_boot_done`, so ueventd never fills /dev:
  android-chroot.sh gives it devtmpfs, shared with Alpine, so android-init.sh
  drops redroid's `rm -rf /dev/input`;
- the slow-hardware props in vendor/build.prop (`ro.hw_timeout_multiplier=10`
  and the rest), as for Android 13;
- /proc/sysrq-trigger on a null node of its own (see above): on the shared
  devtmpfs, init.rc's chmod made /dev/null unreadable, and system_server's
  fd-leak check then aborted it every 143 s.

Result in Node (4 CPUs, no GPU): sys.boot_completed in under a minute on a
set-up /data, system_server stable, GmsCore and its network and fused
location providers running. getPackageInfo returns Google's certificate in
both `signatures` and `signingInfo` for com.google.android.gms and
com.android.vending, and their own certificates for other apps.

### The screen, touch and the browser

For graphics, add `--gpu --display=540x960` to the boot command and
`kwinput.touch=1` to `--append`. The vendor image contains
`redroid-scanout`. Use `{fb=FILE}` in `--input` to save a frame.

To build the browser's data template, create a separate blank disk on
the image volume.

```sh
docker run --rm -v unkernel-work:/images -w /images/android/redroid16 undroid-kernel-build \
  sh -ec 'test ! -e data-preboot.img && truncate -s 4G data-preboot.img && mkfs.ext4 -q -L data -O ^metadata_csum data-preboot.img'
```

Repeat the headless boot command with `--disk android/redroid16/data-preboot.img`
in place of `--disk android/redroid16/data.img`. At the Alpine prompt, run
`/mnt/host/android-preboot.sh 1800 120; poweroff`. Wait for `preboot: OK`
and shutdown before exporting the template. A failed pre-boot prints the
reason and exits with status 1.

From the repo root, copy the Android images alongside the kernel and initramfs
in `run/`, then export the data template.

```sh
docker run --rm -v unkernel-work:/images:ro -v "$PWD:/repo" -w /repo undroid-kernel-build \
  sh -ec 'cp --sparse=always /images/android/redroid16/system-microg.img run/system.img
          cp --sparse=always /images/android/redroid16/vendor.img run/vendor.img
          node scripts/make-data-template.mjs /images/android/redroid16/data-preboot.img run/data-redroid16-preboot-3.kwsparse.gz'
pnpm run dev
```

redroid16-images.sh refuses to overwrite an existing tree. A tree made
before redroid-scanout needs, in /src/android/redroid16: `mkdir -m 0755
sys-stage/ipc`, the zig cc line from redroid16-images.sh, system.img and
vendor.img again with its mke2fs lines plus `-F`, then microg/build.sh for
system-microg.img.

- redroid's composer (hwcomposer.redroid.so, HWC1) has no display of its
  own. With `ro.boot.use_redroid_stream=1` it listens on
  /ipc/hwcomposer.sock. While a client is connected it composes every layer
  with GLES, and for each frame it sends the client target's gralloc handle
  (64 bytes), then one byte that carries the buffer's fd, and waits for a
  reply. redroid's own client is a VNC server. `redroid-scanout` implements
  the same protocol, read from the disassembly of the composer and of
  vncserver. It runs in Alpine, holds DRM master on card0 and shows each
  frame with KMS.
- `redroid-scanout` exits 0 once it holds master and keeps serving in the
  background, and only then does android-init.sh turn the stream on. A
  scanout left from an earlier run of android-init.sh counts as ready,
  because it keeps master and reconnects to the new composer. It refuses a
  socket whose peer is an app (uid 10000 and up). Android's size is card0's
  mode (`--display`), since the buffer is shown unscaled and the
  touchscreen spans the display; `REDROID_WIDTH` and `REDROID_HEIGHT` apply
  only without the display.
- Host GPU mode (Mesa on card0 through gralloc.gbm) needs virgl, because
  redroid's Mesa 24.0.8 has hardware drivers only (no kms_swrast or swrast).
  In the browser the WebGL 2 virgl is there, and the client target's
  dma-buf is scanned out as it is. It is never copied: virgl renders on the
  host, so its pages in the guest are stale. Node has no 3D, so
  android-init.sh asks `redroid-scanout --has-3d` and falls back to guest
  mode: ANGLE on SwiftShader's Vulkan (vulkan.pastel.so), with AOSP's ashmem
  gralloc. Those frames are copied into a dumb buffer with R and B swapped,
  since virtio-gpu always makes dumb buffers XRGB8888.
- redroid creates /ipc on Docker's writable root. Here the root is
  read-only, so the system image has an empty /ipc and android-init.sh
  mounts a tmpfs on it that belongs to the composer (system:graphics, 0775),
  so no app can create hwcomposer.sock first. init's `mkdir /ipc 0777`
  would chmod it, so android-init.sh makes that `mkdir /ipc 0775 system
  graphics`.
- uinputd (VNC's touch input) needs /dev/uinput, which this kernel does not
  have, and each of its restarts restarts zygote, so android-init.sh drops
  its start. Touch comes from kwinput (`kwinput.touch=1`).
- Without a coldboot, ueventd never applies its `/dev/input/* 0660 root
  input` rule, so android-init.sh sets it on the evdev nodes. EventHub then
  finds the kwinput touchscreen, mouse and keyboard.
- The page boots with `selinux_permissive kwinput.touch=1` (no
  `androidboot.hardware`: android-init.sh passes redroid's to init) and a
  new /data name and version (`redroid16-data`, now `preboot-3`). Its
  on-demand WebView helper, written for Android 13, starts only when
  `android-webview.sh status` exits 0 and prints `idle` or `request`. On
  redroid 16 it prints `ready`, because the system image has
  /product/app/webview/webview.apk.

Result: in Chrome (4 CPUs, 1024 MB, WebGL 2 on ANGLE Metal, an M2 Pro),
sys.boot_completed 58 s after the page started on a first visit, from the
pre-booted /data, and 49 s after a reload (earlier runs: 76 s and 44 s).
The home screen shows, and a click on the canvas opens microG Settings,
whose Self-Check passes signature spoofing and both microG signatures. In
Node (guest mode) the home screen is up about 180 s after the kernel
starts.

Open: Android 13 has not been booted on the SMP kernel since it gained cpuset v1.
Running android-init.sh again after killing
Android's init turns the stream back on, but Android does not come back:
ART aborts in `GetDefaultBootImageLocation`.

### Boot time (2026-12-03)

When the screen turns on, the window manager waits for the keyguard to
draw, and before boot completes that wait is 5 s
(`getKeyguardDrawnTimeout()`). `sys.boot_completed` waits for the screen.
SystemUI's keyguard service connects only after boot here (in Node, 9 s
after `boot_progress_enable_screen`), so a boot waited twice for a keyguard
that could not answer: the display powering on, then `enable_screen`. Both
logged `onScreenTurningOn(): no keyguard service!` and timed out 5 s later.
From `enable_screen` to `sf_stop_bootanim` took 5.0 to 5.7 s in Node and
5.07 s in Chrome (37.16 to 42.23 s).

microg/build.sh (keyguard.py) makes that pre-boot timeout 0 while the
keyguard service is not bound and no secure lock screen (PIN, pattern or
password) is set. A bound keyguard or a secure lock screen still gets the
5 s, and after boot the timeout is the stock one. FallbackHome, shown until
the user is unlocked, has nothing on it. In five Node boots with the patch,
that gap was 0.05 to 3.5 s, against 5.05 to 5.74 s in five without it,
booted in turn. Those runs used earlier versions of the patch: the first
skipped the wait even for a bound keyguard, and the second did not check
the lock screen. Neither makes a difference while the keyguard is unbound
and no PIN is set. With the final version the gap was 0.08 and 3.95 s,
and 1.80 s in Chrome (the built site, a saved /data, boot_completed 38.3 s
after the page started, at a load average of 14).
After setting a PIN, the next boot waited 5 s twice, as stock does, and the
gap was 5.04 s. sys.boot_completed itself moved by -7.2, -10.3, -2.5, +8.9
and +22.9 s in the five pairs: the first on an idle host, the rest with a load
average of 6 to 19 from other programs. The system image changed, so /data
was pre-booted again (`preboot-2`).

The page used to ask for boot_completed every 10 s, so it saw the end of
the boot 5 s late on average. Its probe now checks every second in the
guest for 15 s per call. One getprop through nsenter costs about 73 ms.

The /data template is 28.1 MiB, and Cloudflare serves files of at most
25 MiB, so `pnpm run build` writes it as 16 MiB parts with a manifest
(TEMPLATE.json), and the hosted page joins them. `pnpm run dev` still
serves the single file from run/.

The page now gives the guest 2048 MB by default (`mem=1024` still works).
With 2048 MB a Node boot reached boot_completed in 40.7 s against 42.1 s
with 1024 MB, with a third of the major faults (5.7k against 15 to 19k).
The difference may be larger in the browser, where a fault fetches a
block over HTTP.

Tried and left out, measured in Node with alternating boots:
- compiling the apps (speed-profile, from the profiles of the pre-boot)
  into /data: SystemUI, Launcher3 and Settings ship verify-only odex files,
  but boot_completed did not move (-3.4, +1.5 and +1.5 s in three pairs).
  It adds 17 MB to /data, and 146 MB more with GmsCore, which ART compiles
  in full because other apps load it;
- 8 vCPUs instead of 4: 47.5 s against 47.0 s;
- Bluetooth off: once booted the guest is 0.5% busy (115 of 24,000 jiffies a
  minute), 90 jiffies with Bluetooth off.

Single boots vary by 20 s or more when the host is busy, so the numbers in
this list come from runs on an idle host, one boot at a time.

### Sound (2026-12-09)

The page gives the kernel a sound card (kwsnd) and plays it with the SDK's
`createAudioOut()`. `?sound=0` boots without one. redroid's vendor image
has the AOSP stub `audio.primary.default.so`, which plays nothing. When
the card is there, android-init.sh mounts `audio.primary.undroid.so` over
the stub. The page copies
that file in with the other guest scripts. android-init.sh also gives
`/dev/dsp` and `/dev/snd/*` to the audio group, so audioserver can open
them.

`docker/audio/audio_hw.c` is a legacy audio HAL. It plays 44.1 kHz 16-bit
stereo, the primary output in redroid's audio policy, through the card's
OSS device (`/dev/dsp`). The kernel holds 8 fragments of 2 KiB, about
93 ms. Each write is 1024 frames, two whole fragments: OSS holds a
partial fragment back and leaves it out of `SNDCTL_DSP_GETODELAY`, which
would make the reported playback position jump back. If the card fails to
open or write, the HAL logs it once, paces playback and drops the samples,
and tries the card again each second. Recording returns silence.

```sh
ANDROID_NDK=~/Library/Android/sdk/ndk/30.0.16248370 docker/audio/build.sh
```

The script fetches the legacy HAL headers from AOSP android-16.0.0_r1 and
checks them against pinned hashes. It writes
`docker/audio.primary.undroid.so.gz` and `test/e2e/fixtures/android-tone`.
`android-tone` (`tone.c`) plays a sine through AAudio for
`test/e2e/sound.spec.mjs`.

Browsers start Web Audio only after a gesture. The page calls `resume()` at
the visitor's first press, so Android's first sound is not cut. A
Playwright run on a host with load near 19 on 12 cores had two underruns
in the first half second of a stream, then 0.1 to 0.27 s queued. That
host was also running other sessions' browsers.

### Unkernel e33fa0c (2026-12-08)

The SDK opens the read-only disk images in parallel. The dev server and
the hosted service worker already return the byte ranges it checks.
Undroid still revalidates `kernel.wasm` because that URL stays the same
between releases.

The rebuilt kernel supports Arm dot-product instructions and FJCVTZS.
In Node, secondary CPUs can read local, read-only disk images directly.
The browser still reads its disks over HTTP. The Android kernel keeps
SELinux as its configured security module. In the booted guest,
`/sys/fs/selinux/enforce` reads `0` and Android's `getenforce` reports
`Disabled`. Undroid's boot and app launch scripts do not install Landlock
rulesets.

Swap stays off at boot. To try compressed RAM swap with the SDK, pass
`zram: 64` to `createKernel()` for a 64 MiB device. The corresponding
Unkernel CLI flag is `--zram=64`. Check `/proc/swaps` in the guest.

### Unkernel 8a09fc1 (2026-12-07)

Linux 7.3.8 brings secondary CPUs online after early boot. Undroid starts
Android through the SDK's `vm.exec()`, which waits for those CPUs. For an
early console program that needs them immediately, add `kw.smp=boot` to
the kernel command line. The page sets `aslr: true` to keep Android apps'
address layouts randomized. The equivalent upstream CLI flag is `--aslr`.

The larger data TLB and expanded AArch64 JIT come with the rebuilt kernel.
The SDK uses SIMD automatically for sparse disk scans, framebuffer conversion
and packet checksums where supported. The kernel also supports snapshots
while a cgroup is frozen. Undroid's checkpoints still save the data disk.

### unkernel b033dc7 (2026-12-03)

unkernel is now pinned at b033dc7 (npm 0.3.0-261202-b033dc7) instead of
3ef745b. That version reworks kwemu's JIT (block chaining, exact code marks,
fused multiply-add; upstream #135) and speeds up its floating-point and
vector code (#151). patches/unkernel and the 16 kernel patches apply
unchanged. Upstream's kernel series has one more patch, which limits FUSE
readdir replies to one page with a flat vmalloc. The page boots the Alpine
image published with that version.

Boot time barely moved. In Node (4 CPUs, 2048 MB, no network, the pre-booted
/data, four pairs of alternating boots on a quiet host), boot_completed came
35.7 s after the kernel started, against 36.2 s on 3ef745b, inside the 2 s
spread of either. system_run to ams_ready took 14.7 s against 15.6 s. The
JIT changes were measured on hot loops, and a boot runs mostly cold code.

### Network on redroid 16 (2026-12-03)

redroid sets up eth0 differently from the Waydroid base above. At boot its
`ipconfigstore` writes `/data/misc/ethernet/ipconfig.txt` as a STATIC
configuration: eth0's current address, the gateway from `/proc/net/route`, and
DNS from `ro.boot.redroid_net_dns1` (8.8.8.8 when unset). `android-init.sh`
flushed eth0's address so that Android's DHCP client would configure it, which
left redroid's static configuration with no address. NetworkStack's IpClient
then crashed on a null `LinkAddress`, system_server died with "Lost network
stack", and Android never finished booting whenever a network was attached. The
page attached no network on localhost, which hid the crash there.

eth0 now keeps 10.0.2.15/24, and init gets `androidboot.redroid_net_ndns=1
androidboot.redroid_net_dns1=10.0.2.3`, the SDK's DNS server, because 8.8.8.8
over UDP cannot go through a Wisp relay. The local servers (`pnpm run dev` and
`scripts/serve-site.mjs`) now relay too, in `scripts/wisp-node.mjs`, with the
Worker's session code (`cloudflare/wisp.js`). In Chrome through the dev server,
boot_completed came 41.6 s after the page opened, the network was VALIDATED, and
`android-net.sh` got `HTTP/1.0 204` from connectivitycheck.gstatic.com. NTP
still fails, because it uses UDP.

### F-Droid

The image includes F-Droid 2.0.3 in `/product/app/FDroid` with its ARM64 library. The build checks the official APK's SHA-256 and signing certificate. F-Droid uses Android's standard installation confirmation. The web catalog can install apps through the browser when the guest's connection is blocked.

### Aurora Store (2026-12-03)

Aurora Store 4.8.5 is a privileged product app in
`/product/priv-app/AuroraStore`. It is Aurora's preload build, which differs
from the regular one by asking for INSTALL_PACKAGES and DELETE_PACKAGES.
fetch.sh pins the APK from Aurora's GitLab release, and build.sh checks that
its certificate is the one whose SHA-256 Aurora's README lists. privperms.py
allows the two privileged permissions (`privapp-permissions-aurora.xml`).
Aurora's one native library (androidx.graphics.path) is copied to
`lib/arm64`, as GmsCore's are.

The package manager scans the system image on every boot, so a /data saved
before Aurora picks it up at its next boot. In Node, on the `preboot-2`
pre-booted /data, it was installed with both permissions granted by
boot_completed (65 s). Nothing in it is compiled ahead of time, and its first
start took 19.6 and 23.1 s in two boots (`am start -W`, cold). The home
screen shows no icon for it.

Aurora does not install anything until "Install unknown apps" is allowed for
it: it checks `canRequestPackageInstalls()`, which reads that app-op, not
INSTALL_PACKAGES. The default-permissions files cover runtime permissions
only, so `aurora.rc` runs `aurora-install-sources.sh` once boot completes. It
sets the app-op to allow while it is still at its default, so a user who
turns it off in Settings keeps it off. In Node, on a copy of the pre-booted
/data, the service ran right after boot_completed and Aurora's setup screen
showed the installer permission as granted. Set to deny and given 40 s to
save it, the app-op was still deny after a reboot. With the switch on and an
anonymous login, Google Authenticator installed from Aurora in about 20 s
with no confirmation dialog, and the package manager recorded
com.aurora.store as its installer. `default-permissions-aurora.xml` grants
POST_NOTIFICATIONS, but Android applies those defaults only on a first boot
or after the build fingerprint changes, so the grant first applies on
`preboot-3`, the first /data pre-booted with Aurora in the system image.

### microG defaults and GsfProxy (2026-12-03)

On `preboot-2`, microG's Self-Check flagged two things: microG Services
Framework was not installed, and GmsCore lacked five permissions (read and
write shared storage, GET_ACCOUNTS, RECEIVE_SMS and "appear on top").
Device registration, Cloud Messaging and every Play Store services switch
were off, so no app got push messages until the user turned them on in
microG Settings.

- GsfProxy 0.1.0 (`com.google.android.gsf`, microG's last release, from
  2016) is a product app in `/product/app/GsfProxy`. fetch.sh pins it, and
  build.sh checks that microG's certificate signs it. Its one service hands
  old C2DM apps' registrations to GmsCore. It targets SDK 23. Android 16
  does not install an app that targets less than 24, but it scans the apps
  on the product partition at boot instead of installing them, and
  Self-Check finds GsfProxy.
- default-permissions-microg.xml grants GmsCore GET_ACCOUNTS,
  READ_EXTERNAL_STORAGE, WRITE_EXTERNAL_STORAGE and RECEIVE_SMS, and
  Companion ACCESS_COARSE_LOCATION. Android applies these on a first boot
  only, so /data was pre-booted again.
- "Appear on top" is an app-op, so android-preboot.sh sets it before the
  shutdown. Android 16 keeps app-op modes in the permission module's
  `access.abx` (`/data/misc_de/0/apexdata/com.android.permission/`) and
  saves it a few seconds after a change. The first pre-boot shut down
  before that save, and the next boot had the mode at its default. The
  script now waits until the file is newer than the change (2 s).
- Once Android has shut down, android-preboot.sh turns these on in
  GmsCore's `com.google.android.gms_preferences.xml`: device registration
  (`checkin_enable_service`), Cloud Messaging (`gcm_enable_mcs_service`),
  license verification (`vending_licensing`), on-demand components
  (`vending_split_install`) and asset delivery (`vending_asset_delivery`).
  The keys come from flipping each switch in microG Settings and comparing
  the file. Writing them while Android runs does not work: a running
  GmsCore writes its cached preferences back, and a check-in during the
  pre-boot would give every visitor the same Android ID and push token.
  Billing (`vending_billing`), which microG calls experimental and warns
  "may lead to loss of money", stays off, as do "Automatically add free apps
  to library", which adds apps to the user's Google account, and "device
  information sync".
- The same edit removes `device_profile_serial`. `preboot-2` carried one
  (`008741A7D7D1E7E3`), so every visitor who turned on registration would
  have checked in with the same serial. GmsCore makes a new one when it is
  missing. For the same reason `preboot-2` is not in `DATA.earlier`: a
  visitor's `preboot-2` disk is not kept, and the phone starts over from
  `preboot-3`.

The /data template is now `preboot-3`, 34.4 MiB gzipped (28.1 MiB before;
Aurora is pre-booted in it too). In Node with the network, on copies of it,
Self-Check passed every item, GmsCore checked in on its own after boot
(`Checked in as 3167b7e2ad47de0c`), and Cloud Messaging logged in to
mtalk.google.com:5228. Boots from three pre-boots made different serials
(`008741A5A5B3C6C4`, `008741C3A5F2E4C4`, `008741D5A1E2E4B7`). Not tested
yet: check-in and push through the browser's Wisp relay, and signing in
with a Google account.

## Debugging with adb (2026-12-04)

`npx @undroid-run/bridge` starts a helper on this computer (`scripts/bridge.mjs`,
listening on 127.0.0.1 only; `pnpm bridge` runs the same file in this repo)
and prints a pairing code. Type the code into
the page's Computer row. The helper then runs `adb connect 127.0.0.1:47556`,
and the phone shows up in adb:

```sh
$ npx @undroid-run/bridge
Undroid bridge on 127.0.0.1:47555. Pairing code: 1234-5678
$ adb devices
127.0.0.1:47556	device
```

adbd in the guest listens on vsock port 5555 only
(`service.adb.listen_addrs=vsock:5555` in the vendor build.prop), so apps in
Android cannot reach it. For each adb connection the helper asks the page to
open a vsock connection to adbd, and the bytes pass through the page. The
browser keeps a token from the pairing in localStorage (the helper stores its
hash in `~/.config/undroid/bridge.json`), so a reload links again without a
code. Forget in the Computer row revokes the token and closes its
connections. Options: `--port` and `--adb-port`, `--origin` for another page
origin, `--block` for more networks the relay refuses, `--no-adb` to skip
`adb connect`, and `--forget-all`.

When the page links before Android boots, Android's internet goes through
the helper as well, over a Wisp relay like the site's. It refuses this
computer's own addresses, its LAN and the private ranges. Linking after boot
moves adb only, and the row offers a reboot to move the internet too.

On the local dev server these worked: `install` and `install-multiple`,
`push` and `pull` (50 MB in about 0.3 s), `root` and `unroot`, logcat, jdb
over `adb jdwp`, chrome://inspect on an app's WebView, and two adb servers at
once.
An app installed with adb gets the same verify compile as the page's install
(`android-verify-watch.sh`), but the compile ends about 16 s after the
install. A start right away, as Android Studio's Run does, is slow once: the
37 MB wallet app took 11.0 s to its first frame instead of 7.0 s. Not tested
yet: linking from undroid.run, where Chrome first asks for local network
access, and Android Studio's debugger and inspectors.

## Camera (2026-12-05)

The camera's vendor pieces are built with the Android NDK in a linux/amd64
container, without an AOSP build, and added to redroid's stock `vendor.img`.
From scratch, in this order:

```sh
docker/redroid16-images.sh      # the stock images, in the unkernel-work volume
mkdir -p .build/camera
docker run --rm -v unkernel-work:/src -v "$PWD/.build/camera:/out" undroid-kernel-build \
  cp /src/android/redroid16/vendor.img /out/vendor-stock.img
docker/camera/fetch.sh          # NDK r30, build-tools 37, libjpeg-turbo 3.1.4.1 into .build/dl/camera, SHA-256 pinned
docker build --platform linux/amd64 -t undroid-camera-tools -f docker/camera-tools.Dockerfile docker
docker run --rm --platform linux/amd64 -v "$PWD/.build/dl/camera:/dl:ro" -v "$PWD/docker/camera:/c:ro" \
  -v "$PWD/.build/camera:/out" -v "$(realpath run/system.img):/system.img:ro" \
  undroid-camera-tools sh /c/build.sh   # .build/camera/vendor/ and .build/camera/tools/camcheck
docker/redroid16-vendor.sh .build/camera/vendor-stock.img run/vendor.img
pnpm exec playwright test test/e2e/camera.spec.mjs
```

The `vendor.img` from `pnpm run fetch-images` already has the camera overlay,
so `redroid16-vendor.sh` refuses it ("already has the camera overlay"). Run
`redroid16-images.sh` for the stock image even when `run/` holds the released
images. The `unkernel-work` volume then takes about 8 GB in the Docker VM.
Unless you also build microG (`docker/microg/build.sh` uses it), `docker
volume rm unkernel-work` frees that space once `vendor-stock.img` is copied
out.

- `build.sh` unzips the NDK and build-tools into the container on each run
  and takes about 4.5 minutes, most of it compiling the C++ that `aidl`
  generates. It writes `/out`: `/out/vendor/` mirrors `/vendor`, and
  `/out/tools/camcheck` is a test tool for the guest, not part of the image.
  The camera tests use it when it exists and `run/camcheck` otherwise.
  `pnpm run publish-images` releases `run/camcheck` with the images when it
  is there, and `pnpm run fetch-images` downloads it, so CI runs the camera
  tests without the NDK: copy the new build to `run/camcheck` before
  publishing.
  It runs the HAL's host tests first and stops, before it writes anything,
  when one fails.
- `redroid16-vendor.sh` unpacks the stock image into a fresh stage with
  `debugfs rdump` (modes and owners kept), applies `camera_overlay` from
  `docker/camera/overlay.sh` and builds the image with mke2fs, sized as in
  `redroid16-images.sh`. It writes a temporary file next to the output and
  renames it, and refuses an output that is the input.
- `camcheck <subcommand>` runs as root through `undroid.shell()`.
  `camcheck gralloc` allocates and locks each format and usage the camera
  needs, at 640x480, 1280x720 and 320x240, and prints one line for each
  with the planes `AHardwareBuffer_lockPlanes` returns. YV12 lines end with
  ` | lock r=<n>`, the result of a plain `AHardwareBuffer_lock`.
- `camcheck list` prints each camera the NDK's `ACameraManager` lists, as
  `CAMERA <id> facing=<back|front> level=<n> orientation=<n>`, then one
  `STREAM <id> fmt=0x<hex> <w>x<h>` line per output configuration. The NDK
  reports BLOB as 0x100 (JPEG). An empty list with exit 0 can also mean that
  cameraserver was unreachable: `ACameraManager_getCameraIdList` returns
  `ACAMERA_OK` with no cameras then.
- `camcheck capture <id> <w>x<h> --frames <n> [--private] [--pause <ms>]
  [--reconfigure <w>x<h>] [--jpeg <w>x<h> [--save <path>]]` opens a camera
  through the NDK and repeats a preview request into a YUV `AImageReader`.
  With `--private` it adds a `PRIVATE` reader for the GPU and reads its last
  frame back through EGL (an `EGLImage` drawn into a framebuffer, then
  `glReadPixels`). Each phase prints `PHASE <n> <w>x<h>`, one
  `FRAME <i> ts=<ns>` per frame, `FIRST <ms>` from the request to the first
  frame, and `FPS`. kwcam sends black frames until the page's first frame
  arrives, so after the n-th frame camcheck keeps the next YUV frame with a
  pixel brighter than Y=32, and waits for one (10 s plus 100 ms per frame).
  From that frame, turned upright by `SENSOR_ORIENTATION`, it prints
  `UPRIGHT` (the colours at the centres of the four quadrants),
  `MARKER <u> <v>` (the centre of the pixels with Y under 28, normalized) and
  `PRIVATE_UPRIGHT` (from the n-th `PRIVATE` frame). `--pause` stops the
  repeating request for that long, then starts it again in the same session.
  `--reconfigure` runs a second session at another size on the same device.
  `--jpeg` adds a JPEG `AImageReader` to the session, and once the preview
  shows the page's picture it sends one `TEMPLATE_STILL_CAPTURE` request to
  it, with `JPEG_ORIENTATION` set to `SENSOR_ORIENTATION`, as an upright
  phone does. It prints `JPEG <w>x<h> bytes=<n> exifOrientation=<n>
  ms=<n>`: the size from the JPEG's SOF header, the length the NDK read
  from the `CameraBlob` trailer, the EXIF orientation tag (1 when there is
  none) and the time from the request to the image. It decodes the JPEG
  with its static libjpeg-turbo, which ignores EXIF, turns it by the EXIF
  orientation once, and prints `JPEG_UPRIGHT <tl> <tr> <bl> <br>`. `--save`
  writes the JPEG to a file. It starts a binder thread pool first
  (`ABinderProcess_startThreadPool`, found with `dlsym` because the NDK
  does not export it). cameraserver dequeues the readers' buffers from its
  own threads, so without the pool the first request never reaches the HAL
  and cameraserver gives up after 15 s (`waitUntilDrained` timed out).
- `camcheck eglself` checks that EGL read on a buffer the CPU fills with the
  test card's quadrants, laid out as camera 0's sensor sees them, and prints
  `EGLSELF <tl> <tr> <bl> <br>`.
- `camcheck cycle <n>` opens camera 0, waits for one 640x480 frame and
  closes it, then the same with camera 1, n times, and prints
  `CYCLE ok <n>`.
- `camcheck badconfig` opens camera 0 and offers two sessions the HAL does
  not support: four YUV 320x240 outputs (`four-yuv`), then two JPEG 640x480
  outputs (`two-blob`). For each it prints `BADCONFIG <case> query=<code>
  rejected=<1|0|error:<code>>`. `query` is what
  `ACameraDevice_isSessionConfigurationSupported` returns, and `rejected=1`
  means `ACameraDevice_createCaptureSession` failed with
  `ACAMERA_ERROR_STREAM_CONFIGURE_FAIL` and the query did not return
  `ACAMERA_OK`. A 1920x1080 output is not a case, because the framework can
  round it to a supported size; the host test covers it. Then it captures
  10 frames at 640x480 on the same device and prints `AFTER ok`.
- `camcheck jpeginfo <file>` prints `<w>x<h> exif=<n>`, the size from the
  JPEG's SOF header and its EXIF orientation (1 when there is none), then
  `JPEG_UPRIGHT`, as `capture --jpeg` does.
- `camcheck mp4info <file>` reads a file with `AMediaExtractor` and prints
  `TRACK <mime> durationUs=<n> samples=<n> firstUs=<n> lastUs=<n>` for each
  track: its duration, its number of samples, and its earliest and latest
  sample time.
- `camcheck mp4frame <file> <us>` decodes the video track with `AMediaCodec`
  (I420 output) from the sync frame before `<us>` to the frame nearest
  `<us>`, prints `MP4_FRAME <w>x<h> us=<n> rotation=<n>`, turns the frame
  by the track's rotation, and prints `MP4_UPRIGHT <tl> <tr> <bl> <br>`.
  Its decoder is a Codec2 one, so it needs the properties in Recording
  below. Both MP4 subcommands start the binder thread pool first, as
  `capture` does.

### The gralloc shim

The page boots redroid in host GPU mode, so `ro.hardware.gralloc=gbm`
(redroid's `/vendor/bin/gpu_config.sh`). gralloc.gbm allocates
`YCbCr_420_888` (0x23), but every lock of it fails:

```
E GRALLOC-GBM: Can not lock buffer, invalid format: 0x23
```

Without a lock no app can read YUV camera frames. The shim
(`docker/camera/gralloc-shim/gralloc_shim.c`) is installed as
`/vendor/lib64/hw/gralloc.gbm.so`, and redroid's module becomes
`gralloc.gbm_real.so`. It loads the real module from its own path and
forwards every call for its buffers with the real module's own pointer. It
allocates two kinds of buffer itself:

- `YCbCr_420_888` (0x23) and YV12 with any GPU or other non-CPU usage: three
  gbm R8 buffers, one per plane, so the handle has three fds. `lockPlanes`
  returns Y, Cb and Cr with pixel stride 1, each mapped from its own buffer.
  Plain `lock()` is defined only for YV12 (gralloc.h forbids it on the
  flexible 0x23). For YV12 it returns a copy in the single-buffer YV12
  layout, and the last unlock writes a CPU-written copy back to the planes.
  Locks are counted per imported handle, so the planes stay mapped until the
  last concurrent lock is released. Read locks share a read-only mapping. A
  write lock needs the handle to itself and returns -EBUSY otherwise. Mesa's
  `lock_ycbcr` without CPU usage maps nothing and is tracked per thread, so its unlock
  never ends a CPU lock.
- BLOB, 0x23 and YV12 used only by the CPU, the camera or a video encoder: a
  memfd, sealed against shrinking and growing. Every process maps the same
  pages, and no GPU resource is involved. YUV in a memfd uses the YV12
  layout (Y stride 16-aligned, chroma stride half of it, 16-aligned).

`alloc` reports stride 0 for 0x23, as gralloc.h requires; the strides come
from `lock_ycbcr`. For YV12 it reports the 16-aligned width, the stride of
the single-buffer layout. Every other format goes to gbm_gralloc as before.

Why one fd per plane: Mesa 24.0.8 reads a YUV buffer's planes from
`lock_ycbcr` (usage 0) as offsets into one dma-buf, but its virgl driver only
passes plane offsets to the host for blob resources
(`src/gallium/drivers/virgl/virgl_resource.c`). gbm_gralloc's buffers are
not blob resources, so every plane sampled from offset 0: decoded video
showed green and pink tints, squashed to two thirds of its height, with
chroma bands at the bottom. With one buffer per plane, every plane starts at
the start of its own host resource. The usage-0 `lock_ycbcr` still returns
Cb at offset 1 for YV12, because Mesa takes the chroma order from cr < cb
and accepts YV12 only as Cr first. virgl ignores that offset only while
these stay non-blob resources.

Why a memfd: Codec2 passes compressed input (AAC frames, H.264 slices) in
gralloc BLOB buffers that the app writes and `media.swcodec` reads. Backed
by virgl resources, those CPU writes and reads in two processes went through
the host with no ordering, so the decoder sometimes read stale bytes:
`Invalid AAC stream`, then `aacDecoder_ConfigRaw decoderErr = 0x2003`, which
stops ExoPlayer.

The shim names itself "undroid gralloc shim" and copies only the real
module's API versions. Mesa picks how it reads gralloc handles by
`common.name`. For "GBM Memory Allocator" it parses gbm_gralloc's handle
(`libdrm/android/gralloc_handle.h`), which asserts a single fd. Under any
other name it logs `Using fallback gralloc implementation` (tag MESA) and
reads every buffer through `lock_ycbcr` and the handle's fds. For RGBA that
gives the same import as the libdrm path: pitch from the stride, no
modifier. `test/e2e/camera.spec.mjs` checks that processes take the
fallback path and that none takes the libdrm one.

What redroid's gralloc.gbm.so is (`llvm-readelf` and `llvm-objdump` on the
stock image's copy, SHA-256
`3dda287d5cb0024a42c256b1eb81702baf70bcec144860af44cfc9a13f26b2df`):

- Rob Herring's gbm_gralloc ("GBM Memory Allocator"), built with NDK r25b.
- `HMI` is 392 bytes: `gralloc_module_t` (344 bytes), then a
  `pthread_mutex_t` at 0x158 and the `gbm_device *` at 0x180. Every
  callback locks that mutex and uses that device through the module pointer
  it gets, so the shim must pass the real module.
- `module_api_version` 0x0001 (`GRALLOC_MODULE_API_VERSION_0_1`),
  `hal_api_version` 0. The shim copies the version, so the mapper keeps
  calling `lock` and `lock_ycbcr`, not the async ones.
- Non-NULL: `methods->open`, `registerBuffer`, `unregisterBuffer`, `lock`,
  `unlock`, `perform`, `lock_ycbcr`. NULL: `lockAsync`, `unlockAsync`,
  `lockAsync_ycbcr`, `getTransportSize`, `validateBufferSize`.
- `open` accepts only `gpu0` (else -EINVAL). Its `alloc_device_t` has
  `close`, `alloc` and `free`, and a NULL `dump`. They find the module
  through `dev->common.module`.
- `perform` handles one opcode, 0x40000002 (`GRALLOC_MODULE_PERFORM_GET_DRM_FD`
  in gbm_gralloc), with one `int *` argument that receives
  `gbm_device_get_fd()`. Any other opcode returns -EINVAL (-22) without
  reading an argument.
- `lock_ycbcr` accepts YV12 and `YCrCb_420_SP` only. Any other format, Y8
  included, logs the error above and returns -EINVAL.

Guest GPU mode (no 3D, as in Node) selects `gralloc.redroid.so`
(`ro.boot.redroid_gpu_mode=guest` in gpu_config.sh). The page cannot boot
that way: android-init.sh picks host mode whenever `redroid-scanout --has-3d`
finds virgl, and the page always boots with WebGL 2 and the same kernel
command line, so `camcheck gralloc` has not run in guest mode. Read from the
binary only: gralloc.redroid.so's `perform` and `lock_ycbcr` are NULL
(`module_api_version` 0x0001), so it has no YCbCr lock at all, and the same
shim would not give it one.

### The camera provider

`/vendor/bin/hw/android.hardware.camera.provider-service.undroid`
(`docker/camera/hal/`) is an AIDL camera provider, V1, written in C++20
against the binder NDK. It registers
`android.hardware.camera.provider.ICameraProvider/internal/0` and offers two
cameras, both on `/dev/video0`:

| Device name | Camera ID | Facing | Orientation | Focus |
| --- | --- | --- | --- | --- |
| `device@1.1/internal/0` | 0 | back | 90 | `OFF`, `AUTO`, `CONTINUOUS_VIDEO`, `CONTINUOUS_PICTURE` |
| `device@1.1/internal/1` | 1 | front | 270 | `OFF` (fixed) |

- Both are `LIMITED`, with a 1280x720 active array. They output `PRIVATE`
  and `YCbCr_420_888` at 1280x720, 960x720, 640x480, 640x360 and 320x240,
  and `BLOB` (JPEG) at the same sizes except 640x360. The minimum frame
  duration is 1/30 s and a JPEG stalls 200 ms.
- The provider lists the cameras only when `/dev/video0` exists. `open`
  opens it and returns a capture session (see Capture below).
- cameraserver parses `device@<major>.<minor>/<type>/<id>`. For an AIDL
  provider it requires major 1 and ignores the minor version
  (`ProviderInfo::addDevice` in frameworks/av's `CameraProviderManager.cpp`).
- The rc file starts the provider in `class hal` as user `cameraserver`,
  with real-time I/O priority and the camera task profiles. The VINTF
  fragment in
  `/vendor/etc/vintf/manifest/` declares the instance. cameraserver only
  looks for the instances the manifest declares (`getDeclaredInstances`),
  and servicemanager checks the registration against it.
- Start order does not matter. When the provider registers after
  cameraserver, servicemanager notifies cameraserver, which adds it then.
  When the provider dies, init restarts it, and cameraserver drops the
  cameras and adds them back once it registers again.
- `/vendor/etc/media_profiles_V1_0.xml` starts from the goldfish
  emulator's (`docker/camera/aosp/README.md` says what changed). It gives
  both cameras camcorder profiles for `QUALITY_LOW` and `QUALITY_480P`
  (640x480) and `QUALITY_720P` and `QUALITY_HIGH` (1280x720): H.264 at
  30 fps and AAC in MP4. The stock vendor has no media profiles, and
  without them AOSP's Camera app (`com.android.camera2`) stops at start: it
  throws `Could not find supported video qualities` when
  `CamcorderProfile.hasProfile` is false for every quality of a camera.
- `android.hardware.camera.front.xml` and
  `android.hardware.camera.autofocus.xml` in `/vendor/etc/permissions/`
  add the features `android.hardware.camera.front`, `.autofocus` and `.any`.
  The stock vendor's `handheld_core_hardware.xml` already declares
  `android.hardware.camera`. AOSP has no `android.hardware.camera.any.xml`
  at the pinned tag: both files declare `.any`. The e2e test boots the unchanged /data
  template, so an existing /data gains the features.

How `build.sh` builds it:

- `aidl` from build-tools 37 generates the NDK backend of each frozen
  `aidl_api` version in `docker/camera/aosp/`, with that version's `.hash`,
  into one static archive. The host tests use its headers, so it runs
  first.
- libjpeg-turbo 3.1.4.1 is built twice from the pinned tarball with CMake,
  static and without the TurboJPEG API or tools: for the host tests without
  SIMD, and for arm64 with the NDK's CMake toolchain and `REQUIRE_SIMD=ON`,
  so the build fails without its NEON code. The build prints the SIMD lines
  of the arm64 configure log.
- Host tests come next. `hal/tests/` builds the HAL sources that need no
  device (static info, metadata, templates, results, stream checks, capture
  modes, frame fill, 3A, JPEG and EXIF) and `camera_metadata.c` with the
  container's clang. They check both cameras' static metadata
  (`validate_camera_metadata_structure`, the value of each required tag from
  the test's own list, that every tag is in `AVAILABLE_CHARACTERISTICS_KEYS`,
  the stream configurations against the spec's table, and the durations of
  each configuration), the request templates and result keys against the
  advertised key lists, the crop, scaling, colour conversion and 3A state
  machines, and the JPEG encoder and EXIF writer, by decoding their output
  with the host libjpeg-turbo.
- The HAL links libbinder_ndk, libnativewindow and liblog from
  `/system/lib64` of `run/system.img`, dumped with debugfs, and not the NDK's
  stubs. The NDK's libbinder_ndk lacks the platform calls a service needs
  (`AServiceManager_addService`,
  `ABinderProcess_setThreadPoolMaxThreadCount`,
  `ABinderProcess_joinThreadPool`, `AIBinder_markVintfStability`). This ties
  the binary to that system.img, so rebuild it when system.img changes.
- libc++ is linked statically (`-static-libstdc++`), so the HAL does not
  depend on the NDK that built the stock vendor's `libc++_shared.so`.
- A symbol check then fails the build when an undefined symbol of the HAL is
  not defined by a library it needs (`llvm-nm -D`): the dumped device
  libraries, and the NDK's API 36 stubs for libc, libm and libdl. Without
  it, a missing symbol shows only at boot, as a provider that fails to
  start with `CANNOT LINK EXECUTABLE` in logcat.
- `camera_metadata.c` includes `log/log.h`, which neither the NDK nor the
  host has. `compat-include/log/log.h` maps the two calls it makes,
  `ALOGE` and `android_errorWriteLog`, to `__android_log_print` on the guest
  and to stderr on the host.

### Capture

A session (`docker/camera/hal/Session.cpp`) captures from `/dev/video0`
with one request thread.

- `configureStreams` checks the streams against the static table: at most 3
  processed outputs and 1 JPEG, no input stream, no rotation. It picks the
  capture mode, 1280x720 when any output is 16:9 or wider than 640, else
  640x480, and kwcam delivers NV12 at that size. A `PRIVATE` output becomes
  RGBA_8888, or YCbCr_420_888 when a video encoder consumes it.
- Capture starts with the first request. After 2 s with no request the
  session stops streaming (STREAMOFF), which lets the page release the
  webcam. Each request takes one V4L2 frame. For each buffer the thread
  waits for its acquire fence (`poll()`, up to 1 s), then crops and scales
  the frame into it: bilinear luma, nearest chroma, and BT.601 limited range
  for RGBA. It sends the shutter, then the result with all buffers.
- There is one field of view. The 640x480 mode sees the centre 960x720 of
  the 1280x720 active array, and the crop region and zoom ratio (1 to 4)
  apply inside that. The front camera's frames are turned 180 degrees, so
  turning any frame clockwise by `SENSOR_ORIENTATION` (90 back, 270 front)
  gives the page's upright picture. The crop region refers to the turned
  frame, as the framework sees it.
- 3A is simulated. AE and AWB converge at once, an AF trigger locks focus on
  the next frame, and the front camera reports AF inactive.
- Buffers arrive as gralloc handles. The session wraps their fds and ints
  in a `native_handle_t` without a dup and imports it with
  `AHardwareBuffer_createFromHandle` (CLONE), which takes the row stride
  from the caller. gbm_gralloc can pad RGBA rows, so the session reads the
  pitch from the handle's `stride` (bytes, in libdrm's `gralloc_handle_t`,
  after checking its magic and version).
- A JPEG (`BLOB`) buffer gets the frame's crop for its size, encoded by
  libjpeg-turbo from raw YCbCr 4:2:0 (`raw_data_in`), so there is no RGB
  step. kwcam's NV12 is BT.601 limited range and JPEG (JFIF) is full range,
  so the encoder stretches Y from 16-235 and Cb/Cr from 16-240 first. The
  quality is `JPEG_QUALITY` (default 95). APP1 EXIF follows SOI, with no
  JFIF APP0: make "Undroid", model "Undroid camera", the date and time,
  the size, `JPEG_ORIENTATION` as the EXIF orientation (0, 90, 180, 270 to
  1, 6, 3, 8; the pixels are not turned), the `JPEG_GPS_*` tags when the
  request has them, and a thumbnail of `JPEG_THUMBNAIL_SIZE` at
  `JPEG_THUMBNAIL_QUALITY` (none for 0x0, and none when it would not fit in
  APP1's 64 KB). The JPEG starts at offset 0 of the buffer, and a
  `CameraBlob { JPEG, size }` fills its last 8 bytes, where cameraserver
  and the NDK read the size. A JPEG that does not fit before that trailer
  fails the buffer with `ERROR_BUFFER`. With the guest quiet, a still
  takes 200-290 ms from request to image at 1280x720, 55-110 ms of it in
  the encoder, and about 195 ms at 320x240, while a 640x480 preview runs.
  Right after boot it takes 390-490 ms (Performance below).
- When the stream fails (`poll` reports `POLLERR`, `POLLHUP` or
  `POLLNVAL`, or `VIDIOC_DQBUF` fails) the session stops streaming and fails
  that request with `ERROR_REQUEST`. The next request starts the stream
  again, after a wait that doubles from 50 ms up to 1 s while starts keep
  failing; a flush or close ends the wait. When `VIDIOC_REQBUFS` gives fewer
  than 4 buffers it logs a warning and streams with them, and none at all
  fails the start, so the requests fail instead of the provider.
- When the app dies, cameraserver closes the session. When cameraserver
  dies, binder drops the session and its destructor calls `close()`. Either
  way the request thread ends, the queued requests fail, and `/dev/video0`
  is closed, so the page releases the webcam.
- `flush` returns the queued requests with `ERROR_REQUEST`, with each
  buffer's acquire fence as its release fence, and waits for the request in
  progress.
- Every 30 frames the provider logs each stream's frame rate and mean fill
  time at debug level (`logcat -s undroid-camera`).
- Right after boot, while SystemUI starts, a 640x480 YUV plus `PRIVATE`
  capture runs at 11-14 fps: each fill takes 20-55 ms, with the gralloc
  lock as the largest share. About 15 s later it runs at 18-30 fps, and
  about 45 s later at 30 fps. Once the guest is quiet it runs at 30 fps
  with fills of 6-15 ms. The capture e2e test waits until the guest uses
  under half a CPU before it measures.

### Recording

Stock redroid has no encoders on this kernel, because its vendor turns
Codec2 off:

- `redroid.common.rc` sets `debug.stagefright.ccodec 0` at early-init.
  `redroid.c2.sh` turns Codec2 back on (`ccodec 4` and `c2inputsurface -1`)
  only when `/dev/dma_heap/system` or `/dev/ion` exists, and the kernel has
  neither. With Codec2 off and no OMX service,
  `AMediaCodec_createEncoderByType` returns null for `video/avc` and
  `audio/mp4a-latm`, so MediaRecorder cannot record.
- `/vendor/etc/init/codec2.undroid.rc` sets three properties `on init`:
  - `debug.stagefright.ccodec 4` turns Codec2 on.
  - `debug.stagefright.c2-poolmask 851968` adds the BLOB allocator (bit 19)
    to the default ION and BUFFERQUEUE bits (16 and 18). Codec2 then takes
    its linear buffers from gralloc (`GetPreferredLinearAllocatorId` in
    frameworks/av's `C2Store.cpp`). With the default mask they come from a
    DMA heap: the AAC encoder fails `start` with `NO_MEMORY` after
    `DMABUFHEAPS: No ion heap of name system exists`, and the AVC encoder
    fails `dequeueInputBuffer` after 4 buffers.
  - `debug.stagefright.c2inputsurface -1` gives encoders the in-process
    GraphicBufferSource, as `redroid.c2.sh` does. Without it
    `CCodec::CreateInputSurface` returns null and
    `CCodec::createInputSurface` crashes the caller with SIGSEGV.
    MediaRecorder records the camera through such an input surface.
- With these properties an NDK check creates, configures and starts
  `c2.android.avc.encoder` and `c2.android.aac.encoder`, encodes 30 buffers
  with each, and gets an input surface. On a quiet guest the AVC encoder
  takes 1280x720 buffers at about 10 fps and 640x480 at about 26 fps.

AOSP's Camera app (`com.android.camera2`), as the e2e test drives it:

- It takes a photo as YUV and compresses the JPEG itself, turned upright, so
  a photo from the back camera is 720x1280 with EXIF orientation 1.
- It saves through MediaStore to `Pictures/` and `Movies/` in shared
  storage, not `DCIM/Camera`.
- In video mode it handles `KEYCODE_CAMERA` at key-down and again at
  key-up, so one `input keyevent` starts and stops a recording at once.
  The test taps the shutter button instead.
- It records the largest quality the profiles offer, 720P: H.264 at
  1280x720 and AAC in MP4, with a rotation of 90 in the video track.
- From the tap to the first video sample takes about 3.5 s: MediaRecorder
  starts, the app opens a capture session with the encoder's surface, and
  the MP4 writer skips the frames of its first second (its start time
  offset).
- While it records, the HAL fills the video stream at 5.4-7.5 fps
  (`stream 2: 5.9 fps, fill 50.20 ms`, `stream 2: 7.5 fps, fill 29.34 ms`)
  and the preview at 6-8 fps, while the software encoder loads the CPUs.
  With another boot running on the host, it drops to 3.4 fps. The MP4
  gets 5-6.5 video frames per second of recording. Stopped 5 s after the
  tap, a recording held 10 frames. The test keeps recording until the
  writer has 30 video frames (`frames encoded` in `dumpsys media.player`),
  which takes 6-8 s, and checks the file then.
- The audio track is short: 51 AAC frames (1.1 s) in an 8.3 s
  recording, with `AudioSource` reporting `AudioRecord reported overrun!`.

### Performance (2026-12-09)

Measured in Chrome 158 (`pnpm run dev`) with the Mac's GPU (ANGLE Metal
on an Apple M2 Pro, 12 cores, 16 GB) and the page's default phone
settings. Other sessions shared the Mac, so each set gives the host's
1-minute load average (`uptime`).

How:

- Guest side: a scratch copy of `camcheck capture` that also prints when
  each frame reached the app (`CLOCK_MONOTONIC`), run as root through
  `undroid.shell()`. Frame rate and `FIRST` are as in camcheck. Lag is
  the arrival time minus the frame's timestamp, which the HAL takes from
  the V4L2 buffer.
- Open to first frame: from cameraserver's `CameraService::connect call`
  (`logcat -v monotonic`) to the first frame's arrival.
- HAL: its `stream <n>: <fps> fps, fill <ms> ms` and `JPEG ... in <ms>
  ms` lines (`logcat -s undroid-camera`).
- Page side: a copy of `web/camera/pump.js` with timers around `render`
  and `convert`, swapped in by Playwright, counting renders and the SDK
  bridge's reads per second.
- Settled: 220-300 s after boot. The guest used 0.04-0.05 CPU after each
  set. Right after boot: the first run starts 2-3 s after the page
  reports Android booted (39.7 s and 41.5 s on the two boots).

The targets:

| Target | Settled | Right after boot |
| --- | --- | --- |
| 640x480 preview at 15 fps or more | 30 fps, pass | 11-14 fps, fail; 18-30 fps 15 s later |
| The same with a 640x480 ImageAnalysis | 23-32 fps (CameraX Luminosity), pass | not measured |
| First frame under 1 s | 128-188 ms from open, 288 ms in AOSP Camera, pass | 1383 ms from open, fail |
| 1280x720 photo under 1 s | 200-290 ms, pass | 390-490 ms, pass |
| 640x480 recording plays | 11.3 fps in the file (Open Camera), pass | not measured |

Settled, camera 0 unless noted. Image and Scene at load 6.1-6.6. Webcam
(Chrome's fake camera, `--use-fake-device-for-media-stream` and
`--use-fake-ui-for-media-stream`) and Image 1280x720 YUV at load
2.6-3.8:

| Source | Streams | Guest fps | Lag (median) | Page ms per frame (render + convert) |
| --- | --- | --- | --- | --- |
| Image | 640x480 YUV | 30.1 | 9 ms | 1.8 + 2.4 |
| Image | 640x480 YUV + PRIVATE | 30.0 | 18 ms | 1.9 + 2.3 |
| Image | 320x240 YUV + PRIVATE | 30.0 | 8 ms | 1.9 + 2.3 |
| Image | camera 1, 640x480 YUV + PRIVATE | 26.5 | 71 ms | 1.8 + 2.1 |
| Image | 1280x720 YUV | 30.0 | 20 ms | 4.8 + 7.0 |
| Image | 1280x720 YUV + PRIVATE | 20.0-20.1 | 181 ms | 4.9 + 6.3 |
| Image | camera 1, 1280x720 YUV + PRIVATE | 18.9 | 191 ms | 5.0 + 6.4 |
| Scene | 640x480 YUV | 30.0 | 8 ms | 1.5 + 1.8 |
| Scene | 640x480 YUV + PRIVATE | 30.0 | 20 ms | 1.5 + 1.8 |
| Scene | camera 1, 640x480 YUV + PRIVATE | 23.5 | 93 ms | 1.5 + 1.8 |
| Scene | 1280x720 YUV + PRIVATE | 20.2 | 181 ms | 2.3 + 6.0 |
| Webcam | 640x480 YUV + PRIVATE | 29.9-30.0 | 17-23 ms | 2.9 + 2.2 |
| Webcam | 1280x720 YUV | 30.0 | 20 ms | 6.7 + 6.2 |
| Webcam | 1280x720 YUV + PRIVATE | 18.9 (8.8 once) | 188 ms | 6.9 + 6.7 |

- The page renders about 30 frames a second for every source and size,
  right after boot too, and the bridge reads 29.4-31.4 of them a second,
  so when the guest runs slower, the guest is the limit.
- At 1280x720 with two streams the HAL fills both on its one thread,
  20-31 ms each, so it runs at 20 fps. One 1280x720 stream runs at 30.
- At 640x480 with two streams, one of the front camera's fills takes
  9-35 ms against 6-16 ms on the back camera, so camera 1 runs at
  23-27 fps there.
- When the HAL keeps up, a frame reaches the app 8-23 ms after kwcam
  stamped it. When it falls behind, the lag is about 3.6 HAL frame times
  (181-191 ms at 20 fps), which fits the HAL taking the oldest of the
  queued buffers. The first few frames of a session can wait 200-235 ms;
  that drains within 5-8 frames.
- The page's camera work runs on the main thread, 30 times a second:
  75-150 ms a second at 640x480 and 160-420 ms a second at 1280x720
  (Webcam the most). The Image source draws and converts its still
  picture again for every frame.
- The first Webcam open took 333 ms from open to first frame, with
  `getUserMedia` starting; later opens took 128-188 ms. The 8.8 fps
  1280x720 run had HAL fills up to 135 ms; a repeat ran at 18.9 fps.
- A 1280x720 still spends 55-110 ms in the HAL's encoder when settled
  and 216-221 ms right after boot.

Right after boot, camera 0, 640x480 YUV + `PRIVATE`, then a 1280x720
still with a 640x480 preview. Guest uptime is when each run started. The
guest used 2.1-2.2 CPUs after the first run of each boot, 0.13-0.34
after the second and 0.03-0.1 after the third. Load 7.3-8.8:

| Source | Guest uptime | fps | `FIRST` | Lag (median) | Still |
| --- | --- | --- | --- | --- | --- |
| Image | 42 s | 13.8 | 606 ms | 285 ms | 390 ms at 50 s |
| Image | 56 s | 30.3 | 148 ms | 30 ms | 265 ms at 59 s |
| Image | 84 s | 30.1 | 119 ms | 17 ms | 243 ms at 87 s |
| Scene | 44 s | 11.1 | 975 ms (1383 ms from open) | 338 ms | 490 ms at 53 s |
| Scene | 59 s | 17.8 | 167 ms | 208 ms | 296 ms at 64 s |
| Scene | 88 s | 30.0 | 122 ms (145 ms from open) | 19 ms | 248 ms at 92 s |

On an earlier boot of the same session, at 107 s, the same capture ran at
31.3 fps with `FIRST` 499 ms, and the still took 284 ms (load 8.2).

### Manual checklist (2026-12-09)

Run in the same Chrome, with the Image source and the test card unless
noted. Apps came from f-droid.org, their SHA-256 checked against the
F-Droid index, and were installed with `install_apk`: Open Camera 1.56.2
(versionCode 96) and Binary Eye 1.76.1 (versionCode 184). The CameraX
samples are the catalog app (`com.android.camera.catalog`) from
android/camera-samples at 154c954, built as release with JDK 21 and
signed with a throwaway key. At that commit its
`app/src/main/res/drawable-xhdpi/img_keyart_*.png` files are empty and
AAPT fails on them; they are unused, and deleting them lets it build.

AOSP Camera (`com.android.camera2`, Camera2 API), load 5.9-9.8:

- Preview: pass. 1280x720 capture, 28.7-31.7 fps, upright. 288 ms from
  open to the first preview frame.
- Photo: pass. 720x1280, EXIF orientation 1, upright. About 0.9 s from
  the app's capture command to its JPEG: the frame arrives after 311 ms
  and the app compresses it itself.
- Front and back: pass. Camera 1 opens, its photo is 720x1280 and
  upright, and switching back opens camera 0.
- Video: pass. 1280x720 H.264, 64 frames in 8.8 s (7.3 fps), rotation 90,
  upright. The audio track is 1.1 s long (Recording above).

CameraX catalog, release build, load 2.2-3.0:

- Preview + ImageCapture (Take a Photo): pass. 640x480 preview and
  960x720 JPEG at 29.7-30.4 fps. The photo is 720x960, EXIF orientation
  1, upright. The front camera works; the sample mirrors front photos on
  purpose (`image.toBitmap(mirror = isFrontCamera)`).
- Preview + ImageAnalysis (Luminosity): pass. 640x480 preview and
  640x480 analysis at 23-31.8 fps in the HAL, about 27 on average.
- Preview + VideoCapture (Take a Video): pass. 1280x720 H.264, 76 frames
  in 10.7 s (7.1 fps), rotation 90, upright, with 10.5 s of audio.

Open Camera, the legacy `android.hardware.Camera` app. In its default
"original" camera API, cameraserver logs `CameraService::connect call
(PID ... "net.sourceforge.opencamera", camera ID 0) and Camera API
version 1`; Camera2 apps log version 2. Load 3-25; another session was
busy during part of it:

- Preview: pass. Upright, 30 fps (1280x720 RGBA to a SurfaceView, fills of
  23-30 ms, load 5).
- Photo: fail. Saved as 1280x720 with EXIF orientation 1, but the pixels
  lie as the sensor sees them, so the photo is sideways.
- Front and back: pass for switching; front photos are sideways too.
- Video: fail for the same reason. 1280x720, 63 frames in 8.7 s (7.2 fps),
  rotation 0, sideways.
- 640x480 recording (Video resolution VGA): plays. 122 frames in 10.8 s
  (11.3 fps), 10.0 s of audio, rotation 0, sideways. The HAL ran at
  11-14.6 fps while it recorded (load 3).
- The guest has no sensors (`dumpsys sensorservice`: `No Sensors on the
  device`), so Open Camera probably never learns the device's
  orientation and asks for no rotation. Its code was not checked. AOSP
  Camera and CameraX turn their output upright.
- In Open Camera's Camera2 API mode photos, video and both cameras work,
  sideways as above. Its preview runs at 12.5-13.1 fps: the HAL takes
  75 ms to fill its 1280x720 RGBA `TextureView` buffer (usage 0x20130),
  against 23-30 ms for the SurfaceView (load 8-9.6). The cause is not
  known.

Binary Eye (Camera2 API), load 3.6-4.9:

- The Scene's default poster, on a fresh boot: pass. It read
  `https://undroid.run` as a QR code.
- The Image source with a generated QR code: pass. It read the text.
- It scans with a 640x360 RGBA preview and a 1280x720 YUV stream at
  19.8-27.7 fps.

The default poster from the Mac's side: jsQR 1.4.0 decoded
`https://undroid.run` from JPEG stills (`camcheck capture --jpeg --save`)
of camera 0 at 1280x720, 640x480 and 320x240 and of camera 1 at
1280x720, taken from the Scene's default view after a boot.

Webcam with a real webcam, pending. Run these in Chrome with `pnpm run
dev`:

1. The prompt appears only after picking Webcam.
   1. Open the page. In the site settings (the icon left of the
      address), set Camera to Ask.
   2. Boot Android, with Camera on Scene in Phone settings.
   3. Open the Camera app. Expected: no prompt, and the app shows the
      scene.
   4. In Phone settings, pick Webcam. Expected: the prompt appears now,
      and the status says `Waiting for webcam permission`. Allow it.
      Expected: the app shows the webcam.
2. The camera light goes off when the app closes.
   1. With Webcam picked and allowed, open the Camera app. Expected: the
      light is on.
   2. Close the app from Recents. Expected: the light goes off within
      5 s, and the status says `Not in use`.

Publishing, pending: the camera vendor image is not published.
`images.json` still lists the stock vendor.img, and `pnpm run
publish-images` waits for approval.
