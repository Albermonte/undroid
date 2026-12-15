import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AgentError, createGate, createJobs, createQueue, createRegistry } from "../../web/agent/core.js";
import { createReadiness } from "../../web/agent/readiness.js";
import { defineTools, VERSION } from "../../web/agent/tools.js";

const is = (code) => (e) => e instanceof AgentError && e.code === code;

function setup({ phase = "ready", results = [], bound = true, evdev = undefined, extra = {} } = {}) {
	const readiness = createReadiness({ now: () => 0, newId: () => "b1" });
	if (phase === "ready") {
		readiness.set("kernel");
		readiness.set("booting");
		readiness.markReady("b1");
	} else if (phase !== "loading") {
		readiness.set(phase);
	}
	const commands = [];
	const clock = { t: 1000 };
	const jobs = createJobs();
	const picks = [];
	const sets = [];
	let hasImage = false;
	const deps = {
		exec: async (cmd, opts) => {
			if (!bound) throw new AgentError("NOT_READY", "no VM yet");
			commands.push({ cmd, opts });
			clock.t += 7;
			return { exitCode: 0, signal: null, stdout: "", stderr: "", ...results.shift() };
		},
		queue: createQueue(),
		jobs,
		readiness,
		now: () => clock.t,
		screen: { width: 540, height: 960, dpi: 240, exact: false },
		machine: () => ({ cpus: 4, mem: 2048, net: "1", storage: bound ? "opfs" : null }),
		agentEnabled: () => true,
		quota: async () => ({ usage: 1, quota: 2 }),
		computer: () => ({ kind: "off", internet: "site", relayDropped: false }),
		camera: () => ({ source: "scene", state: "idle", stream: null }),
		cameraSwitch: {
			picks,
			pick: (kind) => picks.push(kind),
			state: () => ({ source: picks.at(-1) ?? "scene", state: "idle", stream: null }),
		},
		cameraImage: { sets, set: (bitmap) => (sets.push(bitmap), (hasImage = true)), has: () => hasImage },
		decodeImage: async (file) => ({ decoded: file.name }),
		evdev: () => evdev,
		sleep: async () => {},
		capture: async (o) => ({ image: "data:image/png;base64,", width: 10, height: 20, scale: 1, o }),
		uploads: new Map(),
		installer: { installQueued: async () => ({ ok: true, name: "x.apk", pkg: "com.x", output: "Success" }) },
		fetch: async () => new Response("apk"),
		...extra,
	};
	const registry = createRegistry({
		jobs,
		gate: createGate(),
		isEnabled: () => true,
		phase: () => readiness.phase,
		holdsLock: () => phase !== "locked",
	});
	defineTools(registry, deps);
	return { registry, deps, commands, readiness };
}

test("shell runs inside Android under the guest timeout and caps output", async () => {
	const { registry, commands } = setup({ results: [{ stdout: "x".repeat(1025) }] });
	const r = await registry.call("shell", { cmd: "getprop ro.build.version.sdk", timeoutS: 5, maxBytes: 1024 });
	assert.equal(commands.length, 1);
	assert.ok(commands[0].cmd.includes("sleep 5"));
	assert.ok(commands[0].cmd.includes("setsid"));
	assert.ok(commands[0].cmd.includes(`/system/bin/sh -c 'getprop ro.build.version.sdk'`));
	assert.ok(commands[0].opts.signal instanceof AbortSignal);
	assert.equal(r.stdout.length, 1024);
	assert.equal(r.truncated, true);
	assert.equal(r.exitCode, 0);
	assert.equal(r.ms, 7);
});

test("shell returns exit codes 3 and 124 from the command itself", async () => {
	const { registry } = setup({ results: [{ exitCode: 3, stderr: "" }, { exitCode: 124, stderr: "" }] });
	assert.equal((await registry.call("shell", { cmd: "exit 3" })).exitCode, 3);
	assert.equal((await registry.call("shell", { cmd: "exit 124" })).exitCode, 124);
});

test("shell maps the no-init marker to NOT_READY and the timeout marker to TIMEOUT", async () => {
	const { registry } = setup({
		results: [{ exitCode: 3, stderr: "__UNDROID_NOINIT__" }, { exitCode: 124, stderr: "__UNDROID_TIMEOUT__\n" }],
	});
	await assert.rejects(registry.call("shell", { cmd: "true" }), is("NOT_READY"));
	await assert.rejects(registry.call("shell", { cmd: "sleep 99" }), is("TIMEOUT"));
});

