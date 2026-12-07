import { test } from "node:test";
import assert from "node:assert/strict";
import { ENABLED_KEY, agentToolsEnabled, callSummary, exposeWindow, registerWebMcp, webMcpAvailable } from "../../web/agent/adapters.js";
import { AgentError } from "../../web/agent/core.js";

function memoryStorage(values = {}) {
	const map = new Map(Object.entries(values));
	return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
}

test("agentToolsEnabled is off for phone mode and for the stored off", () => {
	assert.equal(ENABLED_KEY, "undroid:agent-tools");
	assert.equal(agentToolsEnabled(memoryStorage(), false), true);
	assert.equal(agentToolsEnabled(memoryStorage(), true), false);
	assert.equal(agentToolsEnabled(memoryStorage({ [ENABLED_KEY]: "off" }), false), false);
	assert.equal(agentToolsEnabled(null, false), true);
	const broken = { getItem: () => { throw new Error("denied"); } };
	assert.equal(agentToolsEnabled(broken, false), true);
});

test("exposeWindow adds help, call, job and one wrapper per tool, and never passes a third argument", async () => {
	const seen = [];
	const registry = {
		list: () => [{ name: "status" }, { name: "shell" }, { name: "job" }],
		call(...args) {
			seen.push(args);
			return Promise.resolve(args[0]);
		},
	};
	const target = {};
	exposeWindow(target, registry, "9.9.9");
	const u = target.undroid;
	assert.equal(u.version, "9.9.9");
	assert.deepEqual(u.help(), registry.list());
	await u.call("status", {}, { fromPage: true });
	await u.status({ a: 1 }, { fromPage: true });
	await u.shell({ cmd: "true" });
	await u.job({ jobId: "j1", waitS: 2 });
	assert.deepEqual(seen, [
		["status", {}],
		["status", { a: 1 }],
		["shell", { cmd: "true" }],
		["job", { jobId: "j1", waitS: 2 }],
	]);
});

function fakeRegistry() {
	const calls = [];
	return {
		calls,
		list: () => [
			{ name: "status", description: "s", inputSchema: { type: "object", properties: {} }, needs: "any", readOnly: true, destructive: false },
			{ name: "factory_reset", description: "f", inputSchema: { type: "object", properties: {} }, needs: "unlocked", readOnly: false, destructive: true },
			{ name: "shell", description: "x", inputSchema: { type: "object", properties: {} }, needs: "ready", readOnly: false, destructive: false, consequential: true, untrustedContent: true },
		],
		call: async (name, args) => {
			calls.push([name, args]);
			return { name, ok: true };
		},
	};
}

function fakeModelContext() {
	const tools = [];
	return { tools, registerTool: async (tool, options) => tools.push({ tool, options }) };
}

test("registerWebMcp registers every tool with an abort signal and skips browsers without it", async () => {
	const registry = fakeRegistry();
	const signal = new AbortController().signal;
	const mc = fakeModelContext();
	assert.equal(await registerWebMcp({ modelContext: mc }, {}, registry, signal), 3);
	assert.deepEqual(
		mc.tools.map(({ tool }) => [tool.name, tool.description, tool.annotations]),
		[
			["status", "s", { readOnlyHint: true, consequentialHint: false, untrustedContentHint: false }],
			["factory_reset", "f", { readOnlyHint: false, consequentialHint: true, untrustedContentHint: false }],
			["shell", "x", { readOnlyHint: false, consequentialHint: true, untrustedContentHint: true }],
		],
	);
	assert.ok(mc.tools.every(({ options }) => options.signal === signal));
	assert.deepEqual(mc.tools[0].tool.inputSchema, { type: "object", properties: {} });
	assert.equal(await mc.tools[1].tool.execute({ confirm: "erase" }, { signal }), JSON.stringify({ name: "factory_reset", ok: true }));
	assert.deepEqual(registry.calls, [["factory_reset", { confirm: "erase" }]]);

	const old = fakeModelContext();
	assert.equal(await registerWebMcp({}, { modelContext: old }, registry, signal), 3);
	assert.equal(await registerWebMcp({}, {}, registry, signal), 0);
	assert.equal(await registerWebMcp(null, null, registry, signal), 0);
});

test("webMcpAvailable looks on document, then navigator", () => {
	const mc = fakeModelContext();
	assert.equal(webMcpAvailable({ modelContext: mc }, {}), true);
	assert.equal(webMcpAvailable({}, { modelContext: mc }), true);
	assert.equal(webMcpAvailable({ modelContext: {} }, {}), false);
	assert.equal(webMcpAvailable(null, null), false);
});

test("webMcpAvailable says no when reading modelContext throws", () => {
	const throwing = Object.defineProperty({}, "modelContext", {
		get() {
			throw new Error("SecurityError");
		},
	});
	assert.equal(webMcpAvailable(throwing, {}), false);
	assert.equal(webMcpAvailable({}, throwing), false);
});

test("registerWebMcp reads modelContext once", async () => {
	const mc = fakeModelContext();
	let reads = 0;
	const doc = Object.defineProperty({}, "modelContext", {
		get() {
			if (++reads > 1) throw new Error("read twice");
			return mc;
		},
	});
	assert.equal(await registerWebMcp(doc, {}, fakeRegistry(), new AbortController().signal), 3);
	assert.equal(reads, 1);
});

test("registerWebMcp marks its calls as coming from WebMCP", async () => {
	const seen = [];
	const registry = {
		...fakeRegistry(),
		call: async (name, args, opts) => {
			seen.push([name, opts]);
			return {};
		},
	};
	const mc = fakeModelContext();
	await registerWebMcp({ modelContext: mc }, {}, registry, new AbortController().signal);
	await mc.tools[0].tool.execute({}, {});
	assert.deepEqual(seen, [["status", { via: "webmcp" }]]);
});

test("registerWebMcp returns a failed call's code and message as JSON instead of rejecting", async () => {
	const registry = fakeRegistry();
	registry.call = async () => {
		throw new AgentError("NEEDS_CONFIRM", 'factory_reset erases the phone; pass confirm: "erase"');
	};
	const mc = fakeModelContext();
	await registerWebMcp({ modelContext: mc }, {}, registry, new AbortController().signal);
	assert.equal(
		await mc.tools[1].tool.execute({}, {}),
		JSON.stringify({ error: { code: "NEEDS_CONFIRM", message: 'NEEDS_CONFIRM: factory_reset erases the phone; pass confirm: "erase"' } }),
	);
});

test("callSummary keeps typed text out of the log and caps the arguments", () => {
	assert.equal(callSummary("type_text", { text: "hunter2" }), 'type_text {"text":"(7 characters)"}');
	assert.equal(callSummary("tap", { x: 1, y: 2 }), 'tap {"x":1,"y":2}');
	assert.equal(callSummary("shell", { cmd: "x".repeat(500) }).length, "shell ".length + 200);
});

test("registerWebMcp stops when the signal is aborted and counts only registered tools", async () => {
	const registry = fakeRegistry();
	const aborted = new AbortController();
	aborted.abort();
	const mc = fakeModelContext();
	assert.equal(await registerWebMcp({ modelContext: mc }, {}, registry, aborted.signal), 0);
	assert.equal(mc.tools.length, 0);

	let n = 0;
	const flaky = {
		registerTool: async () => {
			if (n++ === 0) throw new Error("SecurityError");
		},
	};
	assert.equal(await registerWebMcp({ modelContext: flaky }, {}, registry, new AbortController().signal), 2);
});
