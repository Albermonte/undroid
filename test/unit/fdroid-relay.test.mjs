import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogApps } from "../../scripts/fdroid.mjs";
import { cloudflareDenied } from "../../cloudflare/cloudflare-address.js";
import { fetchApk } from "../../cloudflare/apk.js";
import { watchRelayNotice } from "../../web/relay-notice.js";
import { wispSession } from "../../cloudflare/wisp.js";

test("F-Droid picks the latest compatible stable APK signed by the preferred signer", () => {
	const version = (versionCode, nativecode, extra = {}) => ({
		file: { name: `/org.demo_${versionCode}.apk`, sha256: "a".repeat(64), size: 12 },
		manifest: { nativecode, versionCode, signer: { sha256: ["signer"] }, usesSdk: { targetSdkVersion: 36 } }, ...extra,
	});
	const versions = [version(1, []), version(4, ["arm64-v8a"]), version(5, ["x86"]), version(6, [], { releaseChannels: ["Beta"] })];
	const [app] = catalogApps({ "org.demo": { metadata: { preferredSigner: "signer" }, versions } });
	assert.equal(app.file, "org.demo_4.apk");
});

test("APK downloads stay on the official repository and accept only APK paths", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
		assert.equal(url, "https://f-droid.org/repo/org.demo_1.apk");
		assert.equal(init.redirect, "manual");
		return new Response("package");
	});
	assert.equal((await fetchApk("/fdroid/https://elsewhere.test/app.apk", "GET")).status, 404);
	assert.equal((await fetchApk("/fdroid/org.demo_1.apk", "POST")).status, 405);
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(await (await fetchApk("/fdroid/org.demo_1.apk", "GET")).text(), "package");
});

test("classifies a Workers refusal only for an edge address or verified edge DNS answers", async (t) => {
	const refusal = new Error("proxy request failed, cannot connect to the specified address");
	const addresses = { A: "104.16.0.1", AAAA: "2606:4700::1" };
	const lookup = t.mock.method(globalThis, "fetch", async (url) => {
		const type = url.searchParams.get("type");
		return Response.json({ Status: 0, Answer: [{ type: type === "A" ? 1 : 28, data: addresses[type] }] });
	});
	assert.equal(await cloudflareDenied("site.test", new Error("connection reset")), false);
	assert.equal(await cloudflareDenied("192.168.3.8", refusal), false);
	assert.equal(await cloudflareDenied("104.16.0.1", refusal), true);
	assert.equal(lookup.mock.callCount(), 0);
	assert.equal(await cloudflareDenied("site.test", refusal), true);
	assert.equal(await cloudflareDenied("site.test", new Error("connect failed"), true), true);
	addresses.A = "10.0.0.1";
	assert.equal(await cloudflareDenied("site.test", refusal), false);
});

test("a failed edge connection sends its own close reason even with pending guest data", async () => {
	const ws = new EventTarget();
	const sent = [];
	Object.assign(ws, { send: (frame) => sent.push([...frame]) });
	const refused = new Error("proxy request failed, cannot connect to the specified address");
	wispSession(ws, () => ({ opened: Promise.reject(refused), writable: new WritableStream(), close() {} }), { cloudflareDenied });
	const host = new TextEncoder().encode("104.16.0.1");
	for (const bytes of [[1, 1, 0, 0, 0, 1, 187, 1, ...host], [2, 1, 0, 0, 0, 42]]) {
		ws.dispatchEvent(new MessageEvent("message", { data: Uint8Array.from(bytes) }));
	}
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(sent.filter((f) => f[0] === 4), [[4, 1, 0, 0, 0, 0xcf]]);
	const button = {};
	const notice = { hidden: true, querySelector: () => button };
	const line = watchRelayNotice(notice);
	line("[net] tcp 198.18.0.1:443: wisp: host unreachable");
	assert.equal(notice.hidden, true);
	line("[net] tcp connect 198.18.0.1:443: wisp: close reason 0xcf");
	assert.equal(notice.hidden, false);
	button.onclick();
	line("[net] tcp 198.18.0.2:443: wisp: close reason 0xcf");
	assert.equal(notice.hidden, true);
});

test("Stremio streams only the pinned Android TV ARM64 release", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
		assert.equal(url, "https://dl.strem.io/android/v1.10.4-androidTV/com.stremio.one-1.10.4-33145732-arm64-v8a.apk");
		assert.deepEqual(init, { method: "GET", redirect: "manual" });
		return new Response("TV APK");
	});
	assert.equal((await fetchApk("/stremio-1.10.4.apk", "POST")).status, 405);
	assert.equal((await fetchApk("/stremio-other.apk", "GET")).status, 404);
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(await (await fetchApk("/stremio-1.10.4.apk", "GET")).text(), "TV APK");
});