test("shell keeps a signal-killed result and strips marks from stderr", async () => {
	const { registry } = setup({ results: [{ exitCode: null, signal: 9, stderr: "oops\n" }] });
	const r = await registry.call("shell", { cmd: "true" });
	assert.equal(r.exitCode, null);
	assert.equal(r.signal, 9);
	assert.equal(r.stderr, "oops\n");
});

test("shell validates its arguments", async () => {
	const { registry } = setup();
	await assert.rejects(registry.call("shell", {}), is("BAD_ARGS"));
	await assert.rejects(registry.call("shell", { cmd: "x".repeat(8193) }), is("BAD_ARGS"));
	await assert.rejects(registry.call("shell", { cmd: "true", timeoutS: 601 }), is("BAD_ARGS"));
	await assert.rejects(registry.call("shell", { cmd: "true", maxBytes: 100 }), is("BAD_ARGS"));
});

test("status works in every phase, including idle and locked, before exec is bound", async () => {
	for (const phase of ["loading", "idle", "locked", "error", "ready"]) {
		const { registry } = setup({ phase, bound: false });
		const s = await registry.call("status");
		assert.equal(s.phase, phase);
		assert.deepEqual(s.screen, { width: 540, height: 960, dpi: 240, exact: false });
		assert.equal(s.cpus, 4);
		assert.equal(s.agentTools, true);
		assert.deepEqual(s.storageQuota, { usage: 1, quota: 2 });
		for (const key of ["bootId", "bootSecs", "lastError", "mem", "net", "storage"]) assert.ok(key in s, key);
		assert.deepEqual(s.computer, { link: "off", adbPort: null, internet: "site", relayDropped: false });
	}
});

test("status answers without the storage quota when the browser never estimates it", async (t) => {
	const { registry } = setup({ extra: { quota: () => new Promise(() => {}) } });
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const status = registry.call("status");
	await new Promise((r) => setImmediate(r));
	t.mock.timers.tick(5000);
	const s = await status;
	assert.equal(s.storageQuota, null);
	assert.equal(s.phase, "ready");
});

test("status includes the camera", async () => {
	const { registry } = setup();
	assert.deepEqual((await registry.call("status")).camera, { source: "scene", state: "idle", stream: null });
});

test("camera_source picks a source and returns the camera status", async () => {
	const { registry, deps } = setup({ phase: "idle" });
	const s = await registry.call("camera_source", { source: "webcam" });
	assert.deepEqual(deps.cameraSwitch.picks, ["webcam"]);
	assert.deepEqual(s, { source: "webcam", state: "idle", stream: null });
});

test("camera_source rejects image when there is none, and bad sources", async () => {
	const { registry, deps } = setup();
	await assert.rejects(registry.call("camera_source", { source: "image" }), is("BAD_ARGS"));
	await assert.rejects(registry.call("camera_source", { source: "mirror" }), is("BAD_ARGS"));
	await assert.rejects(registry.call("camera_source", {}), is("BAD_ARGS"));
	assert.deepEqual(deps.cameraSwitch.picks, []);
});

test("camera_source takes a staged image, removes the upload and picks image", async () => {
	const { registry, deps } = setup();
	deps.uploads.set("u1", new File(["png"], "card.png", { type: "image/png" }));
	await registry.call("camera_source", { source: "image", uploadId: "u1" });
	assert.deepEqual(deps.cameraImage.sets, [{ decoded: "card.png" }]);
	assert.equal(deps.uploads.has("u1"), false);
	assert.deepEqual(deps.cameraSwitch.picks, ["image"]);
	await registry.call("camera_source", { source: "image" });
	assert.deepEqual(deps.cameraSwitch.picks, ["image", "image"]);
});

