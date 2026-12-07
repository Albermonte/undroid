import { test } from "node:test";
import assert from "node:assert/strict";
import { gpuClass, webglRenderer, probeGpuClass, within, sendWithin, callOutcome, createPhaseClock, createRelayWatch, healthProps, createToolTally, cachedPieces, beforeCutoff, imageCacheProps, createTracker } from "../../web/session-facts.js";

test("gpuClass names the vendor family and never the model", () => {
	const cases = [
		["ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)", "software"],
		["ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)", "software"],
		["llvmpipe (LLVM 15.0.7, 256 bits)", "software"],
		["ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)", "apple"],
		["Apple GPU", "apple"],
		["ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)", "nvidia"],
		["ANGLE (AMD, AMD Radeon RX 6800 XT Direct3D11 vs_5_0 ps_5_0, D3D11)", "amd"],
		["ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)", "intel"],
		["Mesa Intel(R) Xe Graphics (TGL GT2)", "intel"],
		["Adreno (TM) 740", "qualcomm"],
		["Mali-G78 MC20", "arm"],
		["PowerVR Rogue GE8320", "powervr"],
		["Some New GPU", "other"],
		["WebKit WebGL", "unknown"],
		["", "unknown"],
		[null, "unknown"],
	];
	for (const [renderer, want] of cases) assert.equal(gpuClass(renderer), want, String(renderer));
});

function fakeGl(renderer, unmasked) {
	return {
		RENDERER: 0x1f01,
		getParameter: (p) => (p === 0x1f01 ? renderer : p === 0x9246 ? unmasked : null),
		getExtension: (name) => (name === "WEBGL_debug_renderer_info" && unmasked !== undefined ? { UNMASKED_RENDERER_WEBGL: 0x9246 } : null),
	};
}

test("webglRenderer reads the unmasked renderer only when the plain one is masked", () => {
	assert.equal(webglRenderer(fakeGl("WebKit WebGL", "ANGLE (Apple, Apple M1)")), "ANGLE (Apple, Apple M1)");
	assert.equal(webglRenderer(fakeGl("Apple M1, or similar", "ignored")), "Apple M1, or similar");
	assert.equal(webglRenderer(fakeGl("WebKit WebGL", undefined)), "WebKit WebGL");
	assert.equal(webglRenderer(null), "");
});

test("probeGpuClass names the GPU family, releases the context and never throws", () => {
	let released = 0;
	const loseContext = { loseContext: () => released++ };
	const gl = (getParameter) => ({
		RENDERER: 0x1f01,
		getParameter,
		getExtension: (name) => (name === "WEBGL_lose_context" ? loseContext : null),
	});
	assert.equal(probeGpuClass(gl(() => "ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)")), "apple");
	assert.equal(released, 1);
	assert.equal(
		probeGpuClass(
			gl(() => {
				throw new Error("context lost");
			}),
		),
		"unknown",
	);
	assert.equal(released, 2);
	const boom = () => {
		throw new Error("context lost");
	};
	assert.equal(probeGpuClass({ RENDERER: 0x1f01, getParameter: () => "Mali-G78", getExtension: boom }), "arm");
	assert.equal(probeGpuClass(null), "unknown");
});

test("within gives the work's value when it is quick, else the fallback", async () => {
	assert.deepEqual(await within(1000, Promise.resolve([1, 2]), [null, null]), [1, 2]);
	assert.deepEqual(await within(10, new Promise(() => {}), [null, null]), [null, null]);
});

test("sendWithin sends the work's value once it settles", async () => {
	const sent = [];
	let stopped = 0;
	await sendWithin({
		work: Promise.resolve("listed"),
		ms: 1000,
		fallback: "none",
		onLeave: () => () => stopped++,
		send: (value, leaving) => sent.push([value, leaving]),
	});
	assert.deepEqual(sent, [["listed", false]]);
	assert.equal(stopped, 1);
});

test("sendWithin sends the fallback at once when the page leaves first, and only once", async () => {
	const sent = [];
	let leave = () => {};
	const done = sendWithin({
		work: new Promise(() => {}),
		ms: 20,
		fallback: "none",
		onLeave: (handler) => {
			leave = handler;
			return () => {};
		},
		send: (value, leaving) => sent.push([value, leaving]),
	});
	leave();
	assert.deepEqual(sent, [["none", true]]);
	leave();
	await done;
	assert.deepEqual(sent, [["none", true]]);
});

test("callOutcome counts a thrown error or a returned ok: false as failed", () => {
	assert.deepEqual(callOutcome({ result: { ok: true } }), { outcome: "ok", code: null });
	assert.deepEqual(callOutcome({ result: { phase: "ready" } }), { outcome: "ok", code: null });
	assert.deepEqual(callOutcome({ result: undefined }), { outcome: "ok", code: null });
	assert.deepEqual(callOutcome({ result: { ok: false, output: "Failure [DELETE_FAILED_INTERNAL_ERROR]" } }), { outcome: "failed", code: null });
	assert.deepEqual(callOutcome({ error: { code: "TIMEOUT" } }), { outcome: "failed", code: "TIMEOUT" });
});

