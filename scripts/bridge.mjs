#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Undroid's computer link: real adb into Undroid, and Android's internet
// through this computer. Run it, then enter its code in the page's
// Computer row.
//   npx @undroid-run/bridge [--port N] [--adb-port N] [--origin URL]... [--block CIDR]...
//               [--state FILE] [--adb PATH | --no-adb] [--forget-all]
import { accessSync, constants } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { parseArgs } from "node:util";
import { createAuth } from "./bridge/auth.mjs";
import { DEFAULT_ADB_PORT, DEFAULT_ORIGINS, DEFAULT_WS_PORT, startBridge } from "./bridge/server.mjs";

const { values: opt } = parseArgs({
	options: {
		port: { type: "string", default: String(DEFAULT_WS_PORT) },
		"adb-port": { type: "string", default: String(DEFAULT_ADB_PORT) },
		origin: { type: "string", multiple: true, default: [] },
		block: { type: "string", multiple: true, default: [] },
		state: { type: "string", default: join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "undroid", "bridge.json") },
		adb: { type: "string" },
		"no-adb": { type: "boolean", default: false },
		"forget-all": { type: "boolean", default: false },
	},
});

const origins = [...DEFAULT_ORIGINS, ...opt.origin];
const answers = (port) =>
	new Promise((resolve) => {
		const socket = connect(port, "127.0.0.1");
		socket.once("connect", () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("error", () => resolve(false));
	});

if (opt["forget-all"]) {
	if (await answers(Number(opt.port))) {
		console.error(`A helper is running on 127.0.0.1:${opt.port}. Stop it (Ctrl-C), then run --forget-all again.`);
		process.exit(1);
	}
	createAuth({ statePath: opt.state, origins }).revokeAll();
	console.log("Forgot every browser.");
	process.exit(0);
}

function onPath(name) {
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		try {
			accessSync(join(dir, name), constants.X_OK);
			return join(dir, name);
		} catch {}
	}
	return null;
}

const adb = opt["no-adb"] ? null : opt.adb ?? onPath("adb");
const bridge = await startBridge({
	wsPort: Number(opt.port),
	adbPort: Number(opt["adb-port"]),
	origins,
	statePath: opt.state,
	blocks: opt.block,
	adb,
	log: (line) => console.log(`[bridge] ${line}`),
}).catch((e) => {
	console.error(e.message);
	process.exit(1);
});
console.log(`Undroid bridge on 127.0.0.1:${bridge.wsPort}. Pairing code: ${bridge.code()}`);
console.log(`adb: 127.0.0.1:${bridge.adbPort}${adb ? ` (runs ${adb} connect once a page links)` : " (adb not found: run adb connect yourself)"}`);
const stop = () => void bridge.close().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