test("camera_source rejects an unknown upload, a file that is not an image and an image that does not decode", async () => {
	const { registry, deps } = setup({
		extra: {
			decodeImage: async () => {
				throw new Error("bad data");
			},
		},
	});
	deps.uploads.set("u1", new File(["x"], "a.apk", { type: "application/vnd.android.package-archive" }));
	deps.uploads.set("u2", new File(["x"], "broken.png", { type: "image/png" }));
	await assert.rejects(registry.call("camera_source", { source: "image", uploadId: "u9" }), is("BAD_ARGS"));
	await assert.rejects(registry.call("camera_source", { source: "image", uploadId: "u1" }), is("BAD_ARGS"));
	await assert.rejects(registry.call("camera_source", { source: "image", uploadId: "u2" }), is("BAD_ARGS"));
	assert.equal(deps.uploads.has("u1"), true);
	assert.deepEqual(deps.cameraSwitch.picks, []);
	assert.deepEqual(deps.cameraImage.sets, []);
});

test("status reports the computer link and the adb port to connect to", async () => {
	const { registry } = setup({
		extra: { computer: () => ({ kind: "linked", adbPort: 47556, internet: "computer", relayDropped: false }) },
	});
	const s = await registry.call("status");
	assert.deepEqual(s.computer, { link: "linked", adbPort: 47556, internet: "computer", relayDropped: false });
});

test("wait_ready returns status once ready, and status with phase booting after its timeout", async (t) => {
	const ready = setup();
	assert.equal((await ready.registry.call("wait_ready")).phase, "ready");

	const booting = setup({ phase: "booting" });
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const waiting = booting.registry.call("wait_ready", { timeoutS: 2 });
	await new Promise((r) => setImmediate(r));
	t.mock.timers.tick(2000);
	assert.equal((await waiting).phase, "booting");
	await assert.rejects(booting.registry.call("wait_ready", { timeoutS: 26 }), is("BAD_ARGS"));
});

test("job reports a job tool's state", async () => {
	const { registry, deps } = setup();
	const { jobId } = deps.jobs.start("x", async () => 5);
	await new Promise((r) => setImmediate(r));
	assert.deepEqual(await registry.call("job", { jobId }), { jobId, name: "x", state: "done", result: 5 });
	await assert.rejects(registry.call("job", { jobId: "nope" }), is("BAD_ARGS"));
});

test("VERSION is the package version", () => {
	const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
	assert.equal(VERSION, pkg.version);
});

function fakeEvdev() {
	const calls = [];
	return {
		calls,
		moveTo: (x, y) => calls.push(["moveTo", x, y]),
		tabletButton: (b, down) => calls.push(["tabletButton", b, down]),
		key: (code, down) => calls.push(["key", code, down]),
	};
}

test("launch resolves the launcher activity then starts it", async () => {
	const { registry, commands } = setup({
		results: [
			{ stdout: "com.android.settings/.Settings\n" },
			{ stdout: "Status: ok\nLaunchState: COLD\nActivity: com.android.settings/.Settings\nTotalTime: 812\nWaitTime: 815\nComplete\n" },
		],
	});
	assert.deepEqual(await registry.call("launch", { pkg: "com.android.settings" }), {
		component: "com.android.settings/.Settings",
		totalTimeMs: 812,
	});
	assert.ok(commands[0].cmd.includes("resolve-activity --brief -c android.intent.category.LAUNCHER"));
	assert.ok(commands[1].cmd.includes("am start -W -n"));
});

test("launch falls back to a TV app's leanback launcher activity", async () => {
	const { registry, commands } = setup({
		results: [{ stdout: "No activity found\n" }, { stdout: "com.tv/.Main\n" }, { stdout: "TotalTime: 9\n" }],
	});
	assert.deepEqual(await registry.call("launch", { pkg: "com.tv" }), { component: "com.tv/.Main", totalTimeMs: 9 });
	assert.ok(commands[1].cmd.includes("-c android.intent.category.LEANBACK_LAUNCHER"));
});

test("launch with an activity skips the resolve and refuses an app without one", async () => {
	const named = setup({ results: [{ stdout: "TotalTime: 5\n" }] });
	assert.deepEqual(await named.registry.call("launch", { pkg: "com.a", activity: ".Main" }), {
		component: "com.a/.Main",
		totalTimeMs: 5,
	});
	assert.equal(named.commands.length, 1);
	const none = setup({ results: [{ stdout: "No activity found\n" }] });
	await assert.rejects(none.registry.call("launch", { pkg: "com.none" }), is("BAD_ARGS"));
});

