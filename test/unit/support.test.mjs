import { test } from "node:test";
import assert from "node:assert/strict";
import { supportFailure, isolationFailure, keepStorage, webgl2Renderer, BROWSERS } from "../../web/support.js";

const IN_APP = {
	instagram: "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.39 Mobile Safari/537.36 Instagram 356.0.0.41.101 Android (34/14; 420dpi; 1080x2205; Google; Pixel 8; shiba; shiba; en_US; 653640063)",
	facebookIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/490.0.0.38.109;FBBV/671214470;FBDV/iPhone15,3;FBMD/iPhone;FBSN/iOS;FBSV/18.1;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5;FBRV/673441497]",
	tiktokIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_37.5.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US",
	xAndroid: "Mozilla/5.0 (Linux; Android 13; SM-S911B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.107 Mobile Safari/537.36 TwitterAndroid",
	xIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/12.26",
	androidWebView: "Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A.241105.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.81 Mobile Safari/537.36",
};
const BROWSER = {
	chromeAndroid: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36",
	safariIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
	firefoxMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0",
};

test("an app's built-in browser is told to open the page in a browser", () => {
	for (const [app, ua] of Object.entries(IN_APP)) {
		const f = isolationFailure(ua);
		assert.equal(f.title, "Open this page in your browser", app);
		assert.match(f.text, /built-in browser/, app);
	}
});

test("a browser without isolation is told what it lacks, with the browsers that have it", () => {
	for (const [name, ua] of Object.entries(BROWSER)) {
		const f = isolationFailure(ua);
		assert.equal(f.title, "This browser can't run it", name);
		assert.match(f.text, /cross-origin isolation/, name);
		assert.ok(f.text.includes(BROWSERS), name);
	}
	assert.equal(isolationFailure("").title, "This browser can't run it");
});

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
