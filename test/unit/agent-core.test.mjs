import { test } from "node:test";
import assert from "node:assert/strict";
import { CODES, AgentError, validateArgs, createQueue, createJobs, createGate, createRegistry } from "../../web/agent/core.js";

const is = (code) => (e) => e instanceof AgentError && e.code === code;
const tick = () => new Promise((r) => setImmediate(r));
function deferred() {
	let resolve, reject;
	const promise = new Promise((a, b) => {
		resolve = a;
		reject = b;
	});
	return { promise, resolve, reject };
}

const PHASES = ["idle", "loading", "kernel", "booting", "ready", "restarting", "error", "locked"];
const LEVELS = ["any", "unlocked", "kernel", "ready"];
const SCHEMA = { type: "object", properties: { n: { type: "integer" } } };

function setup({ phase = "ready", lock = true, enabled = true } = {}) {
	const state = { phase, lock, enabled, calls: [] };
	const jobs = createJobs();
	const gate = createGate();
	const reg = createRegistry({
		jobs,
		gate,
		isEnabled: () => state.enabled,
		phase: () => state.phase,
		holdsLock: () => state.lock,
		onCall: (c) => state.calls.push(c),
	});
	return { state, jobs, gate, reg };
}

function define(reg, name, needs, extra = {}) {
	const hits = { count: 0 };
	reg.define({
		name,
		description: name,
		inputSchema: SCHEMA,
		needs,
		handler: async (args) => {
			hits.count++;
			return { ran: name, args };
		},
		...extra,
	});
	return hits;
}

async function outcome(reg, name, args = {}, opts) {
	try {
		await reg.call(name, args, opts);
		return null;
	} catch (e) {
		if (!(e instanceof AgentError)) throw e;
		return e.code;
	}
}

test("validateArgs fills defaults and rejects unknown or wrong-typed properties", () => {
	const s = {
		type: "object",
		properties: { x: { type: "integer", minimum: 0 }, f: { type: "string", enum: ["jpeg", "png"], default: "jpeg" } },
		required: ["x"],
	};
	assert.deepEqual(validateArgs(s, { x: 3 }), { x: 3, f: "jpeg" });
	for (const bad of [{ x: -1 }, { x: 1.5 }, {}, { x: 1, y: 2 }, { x: 1, f: "gif" }]) {
		assert.throws(() => validateArgs(s, bad), is("BAD_ARGS"), JSON.stringify(bad));
	}
});

test("validateArgs checks maximum, maxLength, number and boolean", () => {
	const s = {
		type: "object",
		properties: { n: { type: "number", maximum: 2 }, s: { type: "string", maxLength: 3 }, b: { type: "boolean" } },
	};
	assert.deepEqual(validateArgs(s, { n: 1.5, s: "abc", b: false }), { n: 1.5, s: "abc", b: false });
	for (const bad of [{ n: 3 }, { n: "1" }, { s: "abcd" }, { b: 1 }, null, [], "x"]) {
		assert.throws(() => validateArgs(s, bad), is("BAD_ARGS"), JSON.stringify(bad));
	}
	assert.deepEqual(validateArgs(s, undefined), {});
});

test("validateArgs oneOfRequired takes exactly one of a group", () => {
	const s = {
		type: "object",
		properties: { key: { type: "string" }, code: { type: "integer" } },
		oneOfRequired: [["key", "code"]],
	};
	assert.deepEqual(validateArgs(s, { key: "back" }), { key: "back" });
	assert.deepEqual(validateArgs(s, { code: 4 }), { code: 4 });
	assert.throws(() => validateArgs(s, {}), is("BAD_ARGS"));
	assert.throws(() => validateArgs(s, { key: "back", code: 4 }), is("BAD_ARGS"));
});

test("AgentError messages start with the code", () => {
	const e = new AgentError("LOCKED", "x");
	assert.equal(e.message, "LOCKED: x");
	assert.equal(e.code, "LOCKED");
	assert.ok(e instanceof Error);
	assert.deepEqual(
		[...CODES].sort(),
		["BAD_ARGS", "BUSY", "DISABLED", "GUEST_ERROR", "LOCKED", "NEEDS_CONFIRM", "NOT_READY", "TIMEOUT"],
	);
});