test("pkg arguments with shell characters are refused", async () => {
	const { registry, commands } = setup();
	for (const { name, args } of [
		{ name: "launch", args: { pkg: "a;b" } },
		{ name: "launch", args: { pkg: "com.a", activity: "x;y" } },
		{ name: "stop_app", args: { pkg: "$(x)" } },
		{ name: "uninstall", args: { pkg: "a b" } },
		{ name: "open_uri", args: { uri: "https://example.com", pkg: "a|b" } },
		{ name: "logcat", args: { pkg: "a&b" } },
		{ name: "crashes", args: { pkg: "a'b" } },
	]) {
		await assert.rejects(
			registry.call(name, args),
			(e) => e instanceof AgentError && e.code === "BAD_ARGS" && /is not (a package|an activity) name/.test(e.message),
			name,
		);
	}
	assert.equal(commands.length, 0);
});

test("key needs exactly one of key and code", async () => {
	const evdev = fakeEvdev();
	const { registry } = setup({ evdev });
	await assert.rejects(registry.call("key", {}), is("BAD_ARGS"));
	await assert.rejects(registry.call("key", { key: "back", code: 4 }), is("BAD_ARGS"));
	await registry.call("key", { key: "back" });
	await registry.call("key", { code: 30 });
	assert.deepEqual(evdev.calls, [
		["key", 158, true],
		["key", 158, false],
		["key", 30, true],
		["key", 30, false],
	]);
});

test("recents goes through input keyevent, since the keyboard device has no KEY_APPSELECT", async () => {
	const evdev = fakeEvdev();
	const { registry, commands } = setup({ evdev });
	assert.deepEqual(await registry.call("key", { key: "recents" }), { ok: true });
	assert.deepEqual(evdev.calls, []);
	assert.equal(commands.length, 1);
	assert.ok(commands[0].cmd.includes("/system/bin/sh -c 'input keyevent 187'"));
});

test("key codes above the keyboard device's last key are refused", async () => {
	const evdev = fakeEvdev();
	const { registry } = setup({ evdev });
	await assert.rejects(registry.call("key", { code: 245 }), is("BAD_ARGS"));
	await registry.call("key", { code: 244 });
	assert.deepEqual(evdev.calls, [
		["key", 244, true],
		["key", 244, false],
	]);
});

test("type_text sends ASCII through evdev and reports the rest as not typed", async () => {
	const evdev = fakeEvdev();
	const { registry, commands } = setup({ evdev });
	assert.deepEqual(await registry.call("type_text", { text: "hé" }), { typed: 1, notTyped: ["é"] });
	assert.deepEqual(evdev.calls, [
		["key", 35, true],
		["key", 35, false],
	]);
	assert.equal(commands.length, 0);
});

test("input tools need the input device", async () => {
	const { registry } = setup();
	await assert.rejects(registry.call("tap", { x: 1, y: 1 }), is("NOT_READY"));
	const evdev = fakeEvdev();
	const ok = setup({ evdev });
	assert.deepEqual(await ok.registry.call("tap", { x: 0, y: 0 }), { ok: true });
	await assert.rejects(ok.registry.call("tap", { x: 540, y: 0 }), is("BAD_ARGS"));
	assert.deepEqual(await ok.registry.call("swipe", { x1: 0, y1: 0, x2: 10, y2: 10, ms: 50 }), { ok: true });
	assert.deepEqual(await ok.registry.call("long_press", { x: 1, y: 1 }), { ok: true });
});

test("ui_tree reports a failed dump as GUEST_ERROR", async () => {
	const { registry, commands } = setup({ results: [{ exitCode: 1, stdout: "ERROR: could not get idle state.\n" }] });
	await assert.rejects(
		registry.call("ui_tree"),
		(e) => e instanceof AgentError && e.code === "GUEST_ERROR" && e.message.includes("could not get idle state"),
	);
	assert.ok(commands[0].cmd.includes("sleep 90"));
});

test("ui_tree retries a dump that finds no window yet", async () => {
	const xml = `<hierarchy><node text="OK" resource-id="" class="B" content-desc="" clickable="true" bounds="[1,2][3,4]" /></hierarchy>`;
	const noRoot = { stdout: "ERROR: null root node returned by UiTestAutomationBridge.\n" };
	const { registry, commands } = setup({ results: [noRoot, noRoot, { stdout: xml }] });
	assert.equal((await registry.call("ui_tree")).nodes.length, 1);
	assert.equal(commands.length, 3);
	const stuck = setup({ results: [noRoot, noRoot, noRoot, { stdout: xml }] });
	await assert.rejects(stuck.registry.call("ui_tree"), (e) => e instanceof AgentError && /null root node/.test(e.message));
	assert.equal(stuck.commands.length, 3);
});

