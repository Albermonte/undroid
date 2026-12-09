import { test } from "node:test";
import assert from "node:assert/strict";
import { supportFailure, keepStorage, webgl2Renderer, BROWSERS } from "../../web/support.js";

const supported = { ok: true, wasm: true, bigint: true, jspi: true, memory64: true, problems: [] };

test("a browser with what the kernel needs is no failure", () => {
	assert.equal(supportFailure(supported), null);
});

test("a browser without JSPI is told so, with the browsers that have it", () => {
	const f = supportFailure({ ...supported, ok: false, jspi: false, problems: ["WebAssembly.Suspending and WebAssembly.promising not defined (no JSPI)"] });
	assert.equal(f.title, "This browser can't run it");
	assert.match(f.text, /WebAssembly stack switching \(JSPI\)/);
	assert.ok(f.text.includes(BROWSERS));
	assert.doesNotMatch(f.text, /Suspending/);
});

test("a browser without WebAssembly is told that, not JSPI", () => {
	const f = supportFailure({ ...supported, ok: false, wasm: false, jspi: false, problems: ["WebAssembly is unavailable"] });
	assert.match(f.text, /lacks WebAssembly\./);
	assert.doesNotMatch(f.text, /JSPI/);
});

const fakeStorage = ({ persisted = false, granted = true, fail = false } = {}) => {
	const calls = [];
	return {
		calls,
		persisted: async () => {
			calls.push("persisted");
			return persisted;
		},
		persist: async () => {
			calls.push("persist");
			if (fail) throw new Error("denied by policy");
			return granted;
		},
	};
};

test("keepStorage asks to keep the site's storage", async () => {
	const s = fakeStorage();
	assert.equal(await keepStorage(s), "granted");
	assert.deepEqual(s.calls, ["persisted", "persist"]);
	assert.equal(await keepStorage(fakeStorage({ granted: false })), "denied");
});

test("keepStorage does not ask again when the storage is kept", async () => {
	const s = fakeStorage({ persisted: true });
	assert.equal(await keepStorage(s), "persisted");
	assert.deepEqual(s.calls, ["persisted"]);
});

test("keepStorage without the Storage API, or when it throws, is unavailable", async () => {
	assert.equal(await keepStorage(undefined), "unavailable");
	assert.equal(await keepStorage({}), "unavailable");
	assert.equal(await keepStorage(fakeStorage({ fail: true })), "unavailable");
});

function fakeCanvas({ renderer, unmasked = null }) {
	const lost = [];
	const gl = {
		RENDERER: 0x1f01,
		getParameter: (p) => (p === 0x1f01 ? renderer : p === 0x9246 ? unmasked : null),
		getExtension: (name) => {
			if (name === "WEBGL_debug_renderer_info") return unmasked === null ? null : { UNMASKED_RENDERER_WEBGL: 0x9246 };
			if (name === "WEBGL_lose_context") return { loseContext: () => lost.push(true) };
			return null;
		},
	};
	return { lost, getContext: (type) => (type === "webgl2" ? gl : null) };
}

test("webgl2Renderer names the GPU and lets the context go", () => {
	const canvas = fakeCanvas({ renderer: "ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)" });
	assert.equal(webgl2Renderer(canvas), "ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)");
	assert.equal(canvas.lost.length, 1);
});

test("webgl2Renderer reads the unmasked name when the browser masks it", () => {
	const canvas = fakeCanvas({ renderer: "WebKit WebGL", unmasked: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)" });
	assert.match(webgl2Renderer(canvas), /SwiftShader/);
});

test("webgl2Renderer is empty without WebGL 2", () => {
	assert.equal(webgl2Renderer({ getContext: () => null }), "");
	assert.equal(webgl2Renderer(null), "");
});

test("webgl2Renderer runs on its own, as a worker's source", () => {
	const run = new Function("canvas", `return (${webgl2Renderer})(canvas);`);
	assert.equal(run(fakeCanvas({ renderer: "Mali-G715" })), "Mali-G715");
});
