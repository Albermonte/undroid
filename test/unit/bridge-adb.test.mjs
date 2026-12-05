import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridge } from "../../scripts/bridge/server.mjs";
import { bridgeClient } from "./bridge-client.mjs";

const ORIGIN = "http://127.0.0.1:8788";
const MiB = 1 << 20;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (check, ms = 5000) => {
	for (const end = Date.now() + ms; !check() && Date.now() < end;) await pause(10);
	return check();
};

async function linked(t, opts = {}) {
	const b = await startBridge({ wsPort: 0, adbPort: 0, origins: [ORIGIN], statePath: join(mkdtempSync(join(tmpdir(), "bridge-")), "b.json"), adb: null, ...opts });
	t.after(() => b.close());
	const client = bridgeClient(b.wsPort, ORIGIN);
	const token = await client.pair(b.code());
	const link = await client.open("/link");
	link.send({ token });
	assert.equal((await link.next()).ok, true);
	const dial = async () => {
		const m = await link.next();
		assert.equal(m.type, "dial");
		assert.match(m.id, /^[A-Za-z0-9_-]{22}$/);
		return m.id;
	};
	const adbFor = (id, tok = token) => client.open(`/adb?t=${encodeURIComponent(tok)}&id=${encodeURIComponent(id)}`);
	return { b, client, token, link, dial, adbFor };
}

function tcp(port) {
	const s = connect(port, "127.0.0.1");
	const got = [];
	let closed = false;
	s.on("data", (d) => got.push(d));
	s.on("close", () => { closed = true; });
	s.on("error", () => {});
	return { s, got, bytes: () => Buffer.concat(got), isClosed: () => closed };
}
const received = (bin) => bin.reduce((n, b) => n + b.length, 0);

test("adb: with no linked page a connection is closed at once", async (t) => {
	const b = await startBridge({ wsPort: 0, adbPort: 0, origins: [ORIGIN], statePath: join(mkdtempSync(join(tmpdir(), "bridge-")), "b.json"), adb: null });
	t.after(() => b.close());
	assert.notEqual(b.adbPort, 0);
	const c = tcp(b.adbPort);
	assert.equal(await until(c.isClosed, 2000), true);
});

test("adb: /adb needs a pending id and the link's own token", async (t) => {
	const { b, client, dial, adbFor } = await linked(t);
	const other = await client.pair(b.code());
	const c = tcp(b.adbPort);
	const id = await dial();
	assert.equal((await adbFor("A".repeat(22))).status, 401);
	assert.equal((await adbFor(id, other)).status, 401);
	assert.equal((await adbFor(id, "x".repeat(43))).status, 401);
	await pause(50);
	assert.equal(c.isClosed(), false);
	const page = await adbFor(id);
	assert.equal(page.status, 101);
	assert.equal((await adbFor(id)).status, 401);
	c.s.destroy();
});

test("adb: two connections each reach their own stream", async (t) => {
	const { b, dial, adbFor } = await linked(t);
	const one = tcp(b.adbPort);
	const id1 = await dial();
	const two = tcp(b.adbPort);
	const id2 = await dial();
	assert.notEqual(id1, id2);
	const p1 = await adbFor(id1), p2 = await adbFor(id2);
	one.s.write(Buffer.alloc(1000, "A"));
	two.s.write(Buffer.alloc(1000, "B"));
	await until(() => received(p1.binary) === 1000 && received(p2.binary) === 1000);
	assert.deepEqual(Buffer.concat(p1.binary), Buffer.alloc(1000, "A"));
	assert.deepEqual(Buffer.concat(p2.binary), Buffer.alloc(1000, "B"));
	p1.ws.send(Buffer.from("to-one"));
	p2.ws.send(Buffer.from("to-two"));
	await until(() => one.bytes().length === 6 && two.bytes().length === 6);
	assert.equal(one.bytes().toString(), "to-one");
	assert.equal(two.bytes().toString(), "to-two");
	one.s.destroy();
	two.s.destroy();
});

test("adb: the computer sends no more than the credit window", async (t) => {
	const { b, dial, adbFor } = await linked(t);
	const c = tcp(b.adbPort);
	const id = await dial();
	const page = await adbFor(id);
	c.s.write(Buffer.alloc(4 * MiB, 7));
	await until(() => received(page.binary) >= MiB);
	await pause(500);
	assert.equal(received(page.binary), MiB);
	page.send({ credit: 65536 });
	await until(() => received(page.binary) >= MiB + 65536);
	await pause(300);
	assert.equal(received(page.binary), MiB + 65536);
	c.s.destroy();
});

test("adb: a slow adb reader stops the helper reading the page", async (t) => {
	const { b, dial, adbFor } = await linked(t);
	const c = tcp(b.adbPort);
	c.s.pause();
	const id = await dial();
	const page = await adbFor(id);
	const total = 32 * MiB;
	const frame = Buffer.alloc(65536);
	for (let i = 0; i < total / frame.length; i++) {
		frame.fill(i % 251);
		page.ws.send(Buffer.from(frame));
	}
	await pause(1000);
	assert.ok(page.ws.bufferedAmount > 16 * MiB, `bufferedAmount ${page.ws.bufferedAmount}`);
	c.s.resume();
	assert.equal(await until(() => c.bytes().length === total, 20_000), true);
	const all = c.bytes();
	for (let i = 0; i < total / frame.length; i++) assert.equal(all[i * frame.length], i % 251);
	c.s.destroy();
});

test("adb: closing either side closes the other", async (t) => {
	const { b, dial, adbFor } = await linked(t);
	const c1 = tcp(b.adbPort);
	const p1 = await adbFor(await dial());
	p1.close();
	assert.equal(await until(c1.isClosed), true);
	const c2 = tcp(b.adbPort);
	const p2 = await adbFor(await dial());
	c2.s.destroy();
	assert.equal(typeof (await p2.closed), "number");
});

test("adb: dial-failed and a dial timeout close the connection", async (t) => {
	const { b, link, dial } = await linked(t, { dialTimeoutMs: 200 });
	const c1 = tcp(b.adbPort);
	link.send({ type: "dial-failed", id: await dial() });
	assert.equal(await until(c1.isClosed, 1000), true);
	const c2 = tcp(b.adbPort);
	await dial();
	assert.equal(await until(c2.isClosed, 1000), true);
});

test("adb: forget closes /adb sockets and their connections", async (t) => {
	const { b, link, dial, adbFor } = await linked(t);
	const c = tcp(b.adbPort);
	const page = await adbFor(await dial());
	link.send({ type: "forget" });
	assert.equal(await page.closed, 4401);
	assert.equal(await until(c.isClosed), true);
});

test("adb: closing the link closes pending and open connections", async (t) => {
	const { b, link, dial, adbFor } = await linked(t);
	const open = tcp(b.adbPort);
	await adbFor(await dial());
	const waiting = tcp(b.adbPort);
	await dial();
	link.close();
	assert.equal(await until(() => open.isClosed() && waiting.isClosed()), true);
	assert.equal(typeof (await link.closed), "number");
});
