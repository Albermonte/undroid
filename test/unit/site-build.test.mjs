// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

const pageBin = () => {
	const block = /const pageBin = \[([^\]]*)\]/.exec(read("scripts/build-site.mjs"));
	assert.ok(block, "pageBin not found");
	return [...block[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
};

const relativeImports = (source) =>
	[...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g)].map((m) => m[1]);

test("the build copies the camera folder", () => {
	assert.ok(pageBin().includes("camera"));
});

test("every folder web/android.js imports from is copied by the build", () => {
	const copied = new Set([...pageBin(), "sdk", "wland"]);
	const imports = relativeImports(read("web/android.js"));
	assert.ok(imports.length > 0);
	const missing = imports.filter((spec) => !copied.has(posix.normalize(spec).split("/")[0]));
	assert.deepEqual(missing, []);
});

test("camera modules import only their own folder and the SDK", () => {
	const files = readdirSync(new URL("web/camera/", root)).filter((f) => f.endsWith(".js"));
	assert.ok(files.length > 0);
	const stray = [];
	for (const file of files) {
		for (const spec of relativeImports(read(`web/camera/${file}`))) {
			const target = posix.join("camera", spec);
			if (!target.startsWith("camera/") && !target.startsWith("sdk/")) stray.push(`${file}: ${spec}`);
		}
	}
	assert.deepEqual(stray, []);
});
