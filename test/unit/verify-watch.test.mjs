import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = new URL("../../docker/android-verify-watch.sh", import.meta.url).pathname;

/** Runs the watcher on a fake Android root: inotifyd adds `newDir` under data/app, then reports one packages.list change. */
function watch(newDir, packagesList) {
	const dir = mkdtempSync(join(tmpdir(), "verify-watch-"));
	const root = join(dir, "android"), state = join(dir, "state"), bin = join(dir, "bin"), log = join(dir, "nsenter.log");
	for (const d of [join(root, "data/system"), join(root, "data/app/~~old/com.other.app-AAAAAAAAAAAAAAAAAAAAAA=="), state, bin]) mkdirSync(d, { recursive: true });
	writeFileSync(join(root, "data/system/packages.list"), packagesList);
	const fake = (name, body) => {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	};
	fake("inotifyd", `root=\${2%/data/system:y}\nmkdir -p "$root/data/app/${newDir}"\nprintf 'y\\t%s\\tpackages.list\\n' "$root/data/system"`);
	fake("ps", `echo "PID COMMAND"\necho "1 /system/bin/init second_stage"`);
	fake("nsenter", `echo "$@" >> "${log}"\necho Success`);
	return new Promise((resolve) => {
		execFile("sh", [SCRIPT, root, state], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }, (error, stdout) => {
			let compiled = "";
			try {
				compiled = readFileSync(log, "utf8");
			} catch {}
			resolve({ error, stdout, compiled });
		});
	});
}

const LIST = "com.example.app 10100 1 /data/user/0/com.example.app default:targetSdkVersion=36 3003 0 1\ncom.release.app 10101 0 /data/user/0/com.release.app default:targetSdkVersion=36 3003 0 1\n";

test("a debuggable app is verified whatever its code directory's random suffix holds", async () => {
	for (const suffix of ["Ab3xYzQ9kLmN0pQrStUvWg==", "Ab3-xYz_Q9kLmN0pQrSt-g=="]) {
		const r = await watch(`~~r4nd/com.example.app-${suffix}`, LIST);
		assert.equal(r.error, null);
		assert.match(r.compiled, /cmd package compile -m verify com\.example\.app$/m, suffix);
		assert.match(r.stdout, /verify-watch: com\.example\.app verified in \d+ s/, suffix);
	}
});

test("an app that is not debuggable is left alone", async () => {
	const r = await watch("~~r4nd/com.release.app-Ab3-xYzQ9kLmN0pQrStUvWg==", LIST);
	assert.equal(r.compiled, "");
	assert.doesNotMatch(r.stdout, /verified/);
});
