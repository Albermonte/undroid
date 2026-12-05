import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WS from "ws";
import { startBridge } from "../../scripts/bridge/server.mjs";
import { bridgeClient } from "./bridge-client.mjs";
import { STORAGE_KEY, createComputerLink, parsePairCode } from "../../web/computer/link.js";

const ORIGIN = "http://127.0.0.1:8788";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, ms = 5000) => {
	for (const end = Date.now() + ms; !check() && Date.now() < end;) await pause(10);
	return check();
};

/** Browser stand-ins: a WebSocket that sends the page's Origin, a WebSocketStream on top of it, localStorage. */
function browser() {
	let sockets = 0;
	class PageSocket extends WS {
		constructor(url) {
			super(url, { origin: ORIGIN });
			sockets++;
		}
	}
	class PageStream {
		constructor(url) {
			const ws = /** @type {any} */ (new PageSocket(url));
			ws.binaryType = "arraybuffer";
			this.close = () => ws.close();
			this.opened = new Promise((resolve, reject) => {
				ws.once("error", reject);
				ws.once("open", () => {
					const readable = new ReadableStream({
						start(c) {
							ws.on("message", (d, isBinary) => c.enqueue(isBinary ? new Uint8Array(/** @type {ArrayBuffer} */ (d)) : d.toString()));
							ws.on("close", () => { try { c.close(); } catch {} });
						},
					});
					const writable = new WritableStream({ write: (chunk) => new Promise((r) => ws.send(chunk, () => r(undefined))), close: () => ws.close() });
					resolve({ readable, writable });
				});
			});
		}
	}
	const items = new Map();
	const storage = { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, String(v)), removeItem: (k) => items.delete(k) };
	return { WebSocket: PageSocket, WebSocketStream: PageStream, storage, sockets: () => sockets };
}

async function bridge(t, opts = {}) {
	const statePath = join(mkdtempSync(join(tmpdir(), "bridge-")), "b.json");
	const b = await startBridge({ wsPort: 0, adbPort: 0, origins: [ORIGIN], statePath, adb: null, ...opts });
	t.after(() => b.close());
	return { b, statePath };
}

function link(page, opts = {}) {
	const states = [];
	const l = createComputerLink({
		WebSocket: page.WebSocket,
		WebSocketStream: page.WebSocketStream,
		storage: page.storage,
		permission: async () => "granted",
		loopbackPage: true,
		log: () => {},
		onChange: (s) => states.push(s),
		retryMs: 100,
		dialRetryMs: 50,
		...opts,
	});
	return { l, states, kind: () => l.state().kind };
}

test("parsePairCode", () => {
	assert.deepEqual(parsePairCode(" 1234 5678 "), { code: "12345678", port: 47555 });
	assert.deepEqual(parsePairCode("1234-5678"), { code: "12345678", port: 47555 });
	assert.deepEqual(parsePairCode("12345678@47600"), { code: "12345678", port: 47600 });
	assert.deepEqual(parsePairCode("1234-5678 @ 47600"), { code: "12345678", port: 47600 });
	assert.equal(parsePairCode("123-4567"), null);
	assert.equal(parsePairCode("1234-5678@99999"), null);
	assert.equal(parsePairCode("abcd-efgh"), null);
});

test("pairing links and stores the token", async (t) => {
	const { b } = await bridge(t);
	const page = browser();
	const { l } = link(page);
	const s = await l.pair(b.code());
	assert.equal(s.kind, "linked");
	assert.equal(s.adbPort, b.adbPort);
	assert.equal(s.internet, "site");
	const stored = JSON.parse(page.storage.getItem(STORAGE_KEY));
	assert.equal(stored.port, b.wsPort);
	assert.match(stored.token, /^[A-Za-z0-9_-]{43}$/);
	await l.forget();
});

test("a wrong code is refused and nothing is stored", async (t) => {
	const { b } = await bridge(t);
	const page = browser();
	const { l } = link(page);
	const s = await l.pair(`00000000@${b.wsPort}`);
	assert.equal(s.kind, "off");
	assert.equal(s.error, "code");
	assert.equal(page.storage.getItem(STORAGE_KEY), null);
});

test("no stored token: atBoot opens no socket", async () => {
	const page = browser();
	const { l } = link(page);
	assert.equal(await l.atBoot({ timeoutMs: 500 }), null);
	assert.equal(page.sockets(), 0);
	assert.equal(l.state().kind, "off");
});

test("a page that is not on loopback waits for the permission before any socket", async () => {
	const page = browser();
	page.storage.setItem(STORAGE_KEY, JSON.stringify({ token: "x".repeat(43), port: 47555 }));
	const { l } = link(page, { loopbackPage: false, permission: async () => "prompt" });
	assert.equal(await l.atBoot({ timeoutMs: 500 }), null);
	assert.equal(page.sockets(), 0);
	assert.equal(l.state().kind, "permission");
});

test("atBoot gives the relay URL after an authenticated hello", async (t) => {
	const { b } = await bridge(t);
	const token = await bridgeClient(b.wsPort, ORIGIN).pair(b.code());
	const other = browser();
	other.storage.setItem(STORAGE_KEY, JSON.stringify({ token, port: b.wsPort }));
	const { l } = link(other);
	const url = await l.atBoot({ timeoutMs: 1500 });
	assert.equal(url, `ws://127.0.0.1:${b.wsPort}/wisp/?t=${encodeURIComponent(token)}`);
	assert.equal(l.state().kind, "linked");
	await l.forget();
});

