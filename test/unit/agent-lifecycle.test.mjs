import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentError, createGate, createJobs, createQueue, createRegistry } from "../../web/agent/core.js";
import { createReadiness } from "../../web/agent/readiness.js";
import { defineTools } from "../../web/agent/tools.js";
import { pendingKey, setPending, peekPending, clearPending, runReset, restartPage, checkWebView, UNTRUSTED_KEY, markUntrusted, clearUntrusted, isUntrusted, scopedStorage } from "../../web/agent/lifecycle.js";

const is = (code) => (e) => e instanceof AgentError && e.code === code;
const flush = () => new Promise((r) => setImmediate(r));

function memoryStorage() {
	const map = new Map();
	return {
		map,
		getItem: (k) => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => map.set(k, String(v)),
		removeItem: (k) => map.delete(k),
	};
}

function deferred() {
	let resolve, reject;
	const promise = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function restartOptions(over = {}) {
	const order = [];
	const deferredReloads = [];
	const o = {
		gate: createGate(),
		sync: async () => {
			order.push("sync");
			return true;
		},
		needSync: true,
		mark: () => order.push("mark"),
		reload: () => order.push("reload"),
		defer: (fn) => deferredReloads.push(fn),
		...over,
	};
	const runDeferred = () => deferredReloads.splice(0).forEach((fn) => fn());
	return { o, order, runDeferred };
}

test("pending marker round-trips and a malformed one is dropped", () => {
	const s = memoryStorage();
	assert.equal(pendingKey("opfs"), "undroid:pending:opfs");
	assert.equal(peekPending(s, "opfs"), null);
	setPending(s, { kind: "reset", backend: "opfs" });
	assert.deepEqual(peekPending(s, "opfs"), { kind: "reset", backend: "opfs" });
	setPending(s, { kind: "restore", backend: "idb", name: "a", untrusted: true });
	assert.deepEqual(peekPending(s, "idb"), { kind: "restore", backend: "idb", name: "a", untrusted: true });
	for (const bad of ["{", "null", '{"kind":"wipe","backend":"opfs"}', '{"kind":"restore","backend":"opfs"}', '{"kind":"reset","backend":"idb"}']) {
		s.setItem(pendingKey("opfs"), bad);
		assert.equal(peekPending(s, "opfs"), null, bad);
		assert.equal(s.getItem(pendingKey("opfs")), null, bad);
	}
});

test("the TV's pending reset and trust marks leave the phone's alone", () => {
	const s = memoryStorage();
	const tv = scopedStorage(/** @type {any} */ (s), "tv:");
	setPending(tv, { kind: "reset", backend: "opfs" });
	markUntrusted(tv, "opfs");
	assert.equal(peekPending(s, "opfs"), null);
	assert.equal(isUntrusted(s, "opfs"), false);
	assert.deepEqual(peekPending(tv, "opfs"), { kind: "reset", backend: "opfs" });
	assert.equal(isUntrusted(tv, "opfs"), true);
});

test("the marker survives until cleared", () => {
	const s = memoryStorage();
	setPending(s, { kind: "reset", backend: "opfs" });
	assert.deepEqual(peekPending(s, "opfs"), { kind: "reset", backend: "opfs" });
	assert.deepEqual(peekPending(s, "opfs"), { kind: "reset", backend: "opfs" });
	clearPending(s, "opfs");
	assert.equal(peekPending(s, "opfs"), null);
});

test("a pending operation for the other backend is left alone", () => {
	const s = memoryStorage();
	setPending(s, { kind: "restore", backend: "opfs", name: "a", untrusted: false });
	assert.equal(peekPending(s, "idb"), null);
	setPending(s, { kind: "reset", backend: "idb" });
	clearPending(s, "idb");
	assert.deepEqual(peekPending(s, "opfs"), { kind: "restore", backend: "opfs", name: "a", untrusted: false });
});

test("runReset resets the current and every earlier version", async () => {
	const calls = [];
	await runReset({ resetDataDisk: async (o) => calls.push(o) }, { name: "redroid16-data", version: "preboot-3", earlier: ["preboot-2"] }, "idb");
	assert.deepEqual(calls, [
		{ name: "redroid16-data", version: "preboot-3", backend: "idb" },
		{ name: "redroid16-data", version: "preboot-2", backend: "idb" },
	]);
});

test("restartPage drains before it syncs, and marks only after a good sync", async () => {
	const { o, order, runDeferred } = restartOptions();
	const work = deferred();
	o.gate.admit(() => work.promise);
	const result = restartPage(o);
	await flush();
	assert.deepEqual(order, []);
	work.resolve();
	assert.deepEqual(await result, { reloading: true });
	assert.deepEqual(order, ["sync", "mark"]);
	runDeferred();
	assert.deepEqual(order, ["sync", "mark", "reload"]);
});

test("restartPage with a failed sync leaves no marker, reopens the gate and does not reload", async () => {
	for (const sync of [async () => false, async () => Promise.reject(new Error("worker gone"))]) {
		const { o, order, runDeferred } = restartOptions({ sync });
		await assert.rejects(restartPage(o), (e) => e instanceof AgentError && e.code === "GUEST_ERROR" && /could not write the disk/.test(e.message));
		runDeferred();
		assert.deepEqual(order, []);
		assert.equal(o.gate.closed, false);
	}
	const { o, order, runDeferred } = restartOptions({
		mark: () => {
			throw new Error("quota");
		},
	});
	await assert.rejects(restartPage(o), is("GUEST_ERROR"));
	runDeferred();
	assert.deepEqual(order, ["sync"]);
	assert.equal(o.gate.closed, false);
});

test("restartPage waits for the guest's sync before it writes the disks", async () => {
	const { o, order, runDeferred } = restartOptions();
	const guest = deferred();
	const result = restartPage({ ...o, syncGuest: () => guest.promise });
	await flush();
	assert.deepEqual(order, []);
	guest.resolve(true);
	assert.deepEqual(await result, { reloading: true });
	runDeferred();
	assert.deepEqual(order, ["sync", "mark", "reload"]);
});

test("restartPage with a failed guest sync leaves no marker, reopens the gate and does not reload", async (t) => {
	for (const syncGuest of [async () => false, async () => Promise.reject(new Error("exec failed"))]) {
		const { o, order, runDeferred } = restartOptions();
		await assert.rejects(restartPage({ ...o, syncGuest }), (e) => e instanceof AgentError && e.code === "GUEST_ERROR" && /could not write the disk/.test(e.message));
		runDeferred();
		assert.deepEqual(order, []);
		assert.equal(o.gate.closed, false);
	}
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const stuck = restartOptions();
	const failed = assert.rejects(restartPage({ ...stuck.o, syncGuest: () => new Promise(() => {}) }), is("GUEST_ERROR"));
	await flush();
	t.mock.timers.tick(30_000);
	await failed;
	stuck.runDeferred();
	assert.equal(stuck.o.gate.closed, false);
	assert.deepEqual(stuck.order, []);
});

test("restartPage for a reset goes on when sync fails", async () => {
	const { o, order, runDeferred } = restartOptions({ needSync: false, sync: async () => false });
	assert.deepEqual(await restartPage(o), { reloading: true });
	runDeferred();
	assert.deepEqual(order, ["mark", "reload"]);
});

test("new work during a restart gets BUSY, and so does a second restart", async () => {
	const { o, order, runDeferred } = restartOptions();
	const work = deferred();
	o.gate.admit(() => work.promise);
	const first = restartPage({ ...o, mark: () => order.push("first") });
	await flush();
	await assert.rejects(o.gate.admit(async () => {}), is("BUSY"));
	await assert.rejects(restartPage({ ...o, mark: () => order.push("second") }), is("BUSY"));
	work.resolve();
	await first;
	runDeferred();
	assert.deepEqual(order, ["sync", "first", "reload"]);
});

test("restartPage treats a sync that never settles as failed", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const never = () => new Promise(() => {});
	const reset = restartOptions({ needSync: false, sync: never });
	const done = restartPage(reset.o);
	await flush();
	t.mock.timers.tick(10_000);
	assert.deepEqual(await done, { reloading: true });
	reset.runDeferred();
	assert.deepEqual(reset.order, ["mark", "reload"]);

	const reboot = restartOptions({ sync: never });
	const failed = assert.rejects(restartPage(reboot.o), is("GUEST_ERROR"));
	await flush();
	t.mock.timers.tick(10_000);
	await failed;
	assert.equal(reboot.o.gate.closed, false);
	assert.deepEqual(reboot.order, []);
});