test("queue runs one task at a time in order and survives a rejection", async () => {
	const q = createQueue();
	const seen = [];
	const task = (n, fail = false) => async () => {
		seen.push(`start ${n}`);
		await tick();
		seen.push(`end ${n}`);
		if (fail) throw new Error("no");
		return n;
	};
	const runs = [q.run(task(1)), q.run(task(2, true)), q.run(task(3))];
	assert.equal(q.length, 3);
	const results = await Promise.allSettled(runs);
	assert.deepEqual(seen, ["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
	assert.deepEqual(
		results.map((r) => r.status),
		["fulfilled", "rejected", "fulfilled"],
	);
	assert.equal(results[2].status === "fulfilled" && results[2].value, 3);
	assert.equal(q.length, 0);
});

test("jobs report running, then the result, and cap waits at 25 s", async (t) => {
	const jobs = createJobs();
	const d = deferred();
	let sync = false;
	const { jobId } = jobs.start("x", (progress) => {
		sync = true;
		progress({ step: 1 });
		return d.promise;
	});
	assert.equal(sync, true);
	assert.deepEqual(await jobs.wait(jobId, 0), { jobId, name: "x", state: "running", progress: { step: 1 } });
	d.resolve(42);
	await d.promise;
	assert.deepEqual(await jobs.wait(jobId), { jobId, name: "x", state: "done", progress: { step: 1 }, result: 42 });
	await assert.rejects(jobs.wait("nope"), is("BAD_ARGS"));

	const failed = jobs.start("y", async () => {
		throw new AgentError("TIMEOUT", "x");
	});
	assert.deepEqual(await jobs.wait(failed.jobId, 1), {
		jobId: failed.jobId,
		name: "y",
		state: "failed",
		error: { code: "TIMEOUT", message: "TIMEOUT: x" },
	});

	const plain = jobs.start("z", () => {
		throw new Error("boom");
	});
	assert.deepEqual((await jobs.wait(plain.jobId, 1)).error, { code: "GUEST_ERROR", message: "GUEST_ERROR: boom" });

	t.mock.timers.enable({ apis: ["setTimeout"] });
	const stuck = jobs.start("w", () => new Promise(() => {}));
	let answer = null;
	const waiting = jobs.wait(stuck.jobId, 100).then((r) => (answer = r));
	t.mock.timers.tick(24_999);
	await tick();
	assert.equal(answer, null);
	t.mock.timers.tick(1);
	await waiting;
	assert.equal(answer.state, "running");
});

test("gate drains admitted work, refuses new work while closed, and reopens", async () => {
	const gate = createGate();
	const d = deferred();
	const admitted = gate.admit(() => d.promise);
	assert.equal(gate.running, 1);
	let settled = false;
	const closing = gate.close().then((r) => {
		settled = true;
		return r;
	});
	await tick();
	assert.equal(settled, false);
	assert.equal(gate.closed, true);
	await assert.rejects(
		gate.admit(async () => 1),
		is("BUSY"),
	);
	d.resolve(1);
	assert.deepEqual(await closing, { drained: true, running: 0 });
	assert.equal(await admitted, 1);
	gate.open();
	assert.equal(gate.closed, false);
	assert.equal(await gate.admit(async () => 2), 2);
});

test("gate has one owner", async () => {
	const gate = createGate();
	await gate.close();
	await assert.rejects(gate.close(), is("BUSY"));
});

test("gate stops waiting after maxWaitMs", async () => {
	const waits = [];
	const gate = createGate({ maxWaitMs: 20, onWait: (n) => waits.push(n) });
	gate.admit(() => new Promise(() => {}));
	assert.deepEqual(await gate.close(), { drained: false, running: 1 });
	assert.deepEqual(waits, [1]);
});

test("gate counts admitted work that rejects or throws as finished", async () => {
	const gate = createGate();
	await assert.rejects(gate.admit(async () => {
		throw new Error("a");
	}));
	await assert.rejects(gate.admit(() => {
		throw new Error("b");
	}));
	assert.equal(gate.running, 0);
	assert.deepEqual(await gate.close(), { drained: true, running: 0 });
});

test("registry checks enabled, args and phase before the handler", async () => {
	const { state, reg } = setup({ enabled: false });
	const ready = define(reg, "r", "ready");
	const kernel = define(reg, "k", "kernel");
	const unlocked = define(reg, "u", "unlocked");
	assert.equal(await outcome(reg, "r"), "DISABLED");
	state.enabled = true;
	state.phase = "booting";
	assert.equal(await outcome(reg, "r"), "NOT_READY");
	state.phase = "locked";
	for (const name of ["r", "k", "u"]) assert.equal(await outcome(reg, name), "LOCKED");
	state.phase = "ready";
	assert.equal(await outcome(reg, "r", { n: "x" }), "BAD_ARGS");
	assert.equal(await outcome(reg, "nope"), "BAD_ARGS");
	assert.equal(ready.count + kernel.count + unlocked.count, 0);
	assert.deepEqual(state.calls, []);
	assert.deepEqual(await reg.call("r", { n: 1 }), { ran: "r", args: { n: 1 } });
	assert.equal(ready.count, 1);
	assert.deepEqual(state.calls, [{ name: "r", args: { n: 1 } }]);
});

test("any tools answer in every phase", async () => {
	const { state, reg } = setup({ lock: false });
	const hits = define(reg, "a", "any");
	for (const phase of ["idle", "loading", "locked", "error"]) {
		state.phase = phase;
		assert.equal(await outcome(reg, "a"), null, phase);
	}
	assert.equal(hits.count, 4);
});

test("unlocked tools need the lock and a running kernel, or an error", async () => {
	const { state, reg } = setup();
	define(reg, "u", "unlocked");
	const cases = [
		["loading", true, "NOT_READY"],
		["loading", false, "NOT_READY"],
		["idle", true, "NOT_READY"],
		["kernel", true, null],
		["ready", true, null],
		["error", true, null],
		["ready", false, "NOT_READY"],
	];
	for (const [phase, lock, want] of cases) {
		Object.assign(state, { phase, lock });
		assert.equal(await outcome(reg, "u"), want, `${phase} lock=${lock}`);
	}
});

test("kernel tools run from kernel to restarting", async () => {
	const { state, reg } = setup();
	define(reg, "k", "kernel");
	for (const phase of ["loading", "error"]) {
		state.phase = phase;
		assert.equal(await outcome(reg, "k"), "NOT_READY", phase);
	}
	for (const phase of ["kernel", "booting", "ready", "restarting"]) {
		state.phase = phase;
		assert.equal(await outcome(reg, "k"), null, phase);
	}
});

test("allowed matches call", async () => {
	const { state, reg } = setup();
	for (const needs of LEVELS) define(reg, needs, needs);
	for (const phase of PHASES) {
		for (const lock of [true, false]) {
			Object.assign(state, { phase, lock });
			for (const needs of LEVELS) {
				assert.equal(reg.allowed(needs), await outcome(reg, needs), `${needs} in ${phase} lock=${lock}`);
			}
		}
	}
});

test("fromPage skips only the enabled check", async () => {
	const { state, reg } = setup({ enabled: false });
	const hits = define(reg, "r", "ready");
	assert.equal(await outcome(reg, "r", {}, { fromPage: true }), null);
	assert.equal(hits.count, 1);
	state.phase = "booting";
	assert.equal(await outcome(reg, "r", {}, { fromPage: true }), "NOT_READY");
});

test("a job tool is admitted before call returns", async () => {
	const { gate, jobs, reg } = setup();
	const d = deferred();
	reg.define({ name: "j", description: "j", inputSchema: SCHEMA, needs: "ready", job: true, handler: () => d.promise });
	const { jobId } = await reg.call("j");
	let settled = false;
	const closing = gate.close().then((r) => {
		settled = true;
		return r;
	});
	await tick();
	assert.equal(settled, false);
	d.resolve("ok");
	assert.deepEqual(await closing, { drained: true, running: 0 });
	assert.equal((await jobs.wait(jobId)).result, "ok");
});

test("ownsGate and any tools are not admitted", async () => {
	const { gate, jobs, reg } = setup();
	define(reg, "a", "any");
	define(reg, "o", "ready", { ownsGate: true });
	define(reg, "r", "ready");
	define(reg, "u", "unlocked");
	define(reg, "j", "ready", { job: true });
	await gate.close();
	assert.equal(await outcome(reg, "a"), null);
	assert.equal(await outcome(reg, "o"), "BUSY");
	assert.equal(await outcome(reg, "r"), "BUSY");
	assert.equal(await outcome(reg, "u"), "BUSY");
	assert.equal(await outcome(reg, "j"), "BUSY");
	await assert.rejects(jobs.wait("j1"), is("BAD_ARGS"));
});

test("a second gate-owning call is BUSY while the first one runs", async () => {
	const { reg } = setup();
	const first = deferred();
	reg.define({ name: "o", description: "o", inputSchema: SCHEMA, needs: "ready", ownsGate: true, handler: () => first.promise });
	reg.define({ name: "p", description: "p", inputSchema: SCHEMA, needs: "ready", ownsGate: true, handler: async () => "p" });
	const running = reg.call("o");
	assert.equal(await outcome(reg, "p"), "BUSY");
	assert.equal(await outcome(reg, "o"), "BUSY");
	first.reject(new Error("restart failed"));
	await assert.rejects(running, is("GUEST_ERROR"));
	assert.equal(await reg.call("p"), "p");
});

test("registry wraps plain errors as GUEST_ERROR", async () => {
	const { jobs, reg } = setup();
	const boom = async () => {
		throw new Error("boom");
	};
	reg.define({ name: "p", description: "p", inputSchema: SCHEMA, needs: "ready", handler: boom });
	reg.define({ name: "j", description: "j", inputSchema: SCHEMA, needs: "ready", job: true, handler: boom });
	await assert.rejects(reg.call("p"), (e) => e instanceof AgentError && e.message === "GUEST_ERROR: boom");
	const { jobId } = await reg.call("j");
	assert.deepEqual((await jobs.wait(jobId, 1)).error, { code: "GUEST_ERROR", message: "GUEST_ERROR: boom" });
});

test("a job tool's check rejects the call before a job starts", async () => {
	const { state, jobs, reg } = setup();
	const hits = define(reg, "j", "ready", {
		job: true,
		check: () => {
			throw new AgentError("BUSY", "x");
		},
	});
	assert.equal(await outcome(reg, "j"), "BUSY");
	await assert.rejects(jobs.wait("j1"), is("BAD_ARGS"));
	assert.equal(hits.count, 0);
	assert.deepEqual(state.calls, []);
});

test("check sees state the previous call's handler set before its first await", async () => {
	const { reg } = setup();
	const d = deferred();
	let busy = false;
	reg.define({
		name: "r",
		description: "r",
		inputSchema: SCHEMA,
		needs: "ready",
		job: true,
		check: () => {
			if (busy) throw new AgentError("BUSY", "running");
		},
		handler: async () => {
			busy = true;
			try {
				await d.promise;
			} finally {
				busy = false;
			}
		},
	});
	const first = reg.call("r");
	const second = reg.call("r");
	assert.ok((await first).jobId);
	await assert.rejects(second, is("BUSY"));
	d.resolve();
});

test("list hides project schema extensions", () => {
	const { reg } = setup();
	const inputSchema = {
		type: "object",
		properties: { key: { type: "string" }, code: { type: "integer" } },
		oneOfRequired: [["key", "code"]],
	};
	reg.define({ name: "k", description: "press", inputSchema, needs: "ready", destructive: true, handler: async () => 1 });
	reg.define({ name: "s", description: "status", inputSchema: SCHEMA, needs: "any", readOnly: true, handler: async () => 1 });
	reg.define({ name: "x", description: "run", inputSchema: SCHEMA, needs: "ready", consequential: true, untrustedContent: true, handler: async () => 1 });
	assert.deepEqual(reg.list(), [
		{
			name: "k",
			description: "press",
			inputSchema: { type: "object", properties: inputSchema.properties },
			needs: "ready",
			destructive: true,
			readOnly: false,
			consequential: false,
			untrustedContent: false,
		},
		{ name: "s", description: "status", inputSchema: SCHEMA, needs: "any", destructive: false, readOnly: true, consequential: false, untrustedContent: false },
		{ name: "x", description: "run", inputSchema: SCHEMA, needs: "ready", destructive: false, readOnly: false, consequential: true, untrustedContent: true },
	]);
	assert.ok("oneOfRequired" in inputSchema);
});

test("onCall's returned function gets the source and the result or error", async () => {
	const ends = [];
	const reg = createRegistry({
		jobs: createJobs(),
		gate: createGate(),
		isEnabled: () => true,
		phase: () => "ready",
		holdsLock: () => true,
		onCall: ({ name }) => (outcome) => ends.push({ name, ...outcome }),
	});
	define(reg, "r", "ready");
	reg.define({
		name: "bad",
		description: "bad",
		inputSchema: SCHEMA,
		needs: "ready",
		handler: async () => {
			throw new AgentError("TIMEOUT", "slow");
		},
	});
	await reg.call("r", { n: 1 });
	await reg.call("r", {}, { fromPage: true });
	await reg.call("r", {}, { via: "webmcp" });
	await assert.rejects(reg.call("bad"));
	assert.deepEqual(
		ends.map(({ name, via, result, error }) => [name, via, result?.ran ?? null, error?.code ?? null]),
		[
			["r", "window", "r", null],
			["r", "page", "r", null],
			["r", "webmcp", "r", null],
			["bad", "window", null, "TIMEOUT"],
		],
	);
});

test("onReject hears calls refused before they run, without unknown names", async () => {
	const rejected = [];
	const state = { phase: "booting", enabled: true };
	const reg = createRegistry({
		jobs: createJobs(),
		gate: createGate(),
		isEnabled: () => state.enabled,
		phase: () => state.phase,
		holdsLock: () => true,
		onReject: (r) => rejected.push(r),
	});
	define(reg, "r", "ready");
	assert.equal(await outcome(reg, "r", {}, { via: "webmcp" }), "NOT_READY");
	state.phase = "ready";
	assert.equal(await outcome(reg, "r", { n: "x" }), "BAD_ARGS");
	assert.equal(await outcome(reg, "made_up_tool_name", {}, { via: "webmcp" }), "BAD_ARGS");
	await assert.rejects(reg.call("r", { get n() { throw Object.assign(new Error("x"), { code: "private-build.apk" }); } }));
	let reads = 0;
	const shifty = { get code() { return ++reads === 1 ? "BAD_ARGS" : "private-build.apk"; } };
	await assert.rejects(reg.call("r", { get n() { throw shifty; } }), (e) => e === shifty);
	const original = { get code() { throw new Error("getter broke"); } };
	await assert.rejects(reg.call("r", { get n() { throw original; } }), (e) => e === original);
	state.enabled = false;
	assert.equal(await outcome(reg, "r"), "DISABLED");
	assert.equal(await outcome(reg, "r", {}, { fromPage: true }), null);
	assert.deepEqual(rejected, [
		{ name: "r", via: "webmcp", code: "NOT_READY" },
		{ name: "r", via: "window", code: "BAD_ARGS" },
		{ name: null, via: "webmcp", code: "BAD_ARGS" },
		{ name: "r", via: "window", code: "GUEST_ERROR" },
		{ name: "r", via: "window", code: "BAD_ARGS" },
		{ name: "r", via: "window", code: "GUEST_ERROR" },
		{ name: "r", via: "window", code: "DISABLED" },
	]);
});

test("onCall's returned function runs when the call or its job ends", async () => {
	const ended = [];
	const jobs = createJobs();
	const reg = createRegistry({
		jobs,
		gate: createGate(),
		isEnabled: () => true,
		phase: () => "ready",
		holdsLock: () => true,
		onCall: ({ name }) => () => ended.push(name),
	});
	const d = deferred();
	reg.define({
		name: "p",
		description: "p",
		inputSchema: SCHEMA,
		needs: "ready",
		handler: async () => {
			throw new Error("x");
		},
	});
	reg.define({ name: "j", description: "j", inputSchema: SCHEMA, needs: "ready", job: true, handler: () => d.promise });
	await assert.rejects(reg.call("p"));
	assert.deepEqual(ended, ["p"]);
	const { jobId } = await reg.call("j");
	assert.deepEqual(ended, ["p"]);
	d.resolve(1);
	await jobs.wait(jobId, 1);
	assert.deepEqual(ended, ["p", "j"]);
});
