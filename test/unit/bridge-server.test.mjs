import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridge } from "../../scripts/bridge/server.mjs";
import { bridgeClient } from "./bridge-client.mjs";

const ORIGIN = "http://127.0.0.1:8788";

async function bridge(t, opts = {}) {
	const b = await startBridge({ wsPort: 0, adbPort: 0, origins: [ORIGIN], statePath: join(mkdtempSync(join(tmpdir(), "bridge-")), "b.json"), adb: null, ...opts });
	t.after(() => b.close());
	return { b, ...bridgeClient(b.wsPort, ORIGIN) };
}

const upgradeRequest = (path, origin) =>
	`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\nOrigin: ${origin}\r\n\r\n`;

/** Writes `request`, then each later chunk of `then` after a reply; resolves with every reply once the helper ends the socket or a second reply arrives. */
function rawUpgrade(port, request, then = null) {
	return new Promise((resolve) => {
		const s = connect(port, "127.0.0.1", () => s.write(request));
		const replies = [];
		s.on("error", () => {});
		s.on("data", (d) => {
			replies.push(d.toString("latin1"));
			if (then && replies.length === 1) s.write(then);
			else if (then) s.destroy();
		});
		s.on("close", () => resolve(replies.join("")));
	});
}

test("hostile requests do not stop the helper", { timeout: 10_000 }, async (t) => {
	const { b, pair } = await bridge(t);
	assert.match(await rawUpgrade(b.wsPort, upgradeRequest("//", ORIGIN)), /^HTTP\/1\.1 400/);
	assert.match(await rawUpgrade(b.wsPort, upgradeRequest("/pair", ORIGIN), Buffer.from([0x81, 0x01, 0x41])), /^HTTP\/1\.1 101/);
	for (let i = 0; i < 20; i++) {
		const s = connect(b.wsPort, "127.0.0.1", () => {
			s.write(upgradeRequest("/pair", "https://evil.example"));
			s.resetAndDestroy();
		});
		s.on("error", () => {});
	}
	await new Promise((r) => setTimeout(r, 200));
	assert.match(await pair(b.code()), /^[A-Za-z0-9_-]{43}$/);
});

test("another origin is refused with 403 on every path", async (t) => {
	const { b } = await bridge(t);
	const evil = bridgeClient(b.wsPort, "https://evil.example");
	for (const path of ["/pair", "/link", "/adb?id=x&t=y", "/wisp/?t=y"]) assert.equal((await evil.open(path)).status, 403, path);
});

test("an unknown token is refused on /link", async (t) => {
	const { open } = await bridge(t);
	const link = await open("/link");
	link.send({ token: "x".repeat(43) });
	assert.deepEqual(await link.next(), { type: "hello", ok: false, reason: "token" });
	assert.equal(await link.closed, 4401);
});

test("pair, then link with the token", async (t) => {
	const { b, pair, open } = await bridge(t);
	const token = await pair(b.code());
	const link = await open("/link");
	link.send({ token });
	assert.deepEqual(await link.next(), { type: "hello", ok: true, version: 1, adbPort: b.adbPort });
	link.close();
});

test("a wrong pairing code is refused", async (t) => {
	const { open } = await bridge(t);
	const p = await open("/pair");
	p.send({ code: "1" });
	assert.deepEqual(await p.next(), { ok: false, reason: "code" });
});

test("a second link with the same token is refused while the first is open", async (t) => {
	const { b, pair, open } = await bridge(t);
	const token = await pair(b.code());
	const first = await open("/link");
	first.send({ token });
	assert.equal((await first.next()).ok, true);
	const second = await open("/link");
	second.send({ token });
	assert.deepEqual(await second.next(), { type: "hello", ok: false, reason: "busy" });
	assert.equal(await second.closed, 4409);
	first.close();
});

test("a closed link frees the slot", async (t) => {
	const { b, pair, open } = await bridge(t);
	const token = await pair(b.code());
	const first = await open("/link");
	first.send({ token });
	await first.next();
	first.close();
	await first.closed;
	const again = await open("/link");
	again.send({ token });
	assert.equal((await again.next()).ok, true);
	again.close();
});

test("forget revokes the token and closes its link", async (t) => {
	const { b, pair, open } = await bridge(t);
	const token = await pair(b.code());
	const link = await open("/link");
	link.send({ token });
	await link.next();
	link.send({ type: "forget" });
	assert.equal(await link.closed, 4401);
	const again = await open("/link");
	again.send({ token });
	assert.equal((await again.next()).reason, "token");
});
