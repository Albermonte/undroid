# Android TV on localhost

The prototype runs the ARM64 vanilla WayDroid-ATV build of LineageOS 23.2 (Android 16) with Undroid's redroid vendor and browser kernel. It boots at 1280×720. Start with the normal local Undroid dependencies and assets. [Local setup](../README.md)

![Android TV launcher with the sideloaded Undroid test app selected](android-tv-apps.png)

## Prepare the TV disk

Download the March 15, 2026 ARM64 **VANILLA system** archive. It is 694 MB. The preparation script verifies its SHA-256, adds the guest mount points and virtual remote key map, and creates a sparse 2 GiB data disk. It writes both files under `run/tv/`. Allow roughly 3 GiB beyond the normal Undroid assets for the archive, generated files and working space. Browser storage grows as you install apps. [Download the pinned archive](https://sourceforge.net/projects/waydroid-atv/files/images/system/waydroid_tv_arm64/lineage-23.2-20260315-VANILLA-waydroid_tv_arm64-system.zip/download)

Run from the checkout with Python 3, Node 24 and e2fsprogs (`debugfs` and `mke2fs`) on your PATH. On macOS, Homebrew installs the e2fsprogs commands under `$(brew --prefix e2fsprogs)/sbin`.

```sh
sh scripts/prepare-android-tv.sh ~/Downloads/lineage-23.2-20260315-VANILLA-waydroid_tv_arm64-system.zip
UNDROID_TV=1 pnpm dev
```

Open the printed address in Chrome. TV defaults to port 8896 with guest networking off and saves its own browser data. Click the screen for keyboard focus. Esc skips Bluetooth pairing on first boot. Use the arrows and Enter to finish setup. Esc goes back and Home returns to the launcher.

## Test first boot and save a Home template

Keep the TV server running. The check needs desktop Chrome, a JDK and an Android SDK with platform 36 and build-tools 36.0.0. Set `ANDROID_HOME` to the SDK, then run these commands from a second terminal.

```sh
sh scripts/build-test-apk.sh
node test/e2e/android-tv.mjs --save-template
```

Playwright walks through setup, captures the launcher, opens Settings, and uses the launcher to open a sideloaded APK. The check saves screenshots and a boot log under `.build/android-tv/`. It captures the Home template before installing the test APK.

To start future fresh profiles at Home, use the saved template and repeat the check. Existing browser profiles keep their data.

```sh
cp .build/android-tv/home.kwsparse.gz run/tv/data.kwsparse.gz
node test/e2e/android-tv.mjs --expect-home
```

Audio, video playback and guest networking still need TV-specific testing. The experiment uses the local development server. Hosted TV image delivery remains follow-up work.
