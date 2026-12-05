import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridge } from "../../scripts/bridge/server.mjs";
import { localBlocked } from "../../scripts/bridge/local-block.mjs";
import { bridgeClient } from "./bridge-client.mjs";

const ORIGIN = "http://127.0.0.1:8788", OTHER = "https://undroid.run";
const T_CONNECT = 1, T_CLOSE = 4, R_UNREACHABLE = 0x42, R_BLOCKED = 0x48;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** @returns {import("node:os").NetworkInterfaceInfo} */
const nic = (address, cidr) => /** @type {any} */ ({ address, cidr, family: address.includes(":") ? "IPv6" : "IPv4", internal: false, netmask: "", mac: "", scopeid: 0 });

test("localBlocked covers interface addresses, their subnets, a global IPv6 /48 and --block", () => {
	const ifs = { en0: [nic("203.0.113.7", "203.0.113.7/24"), nic("2001:db8:5:6::9", "2001:db8:5:6::9/64")] };
	const interfaces = () => ifs;
	assert.equal(localBlocked("203.0.113.200", { interfaces }), true);
	assert.equal(localBlocked("203.0.113.7", { interfaces }), true);
	assert.equal(localBlocked("::ffff:203.0.113.9", { interfaces }), true);
	assert.equal(localBlocked("2001:db8:5:ffff::1", { interfaces }), true);
	assert.equal(localBlocked("2001:db8:6::1", { interfaces }), false);
	assert.equal(localBlocked("198.51.100.1", { interfaces }), false);
	assert.equal(localBlocked("198.51.100.1", { interfaces, blocks: ["198.51.100.0/24"] }), true);
	assert.equal(localBlocked("example.com", { interfaces }), false);
	ifs.utun4 = [nic("100.100.1.2", "100.100.1.2/32")];
	assert.equal(localBlocked("100.100.1.2", { interfaces }), true);
});

test("localBlocked sees an IPv4 address in its IPv4-compatible and NAT64 spellings", () => {
	const interfaces = () => ({ en0: [nic("203.0.113.5", "203.0.113.5/24")] });
	for (const a of ["::ffff:203.0.113.9", "::203.0.113.9", "64:ff9b::203.0.113.9", "64:ff9b:1:cb00:71:900::"]) assert.equal(localBlocked(a, { interfaces }), true, a);
	assert.equal(localBlocked("64:ff9b::c633:6401", { blocks: ["198.51.100.0/24"], interfaces: () => ({}) }), true);
	assert.equal(localBlocked("64:ff9b::8.8.8.8", { interfaces }), false);
});

test("--block takes a bare address, and a value it cannot read stops the helper", async () => {
	assert.equal(localBlocked("203.0.113.5", { blocks: ["203.0.113.5"], interfaces: () => ({}) }), true);
	assert.equal(localBlocked("2001:db8::7", { blocks: ["2001:db8::7"], interfaces: () => ({}) }), true);
	const statePath = join(mkdtempSync(join(tmpdir(), "bridge-")), "b.json");
	for (const bad of ["10.0.0.0/33", "a/24", "203.0.113.0/24,198.51.100.0/24"]) {
		await assert.rejects(startBridge({ wsPort: 0, adbPort: 0, origins: [ORIGIN], statePath, adb: null, blocks: [bad] }), /--block/, bad);
	}
});

test("localBlocked: link-local and ULA IPv6 block only their own subnet", () => {
	const interfaces = () => ({ en0: [nic("fe80::1", "fe80::1/64"), nic("fd12:3456:789a:1::5", "fd12:3456:789a:1::5/64")] });
	assert.equal(localBlocked("fd12:3456:789a:1::9", { interfaces }), true);
	assert.equal(localBlocked("fd12:3456:789a:2::9", { interfaces }), false);
});

async function bridge(t, opts = {}) {
	const b = await startBridge({ wsPort: 0, adbPort: 0, origins: [ORIGIN, OTHER], statePath: join(mkdtempSync(join(tmpdir(), "bridge-")), "b.json"), adb: null, ...opts });
	t.after(() => b.close());
	const client = bridgeClient(b.wsPort, ORIGIN);
	const token = await client.pair(b.code());
	return { b, client, token };
}

function connectPacket(id, host, port) {
	const name = new TextEncoder().encode(host);
	return Uint8Array.of(T_CONNECT, id, 0, 0, 0, 1, port & 255, port >> 8, ...name);
}

test("/wisp/ needs a token from the same origin", async (t) => {
	const { b, client } = await bridge(t);
	assert.equal((await client.open("/wisp/")).status, 401);
	const otherToken = await bridgeClient(b.wsPort, OTHER).pair(b.code());
	assert.equal((await client.open(`/wisp/?t=${otherToken}`)).status, 401);
});

test("/wisp/ never reaches loopback or the computer's own addresses", async (t) => {
	let hits = 0;
	const target = createServer((s) => { hits++; s.destroy(); });
	target.listen(0, "127.0.0.1");
	await once(target, "listening");
	t.after(() => target.close());
	const port = /** @type {import("node:net").AddressInfo} */ (target.address()).port;
	const interfaces = () => ({ lo0: [{ ...nic("127.0.0.1", "127.0.0.1/8"), internal: true }], en0: [nic("203.0.113.7", "203.0.113.7/24")] });
	const { client, token } = await bridge(t, { interfaces });
	const wisp = await client.open(`/wisp/?t=${token}`);
	assert.equal(wisp.status, 101);
	const hosts = ["127.0.0.1", "0:0:0:0:0:ffff:7f00:1", "64:ff9b::7f00:1", "203.0.113.200"];
	hosts.forEach((h, i) => wisp.ws.send(connectPacket(i + 1, h, port)));
	for (let i = 0; i < 100 && wisp.binary.filter((p) => p[0] === T_CLOSE).length < hosts.length; i++) await pause(20);
	const closes = wisp.binary.filter((p) => p[0] === T_CLOSE);
	assert.equal(closes.length, hosts.length);
	for (const c of closes) assert.ok([R_BLOCKED, R_UNREACHABLE].includes(c[5]), `reason ${c[5]} for stream ${c[1]}`);
	assert.equal(hits, 0);
	wisp.close();
});

test("/link hears how many relay sessions its token has open", async (t) => {
	const { client, token } = await bridge(t);
	const link = await client.open("/link");
	link.send({ token });
	await link.next();
	const wisp = await client.open(`/wisp/?t=${token}`);
	assert.deepEqual(await link.next(), { type: "relay", sessions: 1 });
	wisp.close();
	assert.deepEqual(await link.next(), { type: "relay", sessions: 0 });
	link.close();
});

test("forget closes an open relay session", async (t) => {
	const { client, token } = await bridge(t);
	const link = await client.open("/link");
	link.send({ token });
	await link.next();
	const wisp = await client.open(`/wisp/?t=${token}`);
	await link.next();
	link.send({ type: "forget" });
	assert.equal(await wisp.closed, 4401);
});
