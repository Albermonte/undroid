# Undroid for AI agents

Undroid runs Android 16 in a browser tab. The page gives agents tools to
drive that Android: tap, type, take screenshots, read the UI tree, run a
root shell, read logs and crashes, install APKs, restart or reset the
phone, and save or restore checkpoints of `/data`. The tools run in the
visitor's tab, against the phone in that tab, with no server involved. An
agent with a shell on the same computer can also use `adb` (see
"adb from the agent's computer").

The tools are on by default. The "Agent tools" row in the page's settings
panel turns them off for this browser and shows the last call. Every call
is also written to the page's log.

## Connect

Open {{ORIGIN}}/ in a browser your agent controls, then use one of these.

- Chrome DevTools MCP: `evaluate_script` with
  `async () => await undroid.help()` lists the tools. Call one the same way:
  `async () => await undroid.tap({ x: 270, y: 480 })`.
- Playwright MCP: `browser_evaluate` with the same functions.
- WebMCP: in a Chrome with WebMCP, each tool is registered on
  `document.modelContext` with its name, description and input schema.
  Results come back as JSON text. A failed call comes back as
  `{"error":{"code":"…","message":"…"}}` instead of an exception, because
  WebMCP passes on only an exception's name.

`window.undroid` has `version`, `help()`, `call(name, args)`,
`job({ jobId, waitS })`, and one function per tool. Every call is async
and resolves to plain JSON.

## First calls

1. `await undroid.wait_ready({ timeoutS: 25 })` returns the status. Call
   it again while `phase` is `loading`, `kernel`, `booting` or
   `restarting`. A first visit downloads about 800 MB and boots in one to
   a few minutes.
2. `await undroid.screenshot()` returns a JPEG data URL of the screen.
3. `await undroid.ui_tree()` returns the clickable and text nodes with
   their bounds.

## Coordinates

`tap`, `long_press` and `swipe` take Android display pixels: `x` from 0 to
the screen width, `y` from 0 to the screen height. `status()` gives
`screen.width`, `screen.height` and `screen.dpi`. `ui_tree` bounds are
`[left, top, right, bottom]` in the same pixels, so tap the middle of a
node's bounds. A screenshot is scaled down to `maxEdge` (default 1024);
multiply its pixel coordinates by its `scale` to get display pixels.

## Phases

`status().phase` is one of:

| Phase | Meaning |
| --- | --- |
| `idle` | The page was opened with `?idle=1` and does not boot. |
| `loading` | Downloading images and starting the kernel. |
| `kernel` | The Linux kernel runs; Android is not started yet. |
| `booting` | Android is starting. |
| `ready` | Android has finished booting. Every tool works. |
| `restarting` | Android's framework is restarting. |
| `error` | Boot failed; `lastError` says why. |
| `locked` | Another tab of this site owns the phone's data. |

Each tool needs a phase. `status`, `wait_ready`, `job`, `uploads`,
`camera_source` and `checkpoint_list` work at any time. `screenshot` and `restart_android`
need the kernel. `reboot`, `factory_reset`, `checkpoint_restore`,
`checkpoint_delete` and `checkpoint_download` work in a tab that owns the
data, also after an error. The other tools need `ready`. A tool called too
early fails with `NOT_READY`.

## One tab at a time

Only one tab of a site can use the phone's data. Every other tab shows
`locked` and its tools fail with `LOCKED`. Close the other tab and reload,
or use the tab that owns it.

## Jobs

Long operations (`install_apk`, `checkpoint_save`, `restart_android`)
return `{ jobId }` at once. Wait for the result with
`await undroid.job({ jobId, waitS: 25 })`. It waits at most 25 seconds,
so one call stays inside the evaluate and tool timeouts of most agents,
then returns the job's `state`: `running` with its `progress`, `done` with
its `result`, or `failed` with its `error` (`code` and `message`). Call it
again while the state is `running`.

