import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer as httpServer } from "node:http";
import { createServer as tcpServer } from "node:net";
import { once } from "node:events";
import { attachWisp, nodeConnect } from "../../scripts/wisp-node.mjs";
import { wispSession } from "../../cloudflare/wisp.js";

const T_CONNECT = 1, T_DATA = 2, T_CONTINUE = 3, T_CLOSE = 4;
const R_UNREACHABLE = 0x42, R_BLOCKED = 0x48, R_THROTTLED = 0x49;

async function relay(t) {
	const server = httpServer((_, res) => res.end());
	attachWisp(server);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => server.close());
	const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
	return `127.0.0.1:${port}`;
}

function open(t, url, origin) {
	return new Promise((resolve) => {
		const ws = new WebSocket(url, { headers: { Origin: origin } });
		ws.binaryType = "arraybuffer";
		t.after(() => ws.close());
		const got = [];
		ws.addEventListener("message", (e) => got.push(new Uint8Array(e.data)));
		ws.addEventListener("open", () => resolve({ ws, got, ok: true }));
		ws.addEventListener("error", () => resolve({ ws, got, ok: false }));
	});
}

const until = async (check) => {
	for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
};

test("relay: opens for the page's own origin and starts with CONTINUE", async (t) => {
	const host = await relay(t);
	const { got, ok } = await open(t, `ws://${host}/wisp/`, `http://${host}`);
	assert.ok(ok);
	await until(() => got.length > 0);
	assert.deepEqual([...got[0]], [T_CONTINUE, 0, 0, 0, 0, 128, 0, 0, 0]);
});

test("relay: refuses other origins and other paths", async (t) => {
	const host = await relay(t);
	assert.equal((await open(t, `ws://${host}/wisp/`, "https://evil.test")).ok, false);
	assert.equal((await open(t, `ws://${host}/other/`, `http://${host}`)).ok, false);
});

test("relay: blocks a CONNECT to loopback", async (t) => {
	const host = await relay(t);
	const { ws, got } = await open(t, `ws://${host}/wisp/`, `http://${host}`);
	const host8 = new TextEncoder().encode("127.0.0.1");
	ws.send(Uint8Array.of(T_CONNECT, 9, 0, 0, 0, 1, 80, 0, ...host8));
	await until(() => got.some((p) => p[0] === T_CLOSE));
	assert.deepEqual([...got.find((p) => p[0] === T_CLOSE)], [T_CLOSE, 9, 0, 0, 0, R_BLOCKED]);
});

test("relay: answers a CONNECT to a name that does not resolve with CLOSE, and keeps serving", async (t) => {
	const host = await relay(t);
	const { ws, got } = await open(t, `ws://${host}/wisp/`, `http://${host}`);
	const name = new TextEncoder().encode("no-such-host.invalid");
	ws.send(Uint8Array.of(T_CONNECT, 5, 0, 0, 0, 1, 187, 1, ...name));
	for (let i = 0; i < 50 && !got.some((p) => p[0] === T_CLOSE); i++) await new Promise((r) => setTimeout(r, 100));
	assert.deepEqual([...got.find((p) => p[0] === T_CLOSE)], [T_CLOSE, 5, 0, 0, 0, R_UNREACHABLE]);
	await new Promise((r) => setTimeout(r, 50));
	const again = await open(t, `ws://${host}/wisp/`, `http://${host}`);
	assert.ok(again.ok);
});

async function countingServer(t) {
	let count = 0;
	const listener = tcpServer((s) => { count++; s.end(); });
	listener.listen(0, "127.0.0.1");
	await once(listener, "listening");
	t.after(() => listener.close());
	const { port } = /** @type {import("node:net").AddressInfo} */ (listener.address());
	return { port, count: () => count };
}

test("nodeConnect never dials a non-canonical loopback literal", async (t) => {
	const { port, count } = await countingServer(t);
	for (const hostname of ["0:0:0:0:0:ffff:7f00:1", "127.1", "[::ffff:127.0.0.1]"]) {
		const c = nodeConnect({ hostname, port });
		await assert.rejects(c.opened, /blocked address/, hostname);
		c.close();
	}
	await new Promise((r) => setTimeout(r, 50));
	assert.equal(count(), 0);
});