test("restartPage gives the SDK's sync its 10 s limit instead of the 3 s default", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const sdkSync = ({ timeout = 3000 } = {}) =>
		new Promise((resolve) => {
			const late = setTimeout(() => resolve(false), timeout);
			setTimeout(() => {
				clearTimeout(late);
				resolve(true);
			}, 5000);
		});
	const { o, order, runDeferred } = restartOptions({ sync: sdkSync });
	const done = restartPage(o);
	await flush();
	t.mock.timers.tick(5000);
	assert.deepEqual(await done, { reloading: true });
	runDeferred();
	assert.deepEqual(order, ["mark", "reload"]);
});

test("restartPage runs prepare only after it owns the gate, and a prepare error reopens it", async (t) => {
	const { o, order } = restartOptions();
	const work = deferred();
	o.gate.admit(() => work.promise);
	const result = restartPage({
		...o,
		prepare: async () => {
			order.push("prepare");
			throw new Error("store full");
		},
	});
	await flush();
	assert.deepEqual(order, []);
	work.resolve();
	await assert.rejects(result, is("GUEST_ERROR"));
	assert.deepEqual(order, ["prepare"]);
	assert.equal(o.gate.closed, false);

	t.mock.timers.enable({ apis: ["setTimeout"] });
	const stuck = restartOptions({ prepare: () => new Promise(() => {}) });
	const failed = assert.rejects(restartPage(stuck.o), is("GUEST_ERROR"));
	await flush();
	t.mock.timers.tick(60_000);
	await failed;
	assert.equal(stuck.o.gate.closed, false);
	assert.deepEqual(stuck.order, []);
});