test("ui_tree parses the dump", async () => {
	const xml = `UI hierchary dumped to: /data/local/tmp/undroid-ui.xml\n<hierarchy><node text="OK" resource-id="" class="B" content-desc="" clickable="true" bounds="[1,2][3,4]" /></hierarchy>`;
	const { registry } = setup({ results: [{ stdout: xml }] });
	const tree = await registry.call("ui_tree", { maxNodes: 5 });
	assert.equal(tree.nodes.length, 1);
	assert.deepEqual(tree.nodes[0].bounds, [1, 2, 3, 4]);
});

test("logcat returns lines and turns tags into filters", async () => {
	const { registry, commands } = setup({ results: [{ stdout: "a\nb\n" }] });
	assert.deepEqual(await registry.call("logcat", { tags: "ActivityTaskManager, Zygote", lines: 50 }), {
		lines: ["a", "b"],
		truncated: false,
	});
	const inner = (s) => s.replaceAll("'", `'\\''`);
	assert.ok(commands[0].cmd.includes(inner(`'ActivityTaskManager':V 'Zygote':V '*:S'`)));
	assert.ok(commands[0].cmd.includes("| tail -n 50"));
});

test("crashes parses the three sections", async () => {
	const { registry } = setup({ results: [{ exitCode: 1, stdout: "=== crash\nboom\n=== anr\n=== tombstones\ntombstone_00\n" }] });
	assert.deepEqual(await registry.call("crashes"), { crash: ["boom"], anr: [], tombstones: ["tombstone_00"] });
});

test("app commands fail as GUEST_ERROR on a non-zero exit", async () => {
	const { registry } = setup({
		results: [{ exitCode: 0 }, { exitCode: 1, stdout: "Failure [DELETE_FAILED_INTERNAL_ERROR]\n" }, { exitCode: 0, stdout: "Status: ok\nActivity: com.a/.View\n" }],
	});
	assert.deepEqual(await registry.call("stop_app", { pkg: "com.a" }), { ok: true });
	assert.deepEqual(await registry.call("uninstall", { pkg: "com.a" }), {
		ok: false,
		output: "Failure [DELETE_FAILED_INTERNAL_ERROR]",
	});
	assert.deepEqual(await registry.call("open_uri", { uri: "https://example.com/a b" }), { component: "com.a/.View" });
});

test("screenshot passes its defaults to capture and runs from the kernel phase", async () => {
	const { registry } = setup({ phase: "kernel" });
	const shot = await registry.call("screenshot");
	assert.deepEqual(shot.o, { maxEdge: 1024, format: "jpeg", quality: 0.8 });
	await assert.rejects(registry.call("screenshot", { maxEdge: 100 }), is("BAD_ARGS"));
	await assert.rejects(registry.call("screenshot", { format: "gif" }), is("BAD_ARGS"));
});

function recordingInstaller(result = { ok: true, name: "x.apk", pkg: "com.x", output: "Success" }) {
	const calls = [];
	return {
		calls,
		installQueued: async (file, ...rest) => {
			calls.push({ file, rest });
			return { ...result, name: file.name };
		},
	};
}

test("install_apk needs exactly one of uploadId and url", async () => {
	const { registry } = setup();
	await assert.rejects(registry.call("install_apk", {}), is("BAD_ARGS"));
	await assert.rejects(registry.call("install_apk", { uploadId: "u1", url: "https://example.com/a.apk" }), is("BAD_ARGS"));
	await assert.rejects(registry.call("install_apk", { uploadId: "u9" }), is("BAD_ARGS"));
});

test("install_apk refuses a non-http URL", async () => {
	const { registry } = setup();
	for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:application/zip,x", "not a url"]) {
		await assert.rejects(registry.call("install_apk", { url }), is("BAD_ARGS"), url);
	}
});