test("nodeConnect applies an extra check after DNS", async (t) => {
	const { port, count } = await countingServer(t);
	const seen = [];
	const blocked = (a) => { seen.push(a); return a === "127.0.0.1" || a === "::1"; };
	const c = nodeConnect({ hostname: "localhost", port }, { blocked });
	await assert.rejects(c.opened, /blocked address/);
	c.close();
	await new Promise((r) => setTimeout(r, 50));
	assert.equal(count(), 0);
	assert.ok(seen.includes("localhost"));
});

test("nodeConnect checks the address it reached", async (t) => {
	const { port, count } = await countingServer(t);
	const seen = [];
	const c = nodeConnect({ hostname: "127.0.0.1", port }, { blocked: (a) => { seen.push(a); return seen.length > 1; } });
	await assert.rejects(c.opened, /blocked address/);
	c.close();
	assert.deepEqual(seen, ["127.0.0.1", "127.0.0.1"]);
	await until(() => count() === 1);
});

function fakeWs() {
	const target = new EventTarget();
	const sent = [];
	return {
		sent,
		send: (b) => sent.push(new Uint8Array(b)),
		close: () => target.dispatchEvent(new Event("close")),
		addEventListener: (type, fn) => target.addEventListener(type, fn),
		deliver: (bytes) => target.dispatchEvent(Object.assign(new Event("message"), { data: bytes.buffer })),
	};
}

test("wispSession takes its limits as options", async () => {
	const ws = fakeWs();
	const pending = () => ({ opened: new Promise(() => {}), readable: new ReadableStream(), writable: new WritableStream(), close() {} });
	wispSession(ws, pending, { maxStreams: 1 });
	const host = new TextEncoder().encode("example.com");
	ws.deliver(Uint8Array.of(T_CONNECT, 1, 0, 0, 0, 1, 80, 0, ...host));
	ws.deliver(Uint8Array.of(T_CONNECT, 2, 0, 0, 0, 1, 80, 0, ...host));
	await until(() => ws.sent.some((p) => p[0] === T_CLOSE));
	assert.deepEqual([...ws.sent.find((p) => p[0] === T_CLOSE)], [T_CLOSE, 2, 0, 0, 0, R_THROTTLED]);
	ws.close();
});

function dial() {
	let open, fail;
	const opened = new Promise((resolve, reject) => { open = resolve; fail = reject; });
	const writes = [];
	const socket = { opened, readable: new ReadableStream(), writable: new WritableStream({ write: (chunk) => { writes.push(chunk); } }), close() {} };
	return { socket, writes, open: () => open(), fail: () => fail(new Error("connection refused")) };
}
const connectTo = (host) => Uint8Array.of(T_CONNECT, 1, 0, 0, 0, 1, 80, 0, ...new TextEncoder().encode(host));
const turns = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

test("wispSession writes nothing queued to a socket whose dial failed", async () => {
	const ws = fakeWs();
	const d = dial();
	wispSession(ws, () => d.socket);
	ws.deliver(connectTo("example.com"));
	for (const b of [1, 2, 3]) ws.deliver(Uint8Array.of(T_DATA, 1, 0, 0, 0, b));
	await turns(5);
	d.fail();
	await until(() => ws.sent.some((p) => p[0] === T_CLOSE));
	await turns(5);
	assert.deepEqual(d.writes, []);
	assert.deepEqual(ws.sent.filter((p) => p[0] === T_CLOSE).map((p) => [...p]), [[T_CLOSE, 1, 0, 0, 0, R_UNREACHABLE]]);
	ws.close();
});

test("wispSession leaves no dial timer once a dial opens, fails or its session ends", async () => {
	const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
	const settles = { opens: (d) => d.open(), fails: (d) => d.fail(), "session ends": (_, ws) => ws.close() };
	for (const [name, settle] of Object.entries(settles)) {
		const ws = fakeWs();
		const d = dial();
		wispSession(ws, () => d.socket);
		const before = timers();
		ws.deliver(connectTo("example.com"));
		await turns(5);
		assert.equal(timers(), before + 1, name);
		settle(d, ws);
		await turns(5);
		assert.equal(timers(), before, name);
		ws.close();
	}
});

test("nodeConnect: refuses blocked addresses, also when DNS returns one", async (t) => {
	const listener = tcpServer((s) => s.end());
	listener.listen(0, "127.0.0.1");
	await once(listener, "listening");
	t.after(() => listener.close());
	const { port } = /** @type {import("node:net").AddressInfo} */ (listener.address());
	for (const hostname of ["127.0.0.1", "localhost."]) {
		const socket = nodeConnect({ hostname, port });
		t.after(() => socket.close());
		await assert.rejects(socket.opened, /blocked address/, hostname);
	}
});
