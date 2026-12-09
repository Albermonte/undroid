<img src=".github/banner.svg" alt="A gold Android phone breaking out of a browser tab" width="100%">

# <img src="web/favicon.svg" alt="" width="36" height="36" align="absmiddle"> Undroid 16

Android 16 in a browser tab, with [microG](https://microg.org/) in place of Google Play services. [redroid](https://github.com/remote-android/redroid-doc) 16 runs on a Linux kernel compiled to WebAssembly, with its own display. Nothing is streamed from a server.

It started from [Undroid](https://github.com/PycKamil/undroid) by [@KamilPyc](https://x.com/KamilPyc), which runs Android 13 (LineageOS 20) the same way. The kernel in the browser is [unkernel](https://unkernel.dev) by [@_pi0_](https://x.com/_pi0_). [NOTICE.md](NOTICE.md) lists everything this project builds on.

Tested in Chrome. The page needs WebGL 2 and cross-origin isolation, which the server sets. F-Droid and Aurora Store come installed. Open F-Droid for free and open source apps, or Aurora Store for apps from Google Play. The image runs 64-bit APKs.

## Roadmap

### Available now

- [x] Run Android 16 in a browser tab with unkernel and a WebGL 2 display.
- [x] Give Android apps internet access through the site's TCP relay or a paired computer. Switch networking off to test an app offline.
- [x] Use Google device registration and Cloud Messaging through microG. Both are enabled by default.
- [x] Search F-Droid apps on the page and install a verified APK directly into Android.
- [x] Get apps from Google Play through Aurora Store, or drop an arm64 `.apk`, `.apkm`, `.xapk` or `.apks` file onto the phone.
- [x] Open web content inside Android apps with the built-in Android System WebView.
- [x] Tap and swipe with touch or a mouse, type with your keyboard, and press Esc or right-click to go back.
- [x] Hear Android's sound in the tab after your first click or key press. Mute it in the settings panel.
- [x] Pick a phone's screen size and density, set a custom portrait size, and choose how much CPU and RAM Android gets.
- [x] Keep installed apps and settings between visits. Save a named checkpoint in the browser or export it to a file for later restore.
- [x] Load disk images on demand and reuse cached pieces on later visits. Follow startup in the boot log.
- [x] Restart Android, reboot the phone or factory-reset it from the settings panel.
- [x] Let an AI agent install and launch apps, tap through screens, read the UI tree and take screenshots. The agent can also run a root shell and inspect logs and crashes. [Agent tools](web/agents.md)
- [x] Connect your computer's `adb` to the phone. Debug apps in Android Studio, inspect WebViews in Chrome and transfer files. [Computer bridge](packages/bridge/README.md)
- [x] Add Undroid to your home screen and choose a light, dark or system theme.

### Coming soon

- [ ] Let Android apps use your camera for QR codes and photos.
- [ ] Reduce the first download and shorten the wait from opening the tab to the Android home screen.
- [ ] Pick an Android version at startup to test the same APK across releases.

### Ideas

- [ ] Rotate the phone to test apps in landscape.
- [ ] Copy and paste text between Android and the host computer.

## Run it

Needs Node 24 or newer.

```sh
pnpm install
pnpm run fetch-alpine
pnpm run fetch-images
pnpm run dev
```

The page is at <http://127.0.0.1:8788/>. `fetch-alpine` downloads the Alpine image this version of unkernel publishes; `web/android.js` pins its filename. `fetch-images` downloads the kernel and Android images that `images.json` pins. `pnpm run dev` prints whichever of these are missing:

| file | where |
| --- | --- |
| `kernel.wasm`, `base.cpio` | `run/` |
| `system.img`, `vendor.img` | `run/` |
| `data-redroid16-preboot-3.kwsparse.gz` | `run/` |
| `alpine.erofs` | `distros/` |

When upgrading from Unkernel `b033dc7` or `8a09fc1`, move the old `run/kernel.wasm` and `run/base.cpio` aside before running the commands above. If your system image predates bundled F-Droid, move `run/system.img` aside as well. You can reuse the vendor image and the `/data` template.

To rebuild the Android kernel or images, follow the [build instructions](docker/README.md#build-the-android-kernel). The kernel patches are in `patches/kernel/` and `patches/unkernel/`.

For the local Android TV experiment, see the [TV setup and smoke test](docs/android-tv.md).

## Agents

An AI agent that controls a browser can drive the phone in the page: tap, type, take screenshots, read the UI tree, run a root shell, read logs, install APKs, restart or reset the phone, and save or restore checkpoints of `/data`. The tools are on `window.undroid` and, in Chrome with WebMCP, on `document.modelContext`. [web/agents.md](web/agents.md) explains how to connect and lists the tools. The "Agent tools" switch in the settings panel turns them off.

## How it works

`web/` is the page. It boots unkernel with the Android kernel, an Alpine initramfs, read-only `system.img` and `vendor.img`, and a writable `/data` disk. The scripts in `docker/` are copied into the guest and start Android: init, the display and the network. redroid's composer hands each frame to `redroid-scanout`, which shows it with KMS on the page's WebGL 2 (virgl) GPU.

On the first visit, the page fills `/data` from a template made by booting Android once in Node, so the browser skips Android's first-boot setup. `/data` stays in the browser (OPFS, or IndexedDB in a private window), so the phone you set up is the one that comes back. A new `/data` template keeps it too, when `DATA.earlier` in `web/android.js` names the old one.

Android's internet goes through a Wisp relay: the dev server's at `/wisp/`, or the hosted Worker's. Both refuse private and loopback addresses and mail ports.

### System image

The system image is redroid 16 with microG GmsCore and Companion as privileged apps, and microG's GsfProxy for apps that still use C2DM. Device registration and Cloud Messaging are on from the first boot. [Aurora Store](https://auroraoss.com/) is a privileged app too, with its "Install unknown apps" switch on by default, so it installs apps without a confirmation for each one.

`services.jar` has two patches. One makes the package manager report Google's certificate for microG's two apps, but only while they carry microG's own. The other stops boot from waiting 5 s for a keyguard that is not running yet, unless a secure lock screen is set.

[docker/README.md](docker/README.md) has the details and the boot-time measurements.

## Docs

- [docs/options.md](docs/options.md): page query parameters, screen presets and dev server variables
- [docs/deploy.md](docs/deploy.md): building the static site and deploying it to Cloudflare

## License

MIT, as in [LICENSE](LICENSE). Some files are under other licenses; [NOTICE.md](NOTICE.md#licenses) lists them.

Android is a trademark of Google LLC.
