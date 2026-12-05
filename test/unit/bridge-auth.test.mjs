import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuth } from "../../scripts/bridge/auth.mjs";

const SITE = "https://undroid.run", DEV = "http://127.0.0.1:8788";
const origins = [SITE, DEV];
const statePath = () => join(mkdtempSync(join(tmpdir(), "bridge-auth-")), "sub", "bridge.json");
const digits = (code) => code.replace(/\D/g, "");

test("pairing from an allowed origin gives a token bound to that origin", () => {
	const auth = createAuth({ statePath: statePath(), origins });
	assert.match(auth.code(), /^\d{4}-\d{4}$/);
	const r = auth.pair(SITE, digits(auth.code()));
	assert.equal(r.ok, true);
	assert.match(r.token, /^[A-Za-z0-9_-]{43}$/);
	assert.equal(auth.check(SITE, r.token), true);
	assert.equal(auth.check(DEV, r.token), false);
	assert.equal(auth.check(SITE, "x".repeat(43)), false);
});

test("origins are compared exactly", () => {
	const auth = createAuth({ statePath: statePath(), origins });
	assert.equal(auth.originAllowed(SITE), true);
	assert.equal(auth.originAllowed(`${SITE}/`), false);
	assert.equal(auth.originAllowed("https://undroid.run.evil.test"), false);
	assert.equal(auth.originAllowed("http://localhost:8788"), false);
	assert.equal(auth.pair("https://evil.test", digits(auth.code())).ok, false);
});

test("a code works once, then a new one is issued", () => {
	const codes = [];
	const auth = createAuth({ statePath: statePath(), origins, onCode: (c) => codes.push(c) });
	const first = auth.code();
	assert.equal(auth.pair(SITE, first).ok, true);
	assert.notEqual(auth.code(), first);
	assert.equal(codes.at(-1), auth.code());
	assert.deepEqual(auth.pair(SITE, digits(first)), { ok: false, reason: "code" });
});

test("five wrong codes replace the code and lock pairing for 30 s", () => {
	let t = 1_000_000;
	const auth = createAuth({ statePath: statePath(), origins, now: () => t });
	const first = digits(auth.code());
	const wrong = first === "00000000" ? "11111111" : "00000000";
	for (let i = 0; i < 4; i++) assert.deepEqual(auth.pair(SITE, wrong), { ok: false, reason: "code" });
	assert.deepEqual(auth.pair(SITE, wrong), { ok: false, reason: "locked" });
	assert.notEqual(digits(auth.code()), first);
	assert.deepEqual(auth.pair(SITE, digits(auth.code())), { ok: false, reason: "locked" });
	t += 30_001;
	assert.equal(auth.pair(SITE, digits(auth.code())).ok, true);
});

test("tokens survive a restart, stored as hashes in a private file", () => {
	const path = statePath();
	const auth = createAuth({ statePath: path, origins });
	const { token } = /** @type {{ token: string }} */ (auth.pair(DEV, auth.code()));
	const again = createAuth({ statePath: path, origins });
	assert.equal(again.check(DEV, token), true);
	const text = readFileSync(path, "utf8");
	assert.equal(text.includes(token), false);
	assert.equal(statSync(path).mode & 0o777, 0o600);
	assert.equal(statSync(join(path, "..")).mode & 0o777, 0o700);
});

test("revoke and revokeAll", () => {
	const path = statePath();
	const auth = createAuth({ statePath: path, origins });
	const a = /** @type {{ token: string }} */ (auth.pair(SITE, auth.code())).token;
	const b = /** @type {{ token: string }} */ (auth.pair(SITE, auth.code())).token;
	auth.revoke(a);
	assert.equal(auth.check(SITE, a), false);
	assert.equal(auth.check(SITE, b), true);
	assert.equal(createAuth({ statePath: path, origins }).check(SITE, a), false);
	auth.revokeAll();
	assert.equal(createAuth({ statePath: path, origins }).check(SITE, b), false);
});