test("restartPage stops waiting after the gate's limit", async () => {
	const { o, order, runDeferred } = restartOptions({ gate: createGate({ maxWaitMs: 20 }) });
	o.gate.admit(() => new Promise(() => {}));
	assert.deepEqual(await restartPage(o), { reloading: true, waited: 1 });
	runDeferred();
	assert.deepEqual(order, ["sync", "mark", "reload"]);
});

function setup({ phase = "ready", exec = undefined } = {}) {
	const readiness = createReadiness({ now: () => 0, newId: (() => {
		let n = 0;
		return () => `b${++n}`;
	})() });
	if (phase !== "loading") readiness.set("kernel");
	if (phase === "booting" || phase === "ready") readiness.set("booting");
	if (phase === "ready") readiness.markReady(readiness.bootId);
	const commands = [];
	const clock = { t: 0 };
	const jobs = createJobs();
	const gate = createGate();
	const local = memoryStorage();
	const ui = [];
	const deps = {
		exec:
			exec ??
			(async (cmd) => {
				commands.push(cmd);
				return { exitCode: 0, signal: null, stdout: "", stderr: "" };
			}),
		queue: createQueue(),
		jobs,
		gate,
		readiness,
		now: () => clock.t,
		screen: { width: 540, height: 960, dpi: 240, exact: false },
		machine: () => ({ cpus: 4, mem: 2048, net: true, storage: "opfs" }),
		agentEnabled: () => true,
		quota: async () => null,
		computer: () => ({ kind: "off", internet: "site", relayDropped: false }),
		camera: () => ({ source: "scene", state: "idle", stream: null }),
		evdev: () => undefined,
		sleep: async (ms) => {
			clock.t += ms;
		},
		capture: async () => ({}),
		sync: async () => true,
		reload: () => ui.push(["reload"]),
		defer: (fn) => fn(),
		local,
		ui: {
			restarting: (text) => ui.push(["restarting", text]),
			say: (text) => ui.push(["say", text]),
			ready: () => ui.push(["ready"]),
		},
	};
	const registry = createRegistry({ jobs, gate, isEnabled: () => true, phase: () => readiness.phase, holdsLock: () => true });
	defineTools(registry, deps);
	return { registry, deps, commands, readiness, local, ui, gate, jobs, clock };
}

