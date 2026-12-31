import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentError, createGate } from "../../web/agent/core.js";
import { createReadiness } from "../../web/agent/readiness.js";
import { createInstaller, installFailureText } from "../../web/agent/install.js";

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

test("report gets a fixed failure reason and the install time, never the package or the output", async () => {
	const run = async (o, file, opts) => {
		const reports = [];
		const android = fakeAndroid(o);
		let t = 0;
		const exec = async (cmd) => {
			t += 500;
			return android.exec(cmd);
		};
		const installer = createInstaller({
			exec,
			readiness: o.readiness ?? readyReadiness(),
			gate: o.gate ?? createGate(),
			say: () => {},
			chunk: 4,
			now: () => t,
			report: (r) => reports.push(r),
		});
		await installer.installQueued(file, opts);
		await flush();
		return reports[0];
	};
	const ok = await run({ lists: [A1, `${A1}\n${B}`] }, apk());
	assert.deepEqual(ok, { ok: true, reason: null, extension: "apk", sizeMb: 0, webview: false, seconds: 3 });
	assert.equal((await run({}, apk("notes.txt"))).reason, "not_an_app");
	assert.equal((await run({ installExit: 1, installOutput: "Failure [INSTALL_FAILED_NO_MATCHING_ABIS: x]" }, apk())).reason, "install_failed_no_matching_abis");
	assert.equal((await run({ installExit: 1, installOutput: "Failure [INSTALL_PARSE_FAILED_NOT_APK: /data/local/tmp/secret.apk]" }, apk())).reason, "install_parse_failed_not_apk");
	assert.equal((await run({ installExit: 1, installOutput: "something odd at /data/local/tmp/x" }, apk())).reason, "install_failed");
	assert.equal((await run({ installExit: 1, installOutput: "Failure [writing INSTALL_FAILED_PROJECT_CEDAR.apk: write failed]" }, apk())).reason, "install_failed");
	assert.equal((await run({ installExit: 1, installOutput: "Failure [INSTALL_FAILED_PROJECT_CEDAR: x]" }, apk())).reason, "install_failed");
	assert.equal((await run({}, apk("notes.txt"))).seconds, null);
	const closed = createGate();
	await closed.close();
	assert.equal((await run({ gate: closed }, apk())).reason, "restarting");
	const stopped = createReadiness({ now: () => 0, newId: () => "b1" });
	stopped.set("error");
	assert.equal((await run({ readiness: stopped }, apk())).reason, "android_not_started");
	const copyFails = fakeAndroid();
	const reports = [];
	const installer = createInstaller({
		exec: async (cmd) => (cmd.startsWith("cat >> ") ? { exitCode: 1, stdout: "", stderr: "No space left on device" } : copyFails.exec(cmd)),
		readiness: readyReadiness(),
		gate: createGate(),
		say: () => {},
		chunk: 4,
		report: (r) => reports.push(r),
	});
	await installer.installQueued(apk());
	await flush();
	assert.equal(reports[0].reason, "copy_failed");
	assert.equal(typeof reports[0].seconds, "number");
});

test("the install time leaves out the wait for Android to start", async () => {
	let t = 0;
	const reports = [];
	const readiness = createReadiness({ now: () => 0, newId: () => "b1" });
	readiness.set("kernel");
	readiness.set("booting");
	const android = fakeAndroid({ lists: [A1, `${A1}\n${B}`] });
	const installer = createInstaller({
		exec: async (cmd) => {
			t += 500;
			return android.exec(cmd);
		},
		readiness,
		gate: createGate(),
		say: () => {},
		chunk: 4,
		now: () => t,
		report: (r) => reports.push(r),
	});
	const done = installer.installQueued(apk());
	await flush();
	t += 60_000;
	readiness.markReady("b1");
	await done;
	await flush();
	assert.equal(reports[0].seconds, 3);
});

test("an install that throws still reports how long it ran", async () => {
	let t = 0;
	const reports = [];
	const android = fakeAndroid({ lists: [A1, A1] });
	const installer = createInstaller({
		exec: async (cmd) => {
			t += 500;
			if (cmd.startsWith("/mnt/host/android-install.sh")) {
				t += 42_000;
				throw new AgentError("TIMEOUT", "command timed out");
			}
			return android.exec(cmd);
		},
		readiness: readyReadiness(),
		gate: createGate(),
		say: () => {},
		chunk: 4,
		now: () => t,
		report: (r) => reports.push(r),
	});
	const result = await installer.installQueued(apk());
	await flush();
	assert.equal(result.ok, false);
	assert.equal(reports[0].reason, "error");
	assert.equal(reports[0].seconds, 44.5);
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

test("installFailureText says Android's refusals in plain words", () => {
	/** @type {[string, RegExp][]} */
	const plain = [
		["Failure [INSTALL_FAILED_NO_MATCHING_ABIS: Failed to extract native libraries, res=-113]", /arm64-v8a/],
		["Failure [INSTALL_FAILED_MISSING_SHARED_LIBRARY: Package x requires unavailable shared library com.google.android.maps; failing!]", /system library .*microG/],
		["Failure [INSTALL_FAILED_OLDER_SDK: Requires newer sdk version #37 (current version is #36)]", /newer Android/],
		["Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]", /no room/],
		["Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package com.a signatures do not match newer version; ignoring!]", /signed by someone else/],
		["Failure [INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected: Update version code 1 is older than current 2]", /newer version of this app/],
		["Failure [INSTALL_FAILED_DEPRECATED_SDK_VERSION: App package must target at least SDK version 24, but found 23]", /made for Android 6 or older/],
		["Failure [INSTALL_FAILED_TEST_ONLY: installPackageLI]", /test build/],
		["Failure [INSTALL_PARSE_FAILED_NO_CERTIFICATES: Failed collecting certificates]", /cannot read this file as an app/],
		["Failure [INSTALL_PARSE_FAILED_BAD_PACKAGE_NAME: Invalid manifest package: must have at least one '.' separator]", /cannot read this file as an app/],
	];
	for (const [out, want] of plain) assert.match(installFailureText(out), want, out);
});

test("installFailureText keeps a refusal it has no words for", () => {
	assert.equal(installFailureText("Failure [INSTALL_FAILED_ABORTED: User rejected permissions]"), "Failure [INSTALL_FAILED_ABORTED: User rejected permissions]");
	assert.equal(installFailureText("Failure [Android is still booting]"), "Failure [Android is still booting]");
});

test("a refused install says why in plain words and keeps Android's text", async () => {
	const output = "Failure [INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected]";
	const { installer, said } = setup({ installExit: 1, installOutput: output });
	const r = await installer.installQueued(apk());
	assert.equal(r.output, output);
	assert.ok(said.includes("app.apk: not installed: a newer version of this app is already installed"), said.join("\n"));
});

test("an app installed without its game data is not called not installed", async () => {
	const output = "Failure [the app is installed, but not all of its game data: cp: x]";
	const { installer, said } = setup({ installExit: 3, installOutput: output });
	const r = await installer.installQueued(apk("game.xapk"));
	assert.equal(r.ok, false);
	assert.ok(said.includes(`game.xapk: ${output}`), said.join("\n"));
});
