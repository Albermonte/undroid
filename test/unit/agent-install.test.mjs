import { test } from "node:test";
import assert from "node:assert/strict";
import { createGate } from "../../web/agent/core.js";
import { createReadiness } from "../../web/agent/readiness.js";
import { createInstaller } from "../../web/agent/install.js";

const flush = () => new Promise((r) => setImmediate(r));
const A1 = "package:/data/app/~~a==/com.a-1==/base.apk=com.a";
const A2 = "package:/data/app/~~c==/com.a-2==/base.apk=com.a";
const B = "package:/data/app/~~b==/com.b-2==/base.apk=com.b";

function deferred() {
	let resolve;
	const promise = new Promise((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

function readyReadiness() {
	const r = createReadiness({ now: () => 0, newId: () => "b1" });
	r.set("kernel");
	r.set("booting");
	r.markReady("b1");
	return r;
}

function fakeAndroid({ lists = [], installOutput = "Success", installExit = 0 } = {}) {
	const commands = [];
	const holds = [];
	const exec = async (cmd) => {
		commands.push(cmd);
		if (cmd.includes("cmd package list packages -f -3")) return { exitCode: 0, stdout: lists.shift() ?? "", stderr: "" };
		if (cmd.startsWith("cat >> ") && holds.length) await holds.shift();
		if (cmd.startsWith("/mnt/host/android-install.sh")) return { exitCode: installExit, stdout: installOutput, stderr: "" };
		return { exitCode: 0, stdout: "", stderr: "" };
	};
	return { exec, commands, holdNextCopy: (p) => holds.push(p) };
}

function setup(o = {}) {
	const android = fakeAndroid(o);
	const said = [];
	const gate = o.gate ?? createGate();
	const readiness = o.readiness ?? readyReadiness();
	const installer = createInstaller({ exec: android.exec, readiness, gate, say: (msg) => said.push(msg), chunk: 4 });
	return { installer, said, gate, readiness, ...android };
}

const apk = (name = "app.apk", bytes = 6) => new File([new Uint8Array(bytes).fill(7)], name);
const copies = (commands) => commands.filter((c) => c.startsWith("cat >> "));

test("installQueued returns the package of a new app", async () => {
	const { installer, commands, said } = setup({ lists: [A1, `${A1}\n${B}`] });
	assert.deepEqual(await installer.installQueued(apk()), { ok: true, name: "app.apk", pkg: "com.b", output: "Success" });
	assert.equal(copies(commands).length, 2);
	assert.ok(said.includes("Installed app.apk"));
});

test("installQueued returns the updated package when another app is present", async () => {
	const { installer } = setup({ lists: [`${A1}\n${B}`, `${A2}\n${B}`] });
	assert.equal((await installer.installQueued(apk())).pkg, "com.a");
});

test("an unknown extension and a failed install resolve ok:false with the existing messages", async () => {
	const unknown = setup();
	const r = await unknown.installer.installQueued(apk("notes.txt"));
	assert.equal(r.ok, false);
	assert.match(r.output, /not an Android app/);
	assert.equal(unknown.commands.length, 0);
	const abi = setup({ installExit: 1, installOutput: "Failure [INSTALL_FAILED_NO_MATCHING_ABIS: x]" });
	const failed = await abi.installer.installQueued(apk());
	assert.equal(failed.ok, false);
	assert.equal(failed.pkg, null);
	assert.match(failed.output, /INSTALL_FAILED_NO_MATCHING_ABIS/);
	assert.ok(abi.said.some((m) => /arm64-v8a/.test(m)));
});

test("installs run one at a time in order, from every caller", async () => {
	const { installer, commands, holdNextCopy, said } = setup();
	const held = deferred();
	holdNextCopy(held.promise);
	const first = installer.installQueued(apk("one.apk"));
	const second = installer.installQueued(apk("two.apk"), { webview: true });
	await flush();
	assert.equal(copies(commands).length, 1);
	assert.equal(commands.filter((c) => c.startsWith("/mnt/host/android-install.sh")).length, 0);
	held.resolve();
	await Promise.all([first, second]);
	const done = said.filter((m) => m.startsWith("Installed"));
	assert.deepEqual(done, ["Installed one.apk", "Installed two.apk"]);
	const installs = commands.filter((c) => c.startsWith("/mnt/host/android-install.sh"));
	assert.ok(!installs[0].endsWith(" webview") && installs[1].endsWith(" webview"));
});

test("an install waits for ready, then runs", async () => {
	const readiness = createReadiness({ now: () => 0, newId: () => "b1" });
	readiness.set("kernel");
	readiness.set("booting");
	const { installer, commands, said } = setup({ readiness });
	const done = installer.installQueued(apk());
	await flush();
	assert.equal(commands.length, 0);
	assert.ok(said.includes("app.apk: waiting for Android to finish starting…"));
	readiness.markReady("b1");
	assert.equal((await done).ok, true);
	assert.ok(commands.length > 0);
});

test("an install after the gate closed resolves ok:false and copies nothing", async () => {
	const gate = createGate();
	await gate.close();
	const { installer, commands, said } = setup({ gate });
	const r = await installer.installQueued(apk());
	assert.equal(r.ok, false);
	assert.match(r.output, /the phone is restarting/);
	assert.equal(commands.length, 0);
	assert.ok(said.includes("app.apk: not installed: the phone is restarting"));
});

test("closing the gate during an install lets it finish and cancels the next one", async () => {
	const { installer, commands, gate, holdNextCopy } = setup();
	const held = deferred();
	holdNextCopy(held.promise);
	const first = installer.installQueued(apk("one.apk"));
	const second = installer.installQueued(apk("two.apk"));
	await flush();
	const closed = gate.close();
	held.resolve();
	assert.equal((await first).ok, true);
	await closed;
	const r = await second;
	assert.equal(r.ok, false);
	assert.match(r.output, /the phone is restarting/);
	assert.equal(copies(commands).length, 2);
	assert.equal(commands.filter((c) => c.startsWith("/mnt/host/android-install.sh")).length, 1);
});

test("the webview role reaches the script only when asked", async () => {
	const { installer, commands } = setup();
	await installer.installQueued(apk());
	await installer.installQueued(apk("webview.apk"), { webview: true });
	const installs = commands.filter((c) => c.startsWith("/mnt/host/android-install.sh"));
	assert.equal(installs.length, 2);
	assert.ok(!installs[0].endsWith(" webview"));
	assert.ok(installs[1].endsWith(" webview"));
});