test("factory_reset without confirm is NEEDS_CONFIRM and sets no marker", async () => {
	const { registry, local, ui, gate } = setup();
	await assert.rejects(registry.call("factory_reset", {}), is("NEEDS_CONFIRM"));
	await assert.rejects(registry.call("factory_reset", { confirm: "yes" }), is("NEEDS_CONFIRM"));
	assert.equal(local.map.size, 0);
	assert.deepEqual(ui, []);
	assert.equal(gate.closed, false);
	assert.deepEqual(await registry.call("factory_reset", { confirm: "erase" }), { reloading: true });
	assert.deepEqual(JSON.parse(local.getItem(pendingKey("opfs"))), { kind: "reset", backend: "opfs" });
	assert.deepEqual(ui, [["reload"]]);
});

test("reboot syncs and reloads without a marker", async () => {
	const { registry, local, ui } = setup({ phase: "kernel" });
	assert.deepEqual(await registry.call("reboot", {}), { reloading: true });
	assert.equal(local.map.size, 0);
	assert.deepEqual(ui, [["reload"]]);
});

test("reboot runs the guest's sync before it writes the disks, and stops when that fails", async () => {
	const order = [];
	const exec = async (cmd) => {
		order.push(cmd);
		return { exitCode: 0, signal: null, stdout: "", stderr: "" };
	};
	const { registry, deps, ui } = setup({ exec });
	deps.sync = async () => {
		order.push("disks");
		return true;
	};
	assert.deepEqual(await registry.call("reboot", {}), { reloading: true });
	assert.deepEqual(order, ["sync", "disks"]);
	assert.deepEqual(ui, [["reload"]]);

	const failing = setup({ exec: async () => ({ exitCode: 1, signal: null, stdout: "", stderr: "sync: I/O error" }) });
	await assert.rejects(failing.registry.call("reboot", {}), is("GUEST_ERROR"));
	assert.deepEqual(failing.ui, []);
	assert.equal(failing.gate.closed, false);
});

test("reboot skips the guest's sync before Android has a shell and after the kernel exits", async () => {
	const noShell = [new AgentError("NOT_READY", "Android has not started yet"), Object.assign(new Error("kwtty: the kernel exited"), { code: "ECONNABORTED" })];
	for (const error of noShell) {
		const { registry, ui } = setup({ phase: "kernel", exec: async () => Promise.reject(error) });
		assert.deepEqual(await registry.call("reboot", {}), { reloading: true });
		assert.deepEqual(ui, [["reload"]]);
	}
});

function restartExec(polls) {
	const commands = [];
	let firstPid = null;
	const exec = async (cmd) => {
		commands.push(cmd);
		if (firstPid && cmd.includes("pidof system_server") && !cmd.includes("get-started-user-state")) {
			const held = firstPid;
			firstPid = null;
			return held;
		}
		if (cmd.includes("get-started-user-state")) return { exitCode: 0, signal: null, stdout: polls.shift() ?? "", stderr: "" };
		if (cmd.includes("pidof system_server")) return { exitCode: 0, signal: null, stdout: "100\n", stderr: "" };
		return { exitCode: 0, signal: null, stdout: "", stderr: "" };
	};
	return {
		exec,
		commands,
		holdFirstPid(promise) {
			firstPid = promise;
		},
	};
}

test("restart_android restarts zygote and waits for a new system_server", async () => {
	const fake = restartExec(["100|ready\n", "|\n", "200|\n", "200|ready\n"]);
	const { registry, readiness, ui, jobs } = setup({ exec: fake.exec });
	const before = readiness.bootId;
	const { jobId } = await registry.call("restart_android", {});
	const view = await jobs.wait(jobId, 25);
	assert.equal(view.state, "done", JSON.stringify(view));
	assert.equal(readiness.phase, "ready");
	assert.notEqual(readiness.bootId, before);
	assert.ok(fake.commands.some((c) => c.includes("setprop ctl.restart zygote")));
	assert.deepEqual(ui, [["restarting", "Restarting Android…"], ["ready"]]);
});