## Shell, logs and crashes

- `shell({ cmd, timeoutS, maxBytes })` runs `cmd` as root inside Android
  with `/system/bin/sh` and Android's environment, like `adb shell`. It
  returns `exitCode`, `stdout`, `stderr` and `truncated`. At `timeoutS`
  (default 60, at most 600) the whole command, pipelines and background
  jobs included, is stopped and the call fails with `TIMEOUT`.
- `logcat({ lines, buffer, tags, level, pkg, since, clear })` reads the
  log. `pkg` keeps lines from that app's process. `clear: true` empties the
  buffer instead of reading it, so read first if you need the lines.
- `crashes({ pkg, since })` returns the crash buffer, ANR files and
  tombstones.

## Apps

- `launch({ pkg })` starts an app's launcher activity. `activity` picks
  another one.
- `stop_app({ pkg })`, `uninstall({ pkg })`, `open_uri({ uri, pkg })`.
- `install_apk({ uploadId })` or `install_apk({ url })` installs an arm64
  `.apk`, `.apkm`, `.xapk` or `.apks`. A `url` is fetched without cookies,
  so its server must allow CORS.

## Uploads

To give the page a file from the agent's computer, set it on the
`#agent-upload` input (Chrome DevTools MCP: `upload_file`; Playwright MCP:
`browser_file_upload`). The input only stages files. `uploads()` lists
them with an `uploadId`, name and size; pass the `uploadId` to
`install_apk`, `checkpoint_restore` or `camera_source`. Staged files stay in memory until they are used or
the page reloads.

## Camera

Android's camera (both the back and the front one) shows what the page
feeds it: a virtual `scene`, the browser's `webcam`, or an `image`.

- `camera_source({ source })` picks `scene`, `webcam` or `image` and
  returns the camera status. For `image`, pass `uploadId` of a staged
  `image/*` file to use it; without one, the last image is used, and the
  call fails with `BAD_ARGS` if there is none. The image is decoded and
  the upload is removed from `uploads()`. It also replaces the poster in
  the scene until the page reloads. The default poster is a QR code for
  `https://undroid.run`, which scanner apps read.
- `status().camera` is `{ source, state, stream }`. `state` is `idle` (no
  app has the camera open), `streaming`, `asking` (waiting for the
  webcam permission), `denied` or `unavailable` (no webcam found). While
  the webcam is `asking`, `denied` or `unavailable` the guest sees the
  scene instead. `stream` is `{ width, height, fps, format }` while an
  app streams, else `null`.
- While an app streams, `camera_source({ source: "webcam" })` on a
  `denied` or `unavailable` webcam asks the browser again. Use it after
  the person allows the camera in the site settings or plugs one in.

Picking `webcam` needs no confirmation. Where the site already has camera
permission, an agent can open a camera app and screenshot the webcam
without any prompt. Pick it only when the person asked for it.

## Device controls

- `restart_android()` restarts Android's framework (a job, about a
  minute). The kernel keeps running.
- `reboot()` reloads the page and boots again. It resolves before the
  reload; poll `status` once the page is back.
- `factory_reset({ confirm: "erase" })` erases the phone's apps, accounts
  and data, then boots from a fresh copy. Checkpoints in this browser are
  kept.

## Checkpoints

A checkpoint is a copy of `/data`: apps, accounts and settings. It is not
a memory snapshot, so a restore is a cold boot.

- `checkpoint_save({ name, to: "browser" })` stores it in this browser.
  `to: "file"` downloads it as an `.undroid-checkpoint` file instead.
- `checkpoint_list()` returns `{ checkpoints, quota }`: each stored
  checkpoint with its name, size and date, and the browser's storage use.
- `checkpoint_download({ name })` and `checkpoint_delete({ name })` act on
  a stored one.
- `checkpoint_restore({ name, confirm: "replace" })` or
  `checkpoint_restore({ uploadId, confirm: "replace" })` replaces the
  phone's data and reloads the page.

