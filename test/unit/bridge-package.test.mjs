import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packBridge } from "../../scripts/pack-bridge.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function packed() {
	const out = join(mkdtempSync(join(tmpdir(), "undroid-bridge-")), "pkg");
	packBridge(out);
	return out;
}

const sources = (dir) =>
	readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() && /\.m?js$/.test(e.name))
		.map((e) => join(e.parentPath, e.name));

test("the package is @undroid-run/bridge, runs from its bin and needs only ws", () => {
	const out = packed();
	const pkg = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
	assert.equal(pkg.name, "@undroid-run/bridge");
	assert.equal(pkg.type, "module");
	assert.equal(pkg.license, "MIT");
	assert.deepEqual(pkg.dependencies, { ws: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).devDependencies.ws });
	const bin = join(out, pkg.bin["undroid-bridge"]);
	assert.match(readFileSync(bin, "utf8"), /^#!\/usr\/bin\/env node\n/);
});

test("every relative import in the package resolves inside it", () => {
	const out = packed();
	for (const file of sources(out)) {
		for (const [, spec] of readFileSync(file, "utf8").matchAll(/^import\s[^"']*["'](\.{1,2}\/[^"']+)["']/gm)) {
			const target = resolve(dirname(file), spec);
			assert.ok(existsSync(target), `${relative(out, file)} imports ${spec}, which is not in the package`);
			assert.ok(!relative(out, target).startsWith(".."), `${relative(out, file)} imports ${spec} from outside the package`);
		}
	}
});

test("npm would publish only the helper, its README and the license", () => {
	const out = packed();
	const [report] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: out, encoding: "utf8" }));
	assert.deepEqual(report.files.map((f) => f.path).sort(), [
		"LICENSE",
		"README.md",
		"cloudflare/ip.js",
		"cloudflare/wisp.js",
		"package.json",
		"scripts/bridge.mjs",
		"scripts/bridge/adb.mjs",
		"scripts/bridge/auth.mjs",
		"scripts/bridge/local-block.mjs",
		"scripts/bridge/server.mjs",
		"scripts/wisp-node.mjs",
	]);
});

test("the packaged helper starts and prints a pairing code", { timeout: 15_000 }, async () => {
	const out = packed();
	mkdirSync(join(out, "node_modules"));
	symlinkSync(join(root, "node_modules/ws"), join(out, "node_modules/ws"), "dir");
	const state = join(mkdtempSync(join(tmpdir(), "undroid-bridge-state-")), "bridge.json");
	const pkg = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
	const child = spawn(process.execPath, [join(out, pkg.bin["undroid-bridge"]), "--port", "0", "--adb-port", "0", "--no-adb", "--state", state], {
		stdio: ["ignore", "pipe", "pipe"],
	});
	let text = "";
	child.stdout.on("data", (d) => (text += d));
	child.stderr.on("data", (d) => (text += d));
	try {
		for (const end = Date.now() + 10_000; !/Pairing code: \d{4}-\d{4}/.test(text) && child.exitCode === null && Date.now() < end; ) {
			await new Promise((r) => setTimeout(r, 50));
		}
		assert.match(text, /^Undroid bridge on 127\.0\.0\.1:\d+\. Pairing code: \d{4}-\d{4}/);
	} finally {
		child.kill("SIGTERM");
	}
});