test("restart_android stays restarting until user 0 is ready on the new system_server", async () => {
	const fake = restartExec(["200|\n", "200|\n", "200|ready\n"]);
	const { registry, readiness, jobs } = setup({ exec: fake.exec });
	const { jobId } = await registry.call("restart_android", {});
	assert.equal((await jobs.wait(jobId, 25)).state, "done");
	assert.equal(fake.commands.filter((c) => c.includes("get-started-user-state")).length, 3);
	assert.equal(readiness.phase, "ready");
});

test("a second restart_android while one runs gets BUSY", async () => {
	const fake = restartExec(["200|ready\n"]);
	const held = deferred();
	fake.holdFirstPid(held.promise);
	const { registry, jobs } = setup({ exec: fake.exec });
	const { jobId } = await registry.call("restart_android", {});
	await flush();
	await assert.rejects(registry.call("restart_android", {}), is("BUSY"));
	held.resolve({ exitCode: 0, signal: null, stdout: "100\n", stderr: "" });
	assert.equal((await jobs.wait(jobId, 25)).state, "done");
	assert.ok(await registry.call("restart_android", {}).then((r) => r.jobId));

	const polling = restartExec([]);
	const p = setup({ exec: polling.exec });
	p.deps.sleep = () => new Promise(() => {});
	await p.registry.call("restart_android", {});
	await flush();
	await flush();
	assert.equal(p.readiness.phase, "restarting");
	await assert.rejects(p.registry.call("restart_android", {}), is("BUSY"));

	const booting = setup({ phase: "booting" });
	await assert.rejects(booting.registry.call("restart_android", {}), is("NOT_READY"));
});

test("a restart_android refused by a closed gate does not block the next one", async () => {
	const fake = restartExec(["200|ready\n"]);
	const { registry, gate, jobs } = setup({ exec: fake.exec });
	const prepare = deferred();
	const held = restartPage({ gate, sync: async () => true, needSync: true, prepare: () => prepare.promise, reload: () => {}, defer: () => {} });
	await flush();
	await assert.rejects(registry.call("restart_android", {}), is("BUSY"));
	prepare.reject(new Error("stop"));
	await assert.rejects(held, is("GUEST_ERROR"));
	const { jobId } = await registry.call("restart_android", {});
	assert.equal((await jobs.wait(jobId, 25)).state, "done");
});

test("restart_android gives up after 300 s and reports the error", async () => {
	const fake = restartExec([]);
	const { registry, readiness, jobs } = setup({ exec: fake.exec });
	const { jobId } = await registry.call("restart_android", {});
	const view = await jobs.wait(jobId, 25);
	assert.equal(view.state, "failed");
	assert.equal(view.error?.code, "TIMEOUT");
	assert.equal(readiness.phase, "error");
});

test("shell frees the queue at its host deadline even when exec never settles", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let calls = 0;
	const { registry } = setup({
		exec: (cmd) => {
			calls++;
			return calls === 1 ? new Promise(() => {}) : Promise.resolve({ exitCode: 0, signal: null, stdout: cmd.includes("echo second") ? "second\n" : "", stderr: "" });
		},
	});
	const first = assert.rejects(registry.call("shell", { cmd: "sleep 999", timeoutS: 5 }), is("TIMEOUT"));
	const second = registry.call("shell", { cmd: "echo second" });
	await flush();
	assert.equal(calls, 1);
	t.mock.timers.tick(35_000);
	await first;
	await flush();
	assert.equal((await second).stdout, "second\n");
});


function webViewExec({ system = false, paths = [] } = {}) {
	const commands = [];
	const exec = async (cmd) => {
		commands.push(cmd);
		if (cmd.includes("list packages -s com.android.webview")) return { exitCode: 0, stdout: system ? "package:com.android.webview\n" : "", stderr: "" };
		if (cmd.includes("package path com.android.webview")) {
			const p = paths.shift();
			return p ? { exitCode: 0, stdout: `package:${p}\n`, stderr: "" } : { exitCode: 1, stdout: "", stderr: "" };
		}
		if (cmd.includes("list packages -u com.android.webview")) return { exitCode: 0, stdout: paths.shift() ? "package:com.android.webview\n" : "", stderr: "" };
		if (cmd.includes("package uninstall com.android.webview")) return { exitCode: 0, stdout: "Success\n", stderr: "" };
		return { exitCode: 0, stdout: "", stderr: "" };
	};
	return { exec, commands, uninstalls: () => commands.filter((c) => c.includes("package uninstall com.android.webview")).length };
}

