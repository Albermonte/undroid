import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchGuestFiles } from "../../web/guest-files.js";

const FILES = {
	"android-init.sh": new TextEncoder().encode("#!/bin/sh\necho init\n"),
	"empty.sh": new Uint8Array(0),
	"audio.primary.undroid.so.gz": Uint8Array.from({ length: 1500 }, (_, i) => (i * 131 + 7) & 255),
	"one-block.sh": new Uint8Array(512).fill(0x61),
};

const serve = (files) => async (url) => {
	const name = url.replace(/^\.\/scripts\//, "");
	if (!(name in files)) return new Response("not found", { status: 404 });
	return new Response(files[name]);
};

const busybox = spawnSync("busybox", ["true"]).error ? null : "busybox";
const extractors = [{ bin: "tar", args: [] }, ...(busybox ? [{ bin: busybox, args: ["tar"] }] : [])];

for (const { bin, args } of extractors) {
	test(`the guest files arrive whole and executable (${[bin, ...args].join(" ")} -x)`, async (t) => {
		const archive = await fetchGuestFiles(Object.keys(FILES), serve(FILES));
		const dir = mkdtempSync(join(tmpdir(), "undroid-guest-files-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const r = spawnSync(bin, [...args, "-x", "-f", "-", "-C", dir], { input: archive });
		assert.equal(r.status, 0, String(r.stderr));
		for (const [name, data] of Object.entries(FILES)) {
			assert.deepEqual(new Uint8Array(readFileSync(join(dir, name))), data, name);
			assert.equal(statSync(join(dir, name)).mode & 0o777, 0o755, name);
		}
	});
}

test("a guest file the server does not have stops the copy", async () => {
	await assert.rejects(fetchGuestFiles(["android-init.sh", "gone.sh"], serve(FILES)), { message: "./scripts/gone.sh: HTTP 404" });
});
