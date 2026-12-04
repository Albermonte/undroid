<img src=".github/banner.svg" alt="A gold Android phone breaking out of a browser tab" width="100%">

# <img src="web/favicon.svg" alt="" width="36" height="36" align="absmiddle"> Undroid 16

Android 16 in a browser tab, with [microG](https://microg.org/) in place of Google Play services. [redroid](https://github.com/remote-android/redroid-doc) 16 runs on a Linux kernel compiled to WebAssembly, with its own display. Nothing is streamed from a server.

It started from [Undroid](https://github.com/PycKamil/undroid) by [@KamilPyc](https://x.com/KamilPyc), which runs Android 13 (LineageOS 20) the same way. The kernel in the browser is [unkernel](https://unkernel.dev) by [@_pi0_](https://x.com/_pi0_). [Credits](#credits) lists everything this project builds on.

It has been tested in Chrome. The page needs WebGL 2 and cross-origin isolation, which the server sets. There is no Google Play Store, but Aurora Store comes installed and gets apps from Google Play. 32-bit APKs do not run, because the image is 64-bit only.

## Run it

Node 24 or newer.

```sh
pnpm install
pnpm run fetch-alpine
pnpm run dev
```

The page is at <http://127.0.0.1:8788/>. `fetch-alpine` downloads the Alpine image this version of unkernel publishes and puts it in `distros/`. The filename is pinned in `web/android.js`.

Booting Android also needs the kernel and the system images. Those are built, and they are not in this repo. `pnpm run dev` prints whichever of these are missing:

| file | where |
| --- | --- |
| `kernel.wasm`, `base.cpio` | `run/` |
| `system.img`, `vendor.img` | `run/` |
| `data-redroid16-preboot-3.kwsparse.gz` | `run/` |
| `alpine.erofs` | `distros/` |

[docker/README.md](docker/README.md) explains how to build the kernel and the images. Android 16's are in its section "Android 16: redroid and microG". The kernel patches are `patches/kernel/` and `patches/unkernel/`. When the images exist, copy them into `run/` and start the server again. Or run `pnpm run fetch-images` to download the published versions that `images.json` pins.

`/data` stays in the browser (OPFS, or IndexedDB in a private window), so the phone you set up is the one that comes back. A new /data template keeps it too, when `DATA.earlier` in `web/android.js` names the old one. Android's internet goes through the dev server's Wisp relay at `/wisp/`, which, like the hosted Worker's, refuses private and loopback addresses and mail ports.

`UNDROID_OPEN=0` serves without opening a browser. `UNDROID_PORT` changes the port. `UNDROID_TEST_HOOKS=1` turns on the page's test parameters: `autotap=` (taps on the screen) and `installapk=` (an APK from this server). Leave it off otherwise, since any site can link to them.

### The page

| query | |
| --- | --- |
| `cpus=2` or `cpus=4` | vCPUs. Default 4. |
| `mem=1024` or `mem=2048` | guest RAM in MiB. Default 2048. |
| `screen=<id>` | a screen from the table below. Default `360x640`. |
| `px=exact` | the screen's real pixels and density. Default scaled: 540 px wide at the density that keeps the size in dp. |
| `screen=WxH@DPI` | any portrait screen, in pixels and dpi (width 240-1440, height 320-3200, 120-640 dpi) |
| `net=0` | do not attach a network relay |
| `wayland=0` | scan out through KMS instead of Wayland |
| `idle=1` | draw the page and do not boot |

Screens (`web/screen.js`): each phone's default resolution and Android's default density as shipped. "est." marks a density inferred from related phones, not read from the phone's firmware.

| id | screen | exact | dp | density |
| --- | --- | --- | --- | --- |
| `360x640` | 360×640 dp | 720x1280 at 320 | 360×640 | |
| `360x800` | 360×800 dp | 720x1600 at 320 | 360×800 | |
| `411x914` | 411×914 dp | 1080x2400 at 420 | 411×914 | |
| `pixel-11` | Pixel 11 | 1080x2424 at 420 | 411×923 | est. (Pixel 9, 10 and 10a are 420) |
| `pixel-11-pro` | Pixel 11 Pro | 1080x2410 at 420 | 411×918 | firmware (beta build), default High resolution |
| `pixel-11-pro-xl` | Pixel 11 Pro XL | 1080x2404 at 390 | 443×986 | firmware, default High resolution |
| `pixel-10` | Pixel 10 | 1080x2424 at 420 | 411×923 | firmware, Android Studio |
| `pixel-10a` | Pixel 10a | 1080x2424 at 420 | 411×923 | LineageOS tree, Android Studio |
| `galaxy-s26` | Galaxy S26 | 1080x2340 at 480 | 360×780 | est. (Galaxy S25 firmware, viewport sites) |
| `galaxy-s26-plus` | Galaxy S26+ | 1080x2340 at 450 | 384×832 | est. (Galaxy S25+, S26 Ultra) |
| `galaxy-s26-ultra` | Galaxy S26 Ultra | 1080x2340 at 450 | 384×832 | firmware, default FHD+ |
| `galaxy-a57` | Galaxy A57 | 1080x2340 at 450 | 384×832 | est. (Galaxy A-series) |
| `galaxy-a37` | Galaxy A37 | 1080x2340 at 450 | 384×832 | est. (Galaxy A-series) |
| `galaxy-a17` | Galaxy A17 | 1080x2340 at 450 | 384×832 | est. (one viewport site; another disagrees) |
| `redmi-note-15` | Redmi Note 15 5G | 1080x2392 at 450 | 384×850 | firmware (China ROM) |
| `oneplus-15` | OnePlus 15 | 1080x2354 at 480 | 360×785 | firmware, default FHD+ |
| `moto-g57` | moto g57 | 1080x2400 at 390 | 443×985 | firmware |

A size given as `WxH@DPI` that equals a screen in the table opens as the first such screen.

## What is in the box

`web/` is the page. It boots unkernel with the Android kernel, an Alpine initramfs, read-only `system.img` and `vendor.img`, and a writable `/data` disk. On the first visit `/data` is filled from a template made by booting Android once in Node, so the browser skips Android's first-boot setup. The scripts in `docker/` are copied into the guest and start Android: init, the display and the network. redroid's composer hands each frame to `redroid-scanout`, which shows it with KMS on the page's WebGL 2 (virgl) GPU.

The system image is redroid 16 with microG GmsCore and Companion as privileged apps, and microG's GsfProxy for apps that still use C2DM. Device registration and Cloud Messaging are on from the first boot. [Aurora Store](https://auroraoss.com/) is a privileged app too, with its "Install unknown apps" switch on by default, so it installs apps without a confirmation for each one. `services.jar` is patched twice. The package manager reports Google's certificate for microG's two apps, but only while they carry microG's own. Boot no longer waits 5 s for a keyguard that is not running yet, unless a secure lock screen is set. [docker/README.md](docker/README.md) has the details and the boot-time measurements.

## Deploy

`pnpm run build` writes the static site to `.build/site`. The disk images become 1 MiB pieces that the page's service worker reads, and the `/data` template becomes 16 MiB parts that the page joins, since Cloudflare serves files of at most 25 MiB. `pnpm run deploy` publishes the site with the Worker in `cloudflare/worker.js`, which also relays the guest's network.

Pushes to `main` deploy through Workers Builds, Cloudflare's Git integration for the Worker `undroid`. Its build command is `pnpm run build:ci` and its deploy command is `pnpm wrangler deploy`. The files in `run/` are not in git, so `images.json` pins each one by SHA-256, and the build downloads them from a GitHub release. After you rebuild the kernel or the images, run `pnpm run publish-images`: it uploads `run/`'s files as a new release and rewrites `images.json`. Commit that file, and the next push deploys the new images.

The site is undroid.run. Before the first deploy, set the Worker secret `WISP_SECRET` to a random value: `openssl rand -base64 32 | pnpm wrangler secret put WISP_SECRET`. Without it the relay answers 503.

## Credits

- [Undroid](https://github.com/PycKamil/undroid) by [@KamilPyc](https://x.com/KamilPyc): the page, the guest scripts, the Worker and its network relay, kernel patches 0001 to 0010, the unkernel patches, and the Android 13 setup in docker/README.md. This project began as a copy of it at commit `af35b0a`.
- [unkernel](https://github.com/pithings/unkernel) by [@_pi0_](https://x.com/_pi0_): the Linux kernel compiled to WebAssembly, its AArch64 emulator and the browser SDK, including virglrenderer for the GPU.
- [wland](https://github.com/pithings/wland): Wayland frames in the page.
- [redroid](https://github.com/remote-android/redroid-doc): the Android 16 system and vendor images, built from [AOSP](https://source.android.com/). `redroid-scanout` speaks the stream protocol of redroid's composer.
- [microG](https://microg.org/) ([GmsCore](https://github.com/microg/GmsCore)): GmsCore and Companion, in place of Google Play services.
- [Apktool](https://apktool.org/): takes services.jar apart and puts it back together for the patches.
- The [Android common kernel](https://android.googlesource.com/kernel/common/): xt_quota2 (patch 0006) and the memfd ashmem shim (patch 0012).
- The [Linux kernel](https://kernel.org/), which the patches under `patches/kernel/` change.
- [Alpine Linux](https://alpinelinux.org/): the userland that starts Android's init.
- [Manrope](https://github.com/googlefonts/manrope) and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono): the page's fonts.
- The [Wisp protocol](https://github.com/MercuryWorkshop/wisp-protocol) by Mercury Workshop: how the relay carries the guest's TCP connections.
- [LineageOS](https://lineageos.org/) and [Waydroid](https://waydro.id/): the images behind the Android 13 setup this started from.

## License

MIT, as in [LICENSE](LICENSE), which keeps Undroid's copyright notice. A file whose `SPDX-License-Identifier` line names another license is under that one instead: the guest scripts and build helpers in `docker/` marked GPL-2.0-or-later are under the GNU GPL, version 2 or later ([LICENSES/GPL-2.0.txt](LICENSES/GPL-2.0.txt)). The fonts in `web/fonts/` (Manrope and JetBrains Mono) are under the SIL Open Font License 1.1, and their license files are in the same folder.

The patches under `patches/kernel/` are changes to the Linux kernel, which is GPL-2.0-only. [unkernel](https://github.com/pithings/unkernel) is MIT and GPL-2.0-only. [wland](https://github.com/pithings/wland) is MPL-2.0 AND MIT. redroid, microG and the packages inside the images keep their own licenses.

Android is a trademark of Google LLC.
