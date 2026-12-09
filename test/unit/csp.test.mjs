import { test } from "node:test";
import assert from "node:assert/strict";
import { newNonce, pageCsp } from "../../cloudflare/csp.js";

const directives = (policy) =>
	new Map(policy.split("; ").map((d) => {
		const [name, ...values] = d.split(" ");
		return [name, values.join(" ")];
	}));

test("the page policy trusts scripts by nonce and locks plugins, <base> and framing", () => {
	const d = directives(pageCsp("abc"));
	assert.equal(d.get("script-src"), "'nonce-abc' 'strict-dynamic' 'wasm-unsafe-eval' https: 'unsafe-inline'");
	assert.equal(d.get("worker-src"), "'self' blob:");
	assert.equal(d.get("object-src"), "'none'");
	assert.equal(d.get("base-uri"), "'none'");
	assert.equal(d.get("frame-ancestors"), "'self'");
});

test("the page may fetch APKs over http and https and reach the local bridge", () => {
	const connect = directives(pageCsp("abc")).get("connect-src").split(" ");
	for (const source of ["'self'", "https:", "http:", "wss:", "blob:", "ws://127.0.0.1:*", "ws://localhost:*"]) assert.ok(connect.includes(source), source);
});

test("nonces are 16 fresh random bytes in base64", () => {
	const a = newNonce();
	assert.match(a, /^[A-Za-z0-9+/]{22}==$/);
	assert.notEqual(a, newNonce());
});
