import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "undroid-alpine-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "web"));
	mkdirSync(join(root, "scripts"));
	mkdirSync(join(root, "distros"));
	mkdirSync(join(root, "node_modules/unkernel"), { recursive: true });
	writeFileSync(join(root, "web/android.js"), 'const DISTRO = "/distros/alpine.erofs";');
	copyFileSync(new URL("../../scripts/fetch-alpine.mjs", import.meta.url), join(root, "scripts/fetch-alpine.mjs"));
	const published = join(root, "download/alpine.erofs");
	mkdirSync(join(root, "download"));
	writeFileSync(published, "fixture");
	writeFileSync(join(root, "node_modules/unkernel/package.json"), JSON.stringify({ name: "unkernel", type: "module", exports: { "./node": "./node.mjs" } }));
	writeFileSync(join(root, "node_modules/unkernel/node.mjs"), `export const fetchDistro = async () => ${JSON.stringify(published)};`);
	return { root, published, dest: join(root, "distros/alpine.erofs") };
}

const run = (root) => execFileSync(process.execPath, [join(root, "scripts/fetch-alpine.mjs")], { encoding: "utf8" });

test("fetch-alpine replaces a dangling distros symlink", (t) => {
	const { root, published, dest } = fixture(t);
	symlinkSync(join(root, "removed-cache/alpine.erofs"), dest);

	run(root);

	assert.equal(readlinkSync(dest), published);
});

test("fetch-alpine replaces a regular file and an existing link", (t) => {
	const { root, published, dest } = fixture(t);
	writeFileSync(dest, "old");
	run(root);
	assert.equal(lstatSync(dest).isSymbolicLink(), true);
	run(root);
	assert.equal(readlinkSync(dest), published);
});

test("start checks local images before serving and leaves custom builds alone", (t) => {
	const { root, dest, published } = fixture(t);
	for (const file of ["start.mjs", "images.mjs"]) {
		copyFileSync(new URL(`../../scripts/${file}`, import.meta.url), join(root, "scripts", file));
	}
	writeFileSync(join(root, "scripts/serve.mjs"), 'console.log("server started");');
	mkdirSync(join(root, "bin"));
	writeFileSync(join(root, "bin/pnpm"), '#!/bin/sh\n[ "$1 $2" = "install --frozen-lockfile" ]\n', { mode: 0o755 });
	const start = () => spawnSync(process.execPath, ["scripts/start.mjs"], {
		cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}` },
	});
	const pin = { size: 6, sha256: createHash("sha256").update("kernel").digest("hex") };
	writeFileSync(join(root, "images.json"), JSON.stringify({ files: { "kernel.wasm": pin } }));
	mkdirSync(join(root, "run"));
	const kernel = join(root, "run/kernel.wasm");
	writeFileSync(kernel, "custom");
	const stale = start();
	assert.equal(stale.status, 1);
	assert.match(stale.stderr, /kernel\.wasm.*move/i);
	assert.doesNotMatch(stale.stdout, /server started/);
	assert.equal(readFileSync(kernel, "utf8"), "custom");

	writeFileSync(kernel, "kernel");
	const ready = start();
	assert.equal(ready.status, 0, ready.stderr);
	assert.equal(readlinkSync(dest), published);
	assert.match(ready.stdout, /server started/);
});
