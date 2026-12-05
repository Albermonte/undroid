import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridge } from "../../scripts/bridge/server.mjs";
import { bridgeClient } from "./bridge-client.mjs";

const ORIGIN = "http://127.0.0.1:8788";
const CLI = new URL("../../scripts/bridge.mjs", import.meta.url).pathname;

const forgetAll = (port, statePath) =>
	new Promise((resolve) => {
		execFile(process.execPath, [CLI, "--forget-all", "--port", String(port), "--state", statePath], (error, stdout, stderr) =>
			resolve({ code: error ? error.code : 0, stdout, stderr }));
	});
const tokens = (statePath) => JSON.parse(readFileSync(statePath, "utf8")).tokens;

test("--forget-all refuses while a helper runs on that port, and forgets once it stops", async () => {
	const statePath = join(mkdtempSync(join(tmpdir(), "bridge-")), "b.json");
	const b = await startBridge({ wsPort: 0, adbPort: 0, origins: [ORIGIN], statePath, adb: null });
	await bridgeClient(b.wsPort, ORIGIN).pair(b.code());
	const refused = await forgetAll(b.wsPort, statePath);
	assert.notEqual(refused.code, 0);
	assert.match(refused.stderr, /running/);
	assert.equal(tokens(statePath).length, 1);
	const port = b.wsPort;
	await b.close();
	const done = await forgetAll(port, statePath);
	assert.equal(done.code, 0, done.stderr);
	assert.deepEqual(tokens(statePath), []);
});