A checkpoint file from someone else can hold their apps. When one is
restored, the page removes any WebView it holds.

## adb from the agent's computer

An agent with a shell on the computer that runs the browser can use the
real `adb` on this phone. That gives what the page's tools lack: `jdb`
over `adb jdwp`, chrome://inspect for an app's WebView, Android Studio's
debugger, and `adb push` and `pull`. It needs a small helper, the npm
package `@undroid-run/bridge`, which listens on 127.0.0.1 only.

1. Run `npx @undroid-run/bridge` (Node 22.12 or later). It prints a pairing
   code such as `1234-5678`. The helper accepts pages from
   undroid.run and the local dev server (`http://127.0.0.1:8788`); for a
   page on another origin, add `--origin <the page's origin>`.
2. Type the code into the Computer row of the page's settings panel
   (`#computer-code`, then the Link button `#computer-link`), or ask the
   person to. A code works once, and the helper prints a new one after
   each pairing. After 5 wrong codes it prints a new one and refuses
   every code for 30 s.
3. Once `status().computer.link` is `linked`, run
   `adb connect 127.0.0.1:<computer.adbPort>` (47556 by default). The
   helper runs it by itself when it finds `adb`. `adb devices` then lists
   `127.0.0.1:47556 device`, and `adb root` works.

The browser keeps the pairing, so the page links again by itself after a
reload while the helper runs. Forget in the Computer row ends the pairing
and closes open adb connections.

Run the helper in its own process. If a script starts it in-process with
`startBridge()` from `scripts/bridge/server.mjs`, that process must not
call adb with `execFileSync` or `spawnSync`. While the sync call blocks
Node's event loop, the helper relays nothing: `adb devices` still lists
`device`, but `adb shell`, `push` and `install` hang until they time out.
Call adb with the async `execFile` or `spawn` instead.

`status().computer` has these fields:

| Field | Meaning |
| --- | --- |
| `link` | `off`: not paired. `linking`. `linked`. `no-helper`: paired, but the helper is not running. `permission`: Chrome waits for the person to allow this site to reach the local network. `denied`: they blocked it in the site settings. `busy`: another tab is linked to the helper. `forgotten`: the helper no longer knows this browser, so pair again. `lost`: the link dropped. |
| `adbPort` | The port for `adb connect 127.0.0.1:<adbPort>`, or `null`. |
| `internet` | `computer` when Android's internet goes through the helper, `site` when it goes through the site's relay. |
| `relayDropped` | `true` when the helper's relay went away while Android used it. Android has no internet until `reboot()`. |

When the page links before Android boots, Android's internet goes through
the helper too. The helper refuses this computer's own addresses, its LAN
and the private ranges.

## Errors

A failed call rejects with an `Error` whose `code` is one of these, and
whose message starts with the code.

| Code | Meaning |
| --- | --- |
| `NOT_READY` | The phone is not in a phase this tool needs. |
| `LOCKED` | Another tab owns the phone's data. |
| `BUSY` | A reboot, reset, restore or restart is running. |
| `TIMEOUT` | The command ran past its time limit and was stopped. |
| `BAD_ARGS` | An argument is missing, of the wrong type or out of range. |
| `GUEST_ERROR` | Android returned an error; the message has its output. |
| `DISABLED` | Agent tools are off in this browser. |
| `NEEDS_CONFIRM` | Pass the `confirm` value the tool asks for. |

## Latency

Measured in Playwright's Chromium on a 12-thread Mac. Smaller machines
are slower.

| Call | Time |
| --- | --- |
| `tap`, `key`, `swipe` start | under 0.1 s |
| `screenshot` | about 20 ms |
| `shell` with a short command | about 0.2 s |
| `logcat` | about 0.2 s |
| `launch` | 0.3 to 4 s |
| `ui_tree` | 3 to 5 s |