test("checkWebView removes a non-system com.android.webview and asks again", async () => {
	const fake = webViewExec({ paths: ["/data/app/~~x==/com.android.webview-y==/base.apk"] });
	const r = await checkWebView(fake.exec);
	assert.equal(r.ok, true);
	assert.equal(r.removed, true);
	assert.equal(fake.uninstalls(), 1);
	assert.ok(fake.commands.every((c) => c.includes("nsenter")));
});

test("checkWebView fails when the package stays", async () => {
	const fake = webViewExec({ paths: ["/data/app/a/base.apk", "/data/app/a/base.apk"] });
	assert.equal((await checkWebView(fake.exec)).ok, false);
});

test("checkWebView removes a WebView installed only for another Android user", async () => {
	let installed = true;
	const commands = [];
	const exec = async (cmd) => {
		commands.push(cmd);
		const ok = { exitCode: 0, signal: null, stdout: "", stderr: "" };
		if (cmd.includes("package path com.android.webview")) return { ...ok, exitCode: 1 };
		if (cmd.includes("list packages -u com.android.webview")) return { ...ok, stdout: installed ? "package:com.android.webview\n" : "" };
		if (cmd.includes("package uninstall com.android.webview")) {
			installed = false;
			return { ...ok, stdout: "Success\n" };
		}
		return ok;
	};
	const r = await checkWebView(exec);
	assert.deepEqual([r.ok, r.removed], [true, true]);
	assert.equal(commands.filter((c) => c.includes("package uninstall com.android.webview") && !c.includes("--user")).length, 1);
});

test("checkWebView keeps a system one", async () => {
	const fake = webViewExec({ system: true, paths: ["/system/app/WebView/WebView.apk"] });
	const r = await checkWebView(fake.exec);
	assert.deepEqual([r.ok, r.removed], [true, false]);
	assert.equal(fake.uninstalls(), 0);
});

test("checkWebView fails closed when the package manager does not answer", async () => {
	const ok = { exitCode: 0, signal: null, stdout: "", stderr: "" };
	const answers = [
		["timeout", { exitCode: 124, signal: null, stdout: "", stderr: "" }],
		["no service", { exitCode: 20, signal: null, stdout: "", stderr: "cmd: Can't find service: package\n" }],
		["odd output", { exitCode: 0, signal: null, stdout: "Error: try again\n", stderr: "" }],
	];
	for (const [label, answer] of answers) {
		const exec = async (cmd) => (cmd.includes("list packages -u") ? answer : ok);
		await assert.rejects(checkWebView(exec), is("GUEST_ERROR"), `known: ${label}`);
		const listFails = async (cmd) => (cmd.includes("list packages -s") ? answer : ok);
		await assert.rejects(checkWebView(listFails), is("GUEST_ERROR"), `system: ${label}`);
	}
	let lists = 0;
	const afterUninstall = async (cmd) => {
		if (!cmd.includes("list packages -u")) return ok;
		lists++;
		return lists === 1 ? { ...ok, stdout: "package:com.android.webview\n" } : answers[0][1];
	};
	await assert.rejects(checkWebView(afterUninstall), is("GUEST_ERROR"), "after uninstall");
});

test("the untrusted list keeps one entry per backend", () => {
	const s = memoryStorage();
	assert.equal(UNTRUSTED_KEY, "undroid:untrusted-data");
	assert.equal(isUntrusted(s, "opfs"), false);
	markUntrusted(s, "opfs");
	markUntrusted(s, "idb");
	markUntrusted(s, "opfs");
	assert.deepEqual(JSON.parse(s.getItem(UNTRUSTED_KEY)), ["opfs", "idb"]);
	clearUntrusted(s, "opfs");
	assert.equal(isUntrusted(s, "opfs"), false);
	assert.equal(isUntrusted(s, "idb"), true);
	clearUntrusted(s, "idb");
	assert.equal(s.getItem(UNTRUSTED_KEY), null);
	s.setItem(UNTRUSTED_KEY, "{bad");
	assert.equal(isUntrusted(s, "opfs"), false);
});
