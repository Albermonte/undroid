import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeKwsparse } from "unkernel";
import { AgentError, createGate, createJobs, createQueue, createRegistry } from "../../web/agent/core.js";
import { createReadiness } from "../../web/agent/readiness.js";
import { defineTools } from "../../web/agent/tools.js";
import { encodeHeader, readHeader, FORMAT } from "../../web/agent/checkpoint-file.js";
import { pendingKey } from "../../web/agent/lifecycle.js";
import { PRINT_INIT_PID } from "../../web/agent/guest.js";

const GIB4 = 4 * 1024 ** 3;
const DATA = { name: "redroid16-data", version: "preboot-3", size: GIB4 };
const BUILD = "redroid/redroid_arm64/redroid_arm64:16/BP2A/1:userdebug/test-keys";
const is = (code, pattern = /./) => (e) => e instanceof AgentError && e.code === code && pattern.test(e.message);
const flush = () => new Promise((r) => setImmediate(r));

function deferred() {
	let resolve, reject;
	const promise = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function gzip(parts) {
	return new Blob([await new Response(new Blob(parts).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()]);
}

function dataSuperblock(blockSize = 4096) {
	const block = new Uint8Array(blockSize);
	block.set([0x53, 0xef], 1080);
	block.set(new TextEncoder().encode("data"), 1144);
	return block;
}

const rawImage = () => encodeKwsparse({ size: GIB4, blockSize: 4096, blocks: [[0, dataSuperblock()], [3, new Uint8Array(4096).fill(9)]] });

async function checkpointBlob(over = {}) {
	const gz = await gzip([rawImage()]);
	const meta = {
		format: FORMAT,
		name: "one",
		created: "2026-12-04T10:00:00.000Z",
		dataName: DATA.name,
		dataVersion: DATA.version,
		size: GIB4,
		build: BUILD,
		imageBytes: gz.size,
		...over,
	};
	return new Blob([encodeHeader(meta), gz]);
}

function memoryStorage() {
	const map = new Map();
	return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

function fakeStore() {
	const files = new Map();
	const holds = { get: [], put: [], remove: [] };
	let tail = Promise.resolve();
	const inOrder = (fn) => {
		const r = tail.then(fn);
		tail = r.catch(() => {});
		return r;
	};
	const held = async (op) => {
		const h = holds[op].shift();
		if (!h) return;
		h.reached();
		await h.promise;
	};
	return {
		files,
		hold(op, promise) {
			const reached = deferred();
			holds[op].push({ promise, reached: reached.resolve });
			return reached.promise;
		},
		list: () =>
			inOrder(async () =>
				Promise.all([...files].map(async ([name, v]) => ({ ...(await readHeader(v.file)).meta, name, bytes: v.file.size, untrusted: v.untrusted }))),
			),
		put: (name, file, { untrusted }) =>
			inOrder(async () => {
				await held("put");
				files.set(name, { file, untrusted });
			}),
		get: (name) =>
			inOrder(async () => {
				await held("get");
				return files.get(name) ?? null;
			}),
		remove: (name) =>
			inOrder(async () => {
				await held("remove");
				return files.delete(name);
			}),
		has: (name) => inOrder(async () => files.has(name)),
	};
}

/**
 * @param {{ phase?: string, quota?: { usage: number, quota: number }, usedKiB?: number, exportData?: () => Promise<any>,
 *   freeze?: { hold?: Promise<unknown>, result?: object }, thaw?: { result?: object }, exec?: (cmd: string) => Promise<any>, initPid?: Promise<string> }} [o]
 */
function setup({ phase = "ready", quota = { usage: 0, quota: 100 * GIB4 }, usedKiB = 200_000, exportData = undefined, freeze = {}, thaw = {}, exec = undefined, initPid = Promise.resolve("318") } = {}) {
	const readiness = createReadiness({ now: () => 0, newId: () => "b1" });
	readiness.set("kernel");
	readiness.set("booting");
	if (phase === "ready") readiness.markReady("b1");
	const commands = [];
	const order = [];
	const jobs = createJobs();
	const gate = createGate();
	const store = fakeStore();
	const local = memoryStorage();
	const downloads = [];
	const uploads = new Map();
	const deps = {
		exec:
			exec ??
			(async (cmd) => {
				commands.push(cmd);
				if (cmd === PRINT_INIT_PID) return { exitCode: 0, signal: null, stdout: `${await initPid}\n`, stderr: "" };
				if (cmd.includes("fsfreeze -f")) {
					order.push("freeze");
					if (freeze.hold) await freeze.hold;
					return { exitCode: 0, signal: null, stdout: "", stderr: "", ...freeze.result };
				}
				if (cmd.includes("fsfreeze -u")) {
					order.push("thaw");
					return { exitCode: 0, signal: null, stdout: "", stderr: "", ...thaw.result };
				}
				if (cmd.includes("ro.build.fingerprint")) return { exitCode: 0, signal: null, stdout: `${BUILD}\n`, stderr: "" };
				if (cmd.startsWith("df -k ")) return { exitCode: 0, signal: null, stdout: `Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/wdd 4046560 ${usedKiB} 1 5% /android/data\n`, stderr: "" };
				if (cmd.includes("echo queued")) order.push("shell");
				return { exitCode: 0, signal: null, stdout: "", stderr: "" };
			}),
		queue: createQueue(),
		jobs,
		gate,
		readiness,
		now: () => 0,
		date: () => new Date("2026-12-04T10:00:00Z"),
		screen: { width: 540, height: 960, dpi: 240, exact: false },
		machine: () => ({ cpus: 4, mem: 2048, net: true, storage: "opfs" }),
		agentEnabled: () => true,
		quota: async () => quota,
		computer: () => ({ kind: "off", internet: "site", relayDropped: false }),
		camera: () => ({ source: "scene", state: "idle", stream: null }),
		evdev: () => undefined,
		sleep: async () => {},
		capture: async () => ({}),
		sync: async () => {
			order.push("sync");
			return true;
		},
		reload: () => order.push("reload"),
		defer: (fn) => fn(),
		local,
		ui: { restarting: () => {}, say: () => {}, ready: () => {} },
		installer: { installQueued: async () => ({ ok: true }) },
		uploads,
		fetch: async () => new Response(""),
		exportData:
			exportData ??
			(async () => {
				order.push("export");
				return { size: GIB4, blocks: 1, parts: [rawImage()] };
			}),
		gzip,
		store,
		download: (blob, name) => downloads.push({ blob, name }),
		data: DATA,
	};
	const registry = createRegistry({ jobs, gate, isEnabled: () => true, phase: () => readiness.phase, holdsLock: () => true });
	defineTools(registry, deps);
	const run = async (name, args) => {
		const r = await registry.call(name, args);
		return r && typeof r === "object" && "jobId" in r ? jobs.wait(r.jobId, 25) : r;
	};
	return { registry, deps, commands, order, store, local, downloads, uploads, gate, run };
}

test("checkpoint_save refuses a bad name and an existing browser name", async () => {
	const { registry, run, store } = setup();
	for (const name of ["", "-x", "a/b", "x".repeat(65)]) await assert.rejects(registry.call("checkpoint_save", { name }), is("BAD_ARGS"), name);
	store.files.set("one", { file: await checkpointBlob(), untrusted: false });
	const job = await run("checkpoint_save", { name: "one" });
	assert.equal(job.state, "failed");
	assert.equal(job.error?.code, "BAD_ARGS");
	assert.match(job.error?.message ?? "", /exists/);
	assert.equal((await run("checkpoint_save", { name: "one", to: "file" })).state, "done");
});

test("checkpoint_save checks quota only for the browser", async () => {
	const short = setup({ quota: { usage: 0, quota: 300_000_000 }, usedKiB: 200_000 });
	const refused = await short.run("checkpoint_save", { name: "one" });
	assert.equal(refused.error?.code, "GUEST_ERROR");
	assert.ok(!short.order.includes("export"));
	const file = await short.run("checkpoint_save", { name: "one", to: "file" });
	assert.equal(file.state, "done", JSON.stringify(file.error));
	assert.deepEqual(short.order, ["freeze", "export", "thaw"]);
	assert.equal(short.downloads.length, 1);
	assert.equal(short.downloads[0].name, "undroid-one-2026-12-04.undroid-checkpoint");
	assert.equal(short.store.files.size, 0);
});

test("checkpoint_save writes imageBytes and stores the file as trusted", async () => {
	const { run, store } = setup();
	const job = await run("checkpoint_save", { name: "one" });
	assert.equal(job.state, "done", JSON.stringify(job.error));
	const saved = store.files.get("one");
	assert.equal(saved.untrusted, false);
	const { meta, imageOffset } = await readHeader(saved.file);
	assert.equal(meta.imageBytes, saved.file.size - imageOffset);
	assert.deepEqual({ ...meta, imageBytes: 0 }, {
		format: FORMAT,
		name: "one",
		created: "2026-12-04T10:00:00.000Z",
		dataName: DATA.name,
		dataVersion: DATA.version,
		size: GIB4,
		build: BUILD,
		imageBytes: 0,
	});
	assert.deepEqual(job.result, { name: "one", bytes: saved.file.size, to: "browser" });
});

test("checkpoint_save thaws /data when the export fails", async (t) => {
	const failing = setup({
		exportData: async () => {
			throw new Error("export broke");
		},
	});
	const job = await failing.run("checkpoint_save", { name: "one" });
	assert.equal(job.state, "failed");
	assert.ok(failing.commands.at(-1).includes("toybox fsfreeze -u /data"));

	const busy = setup({ freeze: { result: { exitCode: 1, stderr: "fsfreeze: /data: Device or resource busy\n" } } });
	const busyJob = await busy.run("checkpoint_save", { name: "one" });
	assert.equal(busyJob.error?.code, "GUEST_ERROR");
	assert.ok(!busy.order.includes("thaw"));
	assert.ok(!busy.order.includes("export"));

	const killed = setup({ freeze: { result: { exitCode: 137, stderr: "Killed\n" } } });
	const killedJob = await killed.run("checkpoint_save", { name: "one" });
	assert.equal(killedJob.error?.code, "GUEST_ERROR");
	assert.deepEqual(killed.order, ["freeze", "thaw"]);

	t.mock.timers.enable({ apis: ["setTimeout"] });
	const stuck = setup({ exportData: () => new Promise(() => {}) });
	const { jobId } = await stuck.registry.call("checkpoint_save", { name: "one" });
	for (let i = 0; i < 20; i++) await flush();
	t.mock.timers.tick(300_000);
	for (let i = 0; i < 20; i++) await flush();
	const stuckJob = await stuck.deps.jobs.wait(jobId, 0);
	assert.equal(stuckJob.error?.code, "GUEST_ERROR", JSON.stringify(stuckJob));
	assert.match(stuckJob.error?.message ?? "", /export did not finish/);
	assert.ok(stuck.order.includes("thaw"));

	const hold = deferred();
	const hostTimeout = setup({ freeze: { hold: hold.promise } });
	const second = await hostTimeout.registry.call("checkpoint_save", { name: "one" });
	for (let i = 0; i < 20; i++) await flush();
	t.mock.timers.tick(120_000);
	for (let i = 0; i < 20; i++) await flush();
	const timedOut = await hostTimeout.deps.jobs.wait(second.jobId, 0);
	assert.equal(timedOut.state, "failed", JSON.stringify(timedOut));
	assert.ok(hostTimeout.order.includes("thaw"));
	assert.ok(!hostTimeout.order.includes("export"));
});

test("checkpoint_save finds Android's init before the freeze, so the thaw reads no other process", async () => {
	const { run, commands } = setup();
	const job = await run("checkpoint_save", { name: "one" });
	assert.equal(job.state, "done", JSON.stringify(job.error));
	const lookup = commands.indexOf(PRINT_INIT_PID);
	const freeze = commands.findIndex((c) => c.includes("fsfreeze -f"));
	const thaw = commands.findIndex((c) => c.includes("fsfreeze -u"));
	assert.ok(lookup >= 0 && lookup < freeze, JSON.stringify({ lookup, freeze }));
	for (const cmd of [commands[freeze], commands[thaw]]) {
		assert.ok(cmd.startsWith("IPID='318'\n"));
		assert.ok(!cmd.includes("ps -o"));
	}
});

test("checkpoint_save fails without freezing or thawing when Android's init is not found", async (t) => {
	const missing = setup({ initPid: Promise.resolve("") });
	const notReady = await missing.run("checkpoint_save", { name: "one" });
	assert.equal(notReady.error?.code, "NOT_READY", JSON.stringify(notReady));
	assert.deepEqual(missing.order, []);

	t.mock.timers.enable({ apis: ["setTimeout"] });
	const hung = setup({ initPid: new Promise(() => {}) });
	const { jobId } = await hung.registry.call("checkpoint_save", { name: "one" });
	for (let i = 0; i < 20; i++) await flush();
	t.mock.timers.tick(60_000);
	for (let i = 0; i < 20; i++) await flush();
	const job = await hung.deps.jobs.wait(jobId, 0);
	assert.equal(job.error?.code, "TIMEOUT", JSON.stringify(job));
	assert.deepEqual(hung.order, []);
});

test("checkpoint_save fails and says to reboot when /data stays frozen", async () => {
	const stuck = setup({ thaw: { result: { exitCode: 1, stderr: "fsfreeze: /data: Read-only file system\n" } } });
	const job = await stuck.run("checkpoint_save", { name: "one" });
	assert.equal(job.error?.code, "GUEST_ERROR", JSON.stringify(job));
	assert.match(job.error?.message ?? "", /thaw[\s\S]*reboot/);
	assert.equal(stuck.store.files.size, 0);

	const notFrozen = setup({
		exportData: async () => {
			throw new Error("export broke");
		},
		thaw: { result: { exitCode: 1, stderr: "fsfreeze: /data: Invalid argument\n" } },
	});
	const broke = await notFrozen.run("checkpoint_save", { name: "one" });
	assert.match(broke.error?.message ?? "", /export broke/);
});

test("checkpoint_save holds the queue from freeze to thaw", async () => {
	const exported = deferred();
	const { registry, deps, order } = setup({
		exportData: async () => {
			order.push("export");
			await exported.promise;
			return { size: GIB4, blocks: 1, parts: [rawImage()] };
		},
	});
	const { jobId } = await registry.call("checkpoint_save", { name: "one" });
	for (let i = 0; i < 20; i++) await flush();
	assert.deepEqual(order, ["freeze", "export"]);
	const shell = registry.call("shell", { cmd: "echo queued" });
	for (let i = 0; i < 5; i++) await flush();
	assert.deepEqual(order, ["freeze", "export"]);
	exported.resolve();
	await shell;
	assert.deepEqual(order, ["freeze", "export", "thaw", "shell"]);
	assert.equal((await deps.jobs.wait(jobId, 25)).state, "done");
});

test("two saves with the same new name: the second is refused", async () => {
	const exported = deferred();
	const { registry, deps, store } = setup({
		exportData: async () => {
			await exported.promise;
			return { size: GIB4, blocks: 1, parts: [rawImage()] };
		},
	});
	const first = await registry.call("checkpoint_save", { name: "one" });
	await flush();
	await assert.rejects(registry.call("checkpoint_save", { name: "one" }), is("BAD_ARGS", /exists/));
	exported.resolve();
	assert.equal((await deps.jobs.wait(first.jobId, 25)).state, "done");
	assert.ok(store.files.has("one"));
});

test("checkpoint_list returns the store's rows and the quota", async () => {
	const { registry, store } = setup();
	store.files.set("a", { file: await checkpointBlob({ name: "a" }), untrusted: true });
	const r = await registry.call("checkpoint_list");
	assert.equal(r.checkpoints.length, 1);
	assert.equal(r.checkpoints[0].name, "a");
	assert.equal(r.checkpoints[0].untrusted, true);
	assert.deepEqual(r.quota, { usage: 0, quota: 100 * GIB4 });
});

test("checkpoint_download and checkpoint_delete work by name and refuse a missing one", async () => {
	const { registry, store, downloads } = setup();
	await assert.rejects(registry.call("checkpoint_download", { name: "none" }), is("BAD_ARGS"));
	await assert.rejects(registry.call("checkpoint_delete", { name: "none" }), is("BAD_ARGS"));
	const file = await checkpointBlob({ created: "2026-11-30T08:00:00.000Z" });
	store.files.set("logged in", { file, untrusted: false });
	assert.deepEqual(await registry.call("checkpoint_download", { name: "logged in" }), { fileName: "undroid-logged-in-2026-11-30.undroid-checkpoint" });
	assert.equal(downloads[0].blob, file);
	assert.deepEqual(await registry.call("checkpoint_delete", { name: "logged in" }), { ok: true });
	assert.equal(store.files.size, 0);
});

test("two deletes of one checkpoint: the second is refused", async () => {
	const { registry, store } = setup();
	store.files.set("one", { file: await checkpointBlob(), untrusted: false });
	const results = await Promise.allSettled([registry.call("checkpoint_delete", { name: "one" }), registry.call("checkpoint_delete", { name: "one" })]);
	assert.deepEqual(
		results.map((r) => r.status),
		["fulfilled", "rejected"],
	);
	assert.ok(results[1].status === "rejected" && is("BAD_ARGS")(results[1].reason));
});

test("checkpoint_restore without confirm is NEEDS_CONFIRM", async () => {
	const { registry, store, local } = setup();
	store.files.set("one", { file: await checkpointBlob(), untrusted: false });
	await assert.rejects(registry.call("checkpoint_restore", { name: "one" }), is("NEEDS_CONFIRM"));
	await assert.rejects(registry.call("checkpoint_restore", { name: "one", confirm: "yes" }), is("NEEDS_CONFIRM"));
	assert.equal(local.map.size, 0);
});

test("checkpoint_restore refuses a damaged upload with BAD_ARGS and sets no marker", async () => {
	const { registry, uploads, local, order } = setup();
	const good = new Uint8Array(await (await checkpointBlob()).arrayBuffer());
	uploads.set("u1", new File([good.slice(0, -1)], "cut.undroid-checkpoint"));
	await assert.rejects(registry.call("checkpoint_restore", { uploadId: "u1", confirm: "replace" }), is("BAD_ARGS"));
	const header = encodeHeader((await readHeader(await checkpointBlob())).meta);
	const corrupted = good.slice();
	for (let i = header.length + 12; i < header.length + 40; i++) corrupted[i] ^= 0xff;
	uploads.set("u2", new File([corrupted], "bad.undroid-checkpoint"));
	await assert.rejects(registry.call("checkpoint_restore", { uploadId: "u2", confirm: "replace" }), is("BAD_ARGS"));
	uploads.set("u3", new File(["hello"], "notes.txt"));
	await assert.rejects(registry.call("checkpoint_restore", { uploadId: "u3", confirm: "replace" }), is("BAD_ARGS"));
	assert.equal(local.map.size, 0);
	assert.deepEqual(order, []);
});

test("a restored upload is stored untrusted, and a taken name becomes name-2", async () => {
	const { registry, uploads, store, local, order } = setup();
	store.files.set("one", { file: await checkpointBlob(), untrusted: false });
	uploads.set("u1", new File([await checkpointBlob()], "one.undroid-checkpoint"));
	const r = await registry.call("checkpoint_restore", { uploadId: "u1", confirm: "replace" });
	assert.deepEqual(r, { reloading: true, name: "one-2" });
	assert.equal(store.files.get("one-2").untrusted, true);
	assert.deepEqual(JSON.parse(local.getItem(pendingKey("opfs"))), { kind: "restore", backend: "opfs", name: "one-2", untrusted: true });
	assert.equal(uploads.has("u1"), false);
	assert.deepEqual(order, ["sync", "reload"]);
});

test("restoring an untrusted checkpoint by name marks the restore untrusted", async () => {
	const { registry, store, local } = setup();
	store.files.set("one-2", { file: await checkpointBlob(), untrusted: true });
	assert.deepEqual(await registry.call("checkpoint_restore", { name: "one-2", confirm: "replace" }), { reloading: true, name: "one-2" });
	assert.deepEqual(JSON.parse(local.getItem(pendingKey("opfs"))), { kind: "restore", backend: "opfs", name: "one-2", untrusted: true });
});

test("checkpoint_restore warns about another data version or build", async () => {
	const { registry, store } = setup();
	store.files.set("old", { file: await checkpointBlob({ dataVersion: "preboot-2", build: "other/build:16/X/1:user/keys" }), untrusted: false });
	const r = await registry.call("checkpoint_restore", { name: "old", confirm: "replace" });
	assert.match(r.warning, /preboot-2/);
	assert.match(r.warning, /other\/build/);
});

test("checkpoint_restore closes the gate without waiting for the command queue", async () => {
	const { registry, deps, gate, store } = setup();
	store.files.set("one", { file: await checkpointBlob(), untrusted: false });
	const held = deferred();
	void deps.queue.run(() => held.promise);
	const restoring = registry.call("checkpoint_restore", { name: "one", confirm: "replace" });
	for (let i = 0; i < 50 && !gate.closed; i++) await flush();
	assert.equal(gate.closed, true);
	assert.deepEqual(await restoring, { reloading: true, name: "one" });
	held.resolve();
});

test("checkpoint_restore goes on without the build when Android does not answer", async (t) => {
	const ok = { exitCode: 0, signal: null, stdout: "", stderr: "" };
	const { registry, store } = setup({ exec: (cmd) => (cmd.includes("ro.build.fingerprint") ? new Promise(() => {}) : Promise.resolve(ok)) });
	store.files.set("one", { file: await checkpointBlob(), untrusted: false });
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let settled;
	registry.call("checkpoint_restore", { name: "one", confirm: "replace" }).then(
		(r) => (settled = r),
		(e) => (settled = e),
	);
	for (let i = 0; i < 30; i++) await flush();
	t.mock.timers.tick(10_000);
	for (let i = 0; i < 30; i++) await flush();
	assert.deepEqual(settled, { reloading: true, name: "one" });
});

test("checkpoint_restore drains before the marker and goes on when sync fails", async () => {
	const { registry, store, local, order, deps } = setup();
	store.files.set("one", { file: await checkpointBlob(), untrusted: false });
	deps.sync = async () => {
		order.push("sync");
		return false;
	};
	const running = deferred();
	deps.gate.admit(() => running.promise);
	const restore = registry.call("checkpoint_restore", { name: "one", confirm: "replace" });
	for (let i = 0; i < 10; i++) await flush();
	assert.equal(local.map.size, 0);
	assert.deepEqual(order, []);
	running.resolve();
	assert.deepEqual(await restore, { reloading: true, name: "one" });
	assert.deepEqual(order, ["sync", "reload"]);
	assert.ok(local.getItem(pendingKey("opfs")));
});

test("an upload restore whose prepare outlives its limit keeps the upload", async (t) => {
	const { registry, uploads, store, gate, local } = setup();
	uploads.set("u1", new File([await checkpointBlob()], "one.undroid-checkpoint"));
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const put = deferred();
	const putReached = store.hold("put", put.promise);
	const first = assert.rejects(registry.call("checkpoint_restore", { uploadId: "u1", confirm: "replace" }), is("GUEST_ERROR", /storage did not answer/));
	await putReached;
	t.mock.timers.tick(60_000);
	await first;
	assert.equal(gate.closed, false);
	assert.equal(local.map.size, 0);
	put.resolve();
	assert.equal(await store.has("one"), true);
	assert.ok(uploads.has("u1"));
	const second = await registry.call("checkpoint_restore", { uploadId: "u1", confirm: "replace" });
	assert.equal(second.reloading, true);
	assert.equal(second.name, "one-2");
	assert.equal(uploads.has("u1"), false);
});

test("a restore by name of a checkpoint deleted while it waited for the gate is refused", async () => {
	const { registry, store, gate, local } = setup();
	store.files.set("one", { file: await checkpointBlob(), untrusted: false });
	const shellHeld = deferred();
	gate.admit(() => shellHeld.promise);
	const firstGet = deferred();
	const getReached = store.hold("get", firstGet.promise);
	const restore = registry.call("checkpoint_restore", { name: "one", confirm: "replace" });
	await getReached;
	const deleted = registry.call("checkpoint_delete", { name: "one" });
	firstGet.resolve();
	await deleted;
	assert.equal(store.files.has("one"), false);
	shellHeld.resolve();
	await assert.rejects(restore, is("BAD_ARGS"));
	assert.equal(local.map.size, 0);
	assert.equal(gate.closed, false);
});

test("two upload restores with the same header name store under different names", async () => {
	const { registry, uploads, store, gate } = setup();
	uploads.set("u1", new File([await checkpointBlob()], "a.undroid-checkpoint"));
	uploads.set("u2", new File([await checkpointBlob()], "b.undroid-checkpoint"));
	const running = deferred();
	gate.admit(() => running.promise);
	const first = registry.call("checkpoint_restore", { uploadId: "u1", confirm: "replace" });
	for (let i = 0; i < 10; i++) await flush();
	await assert.rejects(registry.call("checkpoint_restore", { uploadId: "u2", confirm: "replace" }), is("BUSY"));
	running.resolve();
	assert.equal((await first).name, "one");
	assert.deepEqual([...store.files.keys()], ["one"]);
	assert.ok(uploads.has("u2"));
});
