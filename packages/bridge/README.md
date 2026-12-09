# @undroid-run/bridge

[Undroid](https://undroid.run) runs Android 16 in a browser tab. This helper
lets the `adb` on your computer reach that Android, so Android Studio's
debugger, `jdb`, chrome://inspect for WebViews, `adb install`, `push` and
`pull` work as they do with an emulator.

```sh
npx @undroid-run/bridge
```

It needs Node 22.12 or later, and it prints a pairing code:

```
Undroid bridge on 127.0.0.1:47555. Pairing code: 1234-5678
adb: 127.0.0.1:47556 (runs /usr/local/bin/adb connect once a page links)
```

Open https://undroid.run, then enter the code in the Computer row of the
settings panel. Chrome asks to let the site reach your local network; allow
it. When `adb` is on your PATH, the helper runs
`adb connect 127.0.0.1:47556` for you:

```sh
$ adb devices
127.0.0.1:47556	device
```

The browser keeps the pairing, so later visits link by themselves while the
helper runs. Forget in the Computer row ends it.

## What it does

- Each adb connection to port 47556 goes through the linked page to adbd in
  Android. adbd listens only there, so apps inside Android cannot reach it.
- When the page links before Android boots, Android's internet goes through
  the helper too. It refuses this computer's own addresses, its LAN and the
  private ranges.
- It listens on 127.0.0.1 only and accepts pages from https://undroid.run.
  The pairing token is stored as a hash in `~/.config/undroid/bridge.json`.

Any program on this computer can use the adb port while the helper runs,
and gets root in that Android, as with an emulator's adb port. Do not run it
on a computer you share with people you do not trust.

## Options

| Option | Default | |
| --- | --- | --- |
| `--port N` | 47555 | Port the page links to. The code then ends in `@N`. |
| `--adb-port N` | 47556 | Port for `adb connect`. |
| `--origin URL` | | Also accept pages from this origin. Repeatable. |
| `--block CIDR` | | Also refuse these addresses in the relay. Repeatable. |
| `--state FILE` | `~/.config/undroid/bridge.json` | Where pairings are kept. |
| `--adb PATH`, `--no-adb` | `adb` on the PATH | Which adb to run `connect` with, or none. |
| `--forget-all` | | Forget every paired browser, then exit. |
