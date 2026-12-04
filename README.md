<img src=".github/banner.svg" alt="A gold Android phone breaking out of a browser tab" width="100%">

# <img src="web/favicon.svg" alt="" width="36" height="36" align="absmiddle"> Undroid 16

Android 16 in a browser tab, with [microG](https://microg.org/) in place of Google Play services. [redroid](https://github.com/remote-android/redroid-doc) 16 runs on a Linux kernel compiled to WebAssembly, with its own display. Nothing is streamed from a server.

It started from [Undroid](https://github.com/PycKamil/undroid) by [@KamilPyc](https://x.com/KamilPyc), which runs Android 13 (LineageOS 20) the same way. The kernel in the browser is [unkernel](https://unkernel.dev) by [@_pi0_](https://x.com/_pi0_). [NOTICE.md](NOTICE.md) lists everything this project builds on.

Tested in Chrome. The page needs WebGL 2 and cross-origin isolation, which the server sets. There is no Google Play Store, but Aurora Store comes installed and gets apps from Google Play. 32-bit APKs do not run, because the image is 64-bit only.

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

To build the kernel and images yourself, follow "Android 16: redroid and microG" in [docker/README.md](docker/README.md), copy the results into `run/` and restart the server. The kernel patches are in `patches/kernel/` and `patches/unkernel/`.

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