test("the phase clock times each boot step once, from page start", () => {
	let t = 0;
	const clock = createPhaseClock(() => t);
	t = 1200;
	clock.mark("images");
	t = 1500;
	clock.mark("storage");
	t = 4000;
	clock.mark("kernel");
	t = 9000;
	clock.mark("booting");
	t = 9100;
	clock.mark("error");
	t = 61_000;
	clock.mark("ready");
	t = 99_000;
	clock.mark("ready");
	assert.deepEqual(clock.durations(), {
		page_to_images_s: 1.2,
		images_to_storage_s: 0.3,
		storage_to_kernel_s: 2.5,
		kernel_to_booting_s: 5,
		booting_to_ready_s: 52,
		page_to_ready_s: 61,
	});
});

test("the phase clock leaves steps it never saw as null", () => {
	let t = 0;
	const clock = createPhaseClock(() => t);
	t = 2000;
	clock.mark("kernel");
	assert.deepEqual(clock.durations(), {
		page_to_images_s: null,
		images_to_storage_s: null,
		storage_to_kernel_s: null,
		kernel_to_booting_s: null,
		booting_to_ready_s: null,
		page_to_ready_s: null,
	});
});

test("the relay watch keeps the relay's current state from the SDK's net log lines", () => {
	const relay = createRelayWatch();
	assert.equal(relay.line("[cpu] something else"), null);
	assert.equal(relay.line("[net] wisp connected: wss://undroid.run/wisp/?t=secret (handshake 84 ms, buffer 128 packets)"), "connected");
	assert.equal(relay.line("[net] wisp connection closed"), "closed");
	assert.deepEqual(relay.state(), { relay_connected: false, relay_handshake_ms: 84, relay_disconnects: 1, relay_unavailable: false });
	assert.equal(relay.line("[net] wisp server wss://undroid.run/wisp/?t=secret unavailable; guest network offline"), "unavailable");
	assert.deepEqual(relay.state(), { relay_connected: false, relay_handshake_ms: 84, relay_disconnects: 1, relay_unavailable: true });
	assert.equal(relay.line("[net] wisp servers a, b unavailable; guest network offline"), "unavailable");
	assert.equal(relay.line("[net] wisp connected: wss://undroid.run/wisp/?t=secret (handshake 120 ms, buffer 128 packets)"), "connected");
	assert.deepEqual(relay.state(), { relay_connected: true, relay_handshake_ms: 84, relay_disconnects: 1, relay_unavailable: false });
	assert.ok(!JSON.stringify(relay.state()).includes("secret"));
});

test("healthProps flattens the VM's counters and tolerates missing ones", () => {
	const stats = {
		jit: { compiled: 900, live: 10, retained: 5, maxRetained: 8, gcNudges: 2, refused: 3, compileMs: 1234.6 },
		block: { reads: 10, bytesRead: 3 * 1048576, writes: 4, bytesWritten: 1572864, flushes: 1 },
	};
	assert.deepEqual(healthProps(stats, { commits: 77 }), {
		jit_compiled: 900,
		jit_refused: 3,
		jit_gc_nudges: 2,
		jit_compile_ms: 1235,
		disk_read_mb: 3,
		disk_write_mb: 1.5,
		wayland_commits: 77,
	});
	assert.deepEqual(healthProps(null, null), {
		jit_compiled: null,
		jit_refused: null,
		jit_gc_nudges: null,
		jit_compile_ms: null,
		disk_read_mb: null,
		disk_write_mb: null,
		wayland_commits: null,
	});
});

test("the tool tally groups calls by tool, source and outcome, then starts over", () => {
	const tally = createToolTally();
	tally.record({ tool: "tap", via: "webmcp", outcome: "ok", ms: 100 });
	tally.record({ tool: "tap", via: "webmcp", outcome: "ok", ms: 300 });
	tally.record({ tool: "tap", via: "window", outcome: "ok", ms: 50 });
	tally.record({ tool: "shell", via: "webmcp", outcome: "failed", code: "TIMEOUT", ms: 30_000 });
	tally.record({ tool: null, via: "webmcp", outcome: "rejected", code: "BAD_ARGS" });
	assert.deepEqual(
		tally.flush().sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
		[
			{ tool: "shell", via: "webmcp", outcome: "failed", error_code: "TIMEOUT", calls: 1, avg_duration_s: 30, max_duration_s: 30 },
			{ tool: "tap", via: "webmcp", outcome: "ok", error_code: null, calls: 2, avg_duration_s: 0.2, max_duration_s: 0.3 },
			{ tool: "tap", via: "window", outcome: "ok", error_code: null, calls: 1, avg_duration_s: 0.1, max_duration_s: 0.1 },
			{ tool: null, via: "webmcp", outcome: "rejected", error_code: "BAD_ARGS", calls: 1, avg_duration_s: null, max_duration_s: null },
		],
	);
	assert.deepEqual(tally.flush(), []);
});

function fakeCaches(entries) {
	return {
		keys: async () => Object.keys(entries),
		open: async (name) => ({ keys: async () => entries[name].map((url) => ({ url })) }),
	};
}

