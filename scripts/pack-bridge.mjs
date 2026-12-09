// SPDX-License-Identifier: MIT
// Assembles the @undroid-run/bridge npm package: the helper's files at their repo
// paths, packages/bridge's package.json and README, and the license.
//   node scripts/pack-bridge.mjs [OUT_DIR]   (default .build/bridge)
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FROM_REPO = [
	"scripts/bridge.mjs",
	"scripts/bridge/adb.mjs",
	"scripts/bridge/auth.mjs",
	"scripts/bridge/local-block.mjs",
	"scripts/bridge/server.mjs",
	"scripts/wisp-node.mjs",
	"cloudflare/ip.js",
	"cloudflare/wisp.js",
	"LICENSE",
];
const FROM_PACKAGE = ["package.json", "README.md"];

/** Writes the package into `out`, replacing what was there. */
export function packBridge(out) {
	rmSync(out, { recursive: true, force: true });
	const copy = (from, to) => {
		mkdirSync(dirname(to), { recursive: true });
		copyFileSync(from, to);
	};
	for (const f of FROM_REPO) copy(join(root, f), join(out, f));
	for (const f of FROM_PACKAGE) copy(join(root, "packages/bridge", f), join(out, f));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const out = resolve(process.argv[2] ?? join(root, ".build/bridge"));
	packBridge(out);
	console.log(`@undroid-run/bridge package in ${out}`);
}
