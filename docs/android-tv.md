# Android TV

The TV page at `/tv/` runs the ARM64 vanilla WayDroid-ATV build of LineageOS 23.2 (Android 16) with Undroid's redroid vendor and browser kernel. It boots at 1280×720 and shares the kernel, vendor image and Alpine with the phone page at `/`. It keeps its own `/data`, checkpoints and settings in the browser. Start with the normal local Undroid dependencies and assets. [Local setup](../README.md)

Open **All apps** for Just Player, Flicky (an F-Droid client) and BlocksTV. **Install Stremio** on the TV page downloads the 95.7 MB Android TV ARM64 APK on demand. The browser checks the APK's size and SHA-256 before installation.

Internet is on by default, just like on the phone. To start offline, switch **Internet** off or open `/tv/?net=0`.

![Android TV launcher with Flicky, BlocksTV and Just Player](android-tv-apps.png)

## Prepare the TV images

The dev server and site build add the [three pinned APKs](../web/tv-apps.txt) to a copy of `run/tv-system.img` in `.build/tv-apks/`. The first run downloads about 19 MB from F-Droid and checks each SHA-256. Install `e2fsprogs` for `debugfs` (Homebrew on macOS), or use the Docker image below. Set `UNDROID_KERNEL_IMAGE` if yours has a different name.

To rebuild the base image, download the March 15, 2026 ARM64 **VANILLA system** archive. It is 694 MB. [Download the pinned archive](https://sourceforge.net/projects/waydroid-atv/files/images/system/waydroid_tv_arm64/lineage-23.2-20260315-VANILLA-waydroid_tv_arm64-system.zip/download)

The preparation script checks the archive's SHA-256. In the `undroid-kernel-build` Docker image ([build instructions](../docker/README.md#build-the-android-kernel)) it adds the guest mount points and the remote key map, removes the 32-bit files and shrinks the image. Removing the 32-bit files also removes mediaserver, so the script copies the 64-bit `mediaserver` and its resource manager from the phone image, which must be at `run/system.img` (`pnpm run fetch-images`). It writes `run/tv-system.img` and an empty 2 GiB `/data` template, and stops if either exists, so move the fetched `run/tv-system.img` and `run/data-lineage23-tv-preboot-1.kwsparse.gz` aside first. Run it from the checkout with Python 3, Node 24.2 or newer and Docker.

```sh
sh scripts/prepare-android-tv.sh ~/Downloads/lineage-23.2-20260315-VANILLA-waydroid_tv_arm64-system.zip
pnpm dev
```

Open the printed address with `/tv/` in Chrome. Use a regular window. In private browsing, the cached disk images and Android data can exceed the storage quota. Click the screen for keyboard focus. Esc skips Bluetooth pairing on first boot. Use the arrows and Enter to finish setup. Esc goes back and Home returns to the launcher.

## Save the Home template

A fresh profile on the empty template opens the setup wizard. The check below walks through setup, saves `/data` at Home as the new template, and then opens Settings and a sideloaded APK from the launcher. Keep `pnpm dev` running. The check needs desktop Chrome, a JDK and an Android SDK with platform 36 and build-tools 36.0.0. Set `ANDROID_HOME` to the SDK, then run these commands from a second terminal.

```sh
sh scripts/build-test-apk.sh
node test/e2e/android-tv.mjs --save-template
cp .build/android-tv/home.kwsparse.gz run/data-lineage23-tv-preboot-1.kwsparse.gz
node test/e2e/android-tv.mjs --expect-home
```

Add `--stremio` to the last command to download, install and launch Stremio in the test profile.

Screenshots and the boot log go to `.build/android-tv/`. Existing browser profiles keep their data.

## Publish

`pnpm run publish-images` uploads `run/tv-system.img` and the TV template with the phone's files and pins them in `images.json`. The site build then adds `/tv/`, the TV image pieces and the template parts. Without the TV files in `run/`, it builds the phone page only.