test("cachedPieces lists the service worker's pieces by cache and never throws", async () => {
	const pieces = await cachedPieces(() => fakeCaches({ "img-pieces-v2": ["s/v1/000000", "s/v1/000001"], other: ["x"] }));
	assert.deepEqual(pieces, new Map([["img-pieces-v2", new Set(["s/v1/000000", "s/v1/000001"])]]));
	assert.equal((await cachedPieces(() => fakeCaches({}))).size, 0);
	assert.equal(await cachedPieces(() => undefined), null);
	assert.equal(await cachedPieces(() => { throw new Error("SecurityError"); }), null);
	assert.equal(await cachedPieces(() => ({ keys: async () => { throw new Error("SecurityError"); } })), null);
});

test("beforeCutoff keeps a value that settles before the cutoff and drops a later one", async () => {
	const early = beforeCutoff(Promise.resolve("listed"));
	await Promise.resolve();
	early.cutoff();
	assert.equal(await early.result, "listed");

	const pending = Promise.withResolvers();
	const late = beforeCutoff(pending.promise);
	late.cutoff();
	pending.resolve("listed");
	assert.equal(await late.result, null);
});

const inCache = (urls, name = "img-pieces-v2") => new Map([[name, new Set(urls)]]);
const UNKNOWN = { image_mb_cached_at_start: null, image_mb_added_to_cache: null, cold_cache: null };

test("imageCacheProps counts reused and newly cached boot pieces, so pruned versions and other images do not count", () => {
	const boot = ["s/", "v/"];
	const before = inCache(["s/v1/0", "s/v1/1", "s/v1/2", "v/v1/0", "webview/v1/0"]);
	const after = inCache(["s/v2/0", "s/v2/1", "v/v1/0", "v/v1/1", "webview/v1/0"]);
	assert.deepEqual(imageCacheProps(before, after, boot), { image_mb_cached_at_start: 1, image_mb_added_to_cache: 3, cold_cache: false });
	assert.deepEqual(imageCacheProps(inCache(["webview/v1/0"]), after, boot), { image_mb_cached_at_start: 0, image_mb_added_to_cache: 4, cold_cache: true });
	assert.deepEqual(imageCacheProps(new Map(), new Map(), boot), { image_mb_cached_at_start: 0, image_mb_added_to_cache: 0, cold_cache: true });
	assert.deepEqual(imageCacheProps(null, after, boot), UNKNOWN);
	assert.deepEqual(imageCacheProps(before, null, boot), UNKNOWN);
});

test("imageCacheProps reports nothing while an old version of a boot image is still cached", () => {
	const before = inCache(["s/v1/0", "s/v1/1"]);
	const after = inCache(["s/v1/1", "s/v2/0", "s/v2/1"]);
	assert.deepEqual(imageCacheProps(before, after, ["s/", "v/"]), UNKNOWN);
});

test("imageCacheProps counts a piece the worker downloaded again into a new cache as added, not reused", () => {
	const before = inCache(["s/v1/0"], "img-pieces-v1");
	const after = inCache(["s/v1/0"], "img-pieces-v2");
	assert.deepEqual(imageCacheProps(before, after, ["s/"]), { image_mb_cached_at_start: 0, image_mb_added_to_cache: 1, cold_cache: true });
});

test("imageCacheProps reports nothing while a boot image sits in two caches", () => {
	const before = inCache(["s/v1/0", "s/v1/1"], "img-pieces-v1");
	const after = new Map([
		["img-pieces-v1", new Set(["s/v1/0"])],
		["img-pieces-v2", new Set(["s/v1/1"])],
	]);
	assert.deepEqual(imageCacheProps(before, after, ["s/"]), UNKNOWN);
});

test("the tracker adds the current context to each event and never throws", () => {
	const sent = [];
	let phase = "loading";
	const client = {
		capture: (event, properties, options) => sent.push(["capture", event, properties, options]),
		register: (properties) => sent.push(["register", properties]),
		logger: { info: (body, attributes) => sent.push(["info", body, attributes]) },
	};
	const tracker = createTracker({ client: () => client, context: () => ({ emulator_phase: phase }) });
	tracker.capture("a", { n: 1 });
	phase = "ready";
	tracker.capture("b", {}, { send_instantly: true });
	tracker.register({ emulator_phase: phase });
	tracker.log("info", "booted", { s: 2 });
	tracker.log("debug", "no such level");
	assert.deepEqual(sent, [
		["capture", "a", { emulator_phase: "loading", n: 1 }, undefined],
		["capture", "b", { emulator_phase: "ready" }, { send_instantly: true }],
		["register", { emulator_phase: "ready" }],
		["info", "booted", { emulator_phase: "ready", s: 2 }],
	]);

	const boom = () => {
		throw new Error("analytics broke");
	};
	const broken = createTracker({ client: () => ({ capture: boom, register: boom, logger: { info: boom } }), context: () => ({}) });
	broken.capture("a");
	broken.register({});
	broken.log("info", "x");
	createTracker({ client: boom, context: () => ({}) }).capture("a");
	createTracker({ client: () => client, context: boom }).capture("a");
	createTracker({ client: () => undefined, context: () => ({}) }).capture("a");
});