test("a token the helper forgot is dropped", async (t) => {
	const { b } = await bridge(t);
	const page = browser();
	page.storage.setItem(STORAGE_KEY, JSON.stringify({ token: "x".repeat(43), port: b.wsPort }));
	const { l } = link(page);
	assert.equal((await l.connect()).kind, "forgotten");
	assert.equal(page.storage.getItem(STORAGE_KEY), null);
	assert.equal(await l.atBoot({ timeoutMs: 500 }), null);
});

test("a second tab is told the computer is busy", async (t) => {
	const { b } = await bridge(t);
	const one = browser();
	const first = link(one);
	await first.l.pair(b.code());
	const two = browser();
	two.storage.setItem(STORAGE_KEY, one.storage.getItem(STORAGE_KEY));
	const second = link(two);
	assert.equal((await second.l.connect()).kind, "busy");
	await second.l.forget();
	await first.l.forget();
});

test("helper not running, by permission state", async () => {
	for (const [permission, loopbackPage, kind] of [["granted", false, "no-helper"], ["denied", false, "denied"], ["prompt", false, "permission"], ["prompt", true, "no-helper"]]) {
		const page = browser();
		page.storage.setItem(STORAGE_KEY, JSON.stringify({ token: "x".repeat(43), port: 9 }));
		const { l } = link(page, { permission: async () => permission, loopbackPage, retryMs: 60_000 });
		assert.equal((await l.connect()).kind, kind, `${permission} ${loopbackPage}`);
		await l.forget();
	}
});

test("the link comes back by itself after the helper restarts", async (t) => {
	const { b, statePath } = await bridge(t);
	const page = browser();
	const { l, kind } = link(page);
	await l.pair(b.code());
	const wsPort = b.wsPort, adbPort = b.adbPort;
	l.setInternet("computer");
	await b.close();
	assert.equal(await until(() => kind() === "lost"), true);
	assert.equal(l.state().relayDropped, true);
	const again = await startBridge({ wsPort, adbPort, origins: [ORIGIN], statePath, adb: null });
	t.after(() => again.close());
	assert.equal(await until(() => kind() === "linked", 3000), true);
	await l.forget();
});

test("a dial before the VM is attached fails at once", async (t) => {
	const { b } = await bridge(t);
	const page = browser();
	const { l } = link(page);
	await l.pair(b.code());
	const s = connect(b.adbPort, "127.0.0.1");
	s.on("error", () => {});
	const start = Date.now();
	await new Promise((r) => s.once("close", r));
	assert.ok(Date.now() - start < 1000);
	await l.forget();
});

test("a dial reaches adbd once it accepts, after refusals", async (t) => {
	const { b } = await bridge(t);
	const page = browser();
	const { l } = link(page);
	await l.pair(b.code());
	let tries = 0;
	const guestIn = [];
	/** @type {WritableStreamDefaultWriter<Uint8Array>} */
	let guestOut;
	const vsock = {
		async connect(port) {
			assert.equal(port, 5555);
			if (++tries <= 2) throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
			const out = new TransformStream();
			guestOut = out.writable.getWriter();
			return {
				readable: out.readable,
				writable: new WritableStream({ write: (c) => { guestIn.push(Buffer.from(c).toString()); } }),
				close: () => {},
				closed: new Promise(() => {}),
			};
		},
	};
	l.attachVm(vsock);
	const s = connect(b.adbPort, "127.0.0.1");
	const got = [];
	s.on("data", (d) => got.push(d.toString()));
	s.write("CNXN");
	assert.equal(await until(() => guestIn.join("") === "CNXN"), true);
	assert.equal(tries, 3);
	await guestOut.write(new TextEncoder().encode("OKAY"));
	assert.equal(await until(() => got.join("") === "OKAY"), true);
	s.destroy();
	await l.forget();
});

test("a relay that drops while Android uses it is reported", async (t) => {
	const { b } = await bridge(t);
	const page = browser();
	const { l } = link(page);
	await l.pair(b.code());
	l.setInternet("computer");
	const { token } = JSON.parse(page.storage.getItem(STORAGE_KEY));
	const wisp = await bridgeClient(b.wsPort, ORIGIN).open(`/wisp/?t=${token}`);
	await pause(100);
	assert.equal(l.state().relayDropped, false);
	wisp.close();
	assert.equal(await until(() => l.state().relayDropped === true), true);
	await l.forget();
});

test("forget while Android uses the helper's relay reports the drop", async (t) => {
	const { b } = await bridge(t);
	const page = browser();
	const { l } = link(page);
	await l.pair(b.code());
	l.setInternet("computer");
	const s = await l.forget();
	assert.equal(s.kind, "off");
	assert.equal(s.relayDropped, true);
});

test("forget revokes the token at the helper", async (t) => {
	const { b } = await bridge(t);
	const page = browser();
	const { l } = link(page);
	await l.pair(b.code());
	const { token } = JSON.parse(page.storage.getItem(STORAGE_KEY));
	await l.forget();
	assert.equal(l.state().kind, "off");
	assert.equal(page.storage.getItem(STORAGE_KEY), null);
	const probe = await bridgeClient(b.wsPort, ORIGIN).open("/link");
	probe.send({ token });
	assert.equal((await probe.next()).reason, "token");
});