test("install_apk never passes the webview role and fetches without credentials", async () => {
	const installer = recordingInstaller();
	const fetched = [];
	const { registry, deps } = setup({
		extra: {
			installer,
			fetch: async (url, init) => {
				fetched.push({ url, init });
				return new Response("apk");
			},
		},
	});
	deps.uploads.set("u1", new File(["a"], "a.apk"));
	for (const args of [{ uploadId: "u1" }, { url: "https://example.com/dl/My%20App.apk?x=1" }]) {
		const { jobId } = await registry.call("install_apk", args);
		const view = await deps.jobs.wait(jobId, 25);
		assert.equal(view.state, "done", JSON.stringify(view));
		assert.deepEqual(view.result, { ok: true, pkg: "com.x", output: "Success" });
	}
	assert.deepEqual(installer.calls.map((c) => c.rest), [[], []]);
	assert.equal(installer.calls[1].file.name, "My App.apk");
	assert.deepEqual({ credentials: fetched[0].init.credentials, mode: fetched[0].init.mode }, { credentials: "omit", mode: "cors" });
});

test("install_apk fails its job with the package manager's reason, and a fetch failure names CORS", async () => {
	const { registry, deps } = setup({
		extra: {
			installer: recordingInstaller({ ok: false, name: "", pkg: null, output: "Failure [INSTALL_FAILED_NO_MATCHING_ABIS]" }),
			fetch: async (url) => {
				if (url.includes("blocked")) throw new TypeError("Failed to fetch");
				return new Response("apk");
			},
		},
	});
	const failed = await deps.jobs.wait((await registry.call("install_apk", { url: "https://example.com/a.apk" })).jobId, 25);
	assert.equal(failed.state, "failed");
	assert.equal(failed.error?.code, "GUEST_ERROR");
	assert.match(failed.error?.message ?? "", /INSTALL_FAILED_NO_MATCHING_ABIS/);
	const blocked = await deps.jobs.wait((await registry.call("install_apk", { url: "https://blocked.example/a.apk" })).jobId, 25);
	assert.equal(blocked.error?.code, "GUEST_ERROR");
	assert.match(blocked.error?.message ?? "", /CORS/);
});

test("install_apk gives up on a download that does not finish in 600 s", async (t) => {
	const signals = [];
	const { registry, deps } = setup({
		extra: {
			fetch: (url, init) => {
				signals.push(init.signal);
				return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
			},
		},
	});
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { jobId } = await registry.call("install_apk", { url: "https://example.com/a.apk" });
	for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
	t.mock.timers.tick(600_000);
	for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
	const job = await deps.jobs.wait(jobId, 0);
	assert.equal(job.state, "failed", JSON.stringify(job));
	assert.equal(job.error?.code, "GUEST_ERROR");
	assert.match(job.error?.message ?? "", /600 s/);
	assert.equal(signals[0]?.aborted, true);
});

test("uploads lists staged files and install removes the used one", async () => {
	const { registry, deps } = setup({ phase: "booting", extra: { installer: recordingInstaller() } });
	deps.uploads.set("u1", new File(["ab"], "a.apk"));
	deps.uploads.set("u2", new File(["abc"], "b.apkm"));
	assert.deepEqual(await registry.call("uploads"), [
		{ uploadId: "u1", name: "a.apk", size: 2 },
		{ uploadId: "u2", name: "b.apkm", size: 3 },
	]);
	await assert.rejects(registry.call("install_apk", { uploadId: "u1" }), is("NOT_READY"));
	const ready = setup({ extra: { installer: recordingInstaller(), uploads: deps.uploads } });
	await ready.deps.jobs.wait((await ready.registry.call("install_apk", { uploadId: "u1" })).jobId, 25);
	assert.deepEqual(await ready.registry.call("uploads"), [{ uploadId: "u2", name: "b.apkm", size: 3 }]);
});

test("consequential tools are the destructive ones plus shell, install_apk, reboot and restart_android", () => {
	const names = setup().registry.list().filter((t) => t.consequential || t.destructive).map((t) => t.name).sort();
	assert.deepEqual(names, ["checkpoint_delete", "checkpoint_restore", "factory_reset", "install_apk", "reboot", "restart_android", "shell", "uninstall"]);
});

test("tools that return text from Android, apps or files are marked untrusted", () => {
	const names = setup().registry.list().filter((t) => t.untrustedContent).map((t) => t.name).sort();
	assert.deepEqual(names, ["checkpoint_list", "crashes", "job", "logcat", "screenshot", "shell", "ui_tree", "uninstall", "uploads"]);
});
