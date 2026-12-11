import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SITE = "https://undroid.test";
const SECRET = "test-secret";
const IP = "203.0.113.7";
const T_CONNECT = 1, T_DATA = 2, T_CONTINUE = 3, T_CLOSE = 4;
const R_NORMAL = 0x02, R_INVALID = 0x41, R_BLOCKED = 0x48;
const source = readFileSync(new URL("../../cloudflare/worker.js", import.meta.url), "utf8");
const wispSource = readFileSync(new URL("../../cloudflare/wisp.js", import.meta.url), "utf8");
const ipSource = readFileSync(new URL("../../cloudflare/ip.js", import.meta.url), "utf8");
const flush = () => new Promise((r) => setTimeout(r, 10));

class FakeSocket {
	sent = [];
	listeners = {};
	closed = null;
	accept() {}
	send(b) { this.sent.push(Uint8Array.from(b)); }
	close(code, reason) { this.closed = { code, reason }; }
	addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
	emit(type, ev) { for (const fn of this.listeners[type] || []) fn(ev); }
}

class FakeRewriter {
	handlers = [];
	on(selector, handler) { this.handlers.push([selector, handler]); return this; }
	transform(res) {
		const handlers = this.handlers;
		const stream = new ReadableStream({
			async start(c) {
				let html = await res.text();
				const appended = [];
				for (const [selector, handler] of handlers) {
					html = html.replace(new RegExp(`<${selector}\\b[^>]*>`, "g"), (tag) => {
						const attrs = [];
						handler.element({
							append: (s) => appended.push([selector, s]),
							setAttribute: (name, value) => attrs.push(` ${name}="${value}"`),
						});
						return tag.replace(/>$/, `${attrs.join("")}>`);
					});
				}
				for (const [selector, s] of appended) html = html.replace(`</${selector}>`, `${s}</${selector}>`);
				c.enqueue(new TextEncoder().encode(html));
				c.close();
			},
		});
		return new Response(stream, { status: res.status, headers: res.headers });
	}
}

function upstream() {
	const written = [];
	let push;
	const readable = new ReadableStream({ start(c) { push = c; } });
	const writable = new WritableStream({ write(chunk) { written.push(Uint8Array.from(chunk)); } });
	return { socket: { opened: Promise.resolve(), readable, writable, close() {} }, written, push: (b) => push.enqueue(b), end: () => push.close() };
}

async function load() {
	const servers = [];
	const connects = [];
	const cache = new Map();
	function WebSocketPair() {
		const server = new FakeSocket();
		servers.push(server);
		this[0] = {};
		this[1] = server;
	}
	function TestResponse(body, init) {
		if (init?.status === 101) return { status: 101, webSocket: init.webSocket };
		return new Response(body, init);
	}
	TestResponse.redirect = (url, status) => Response.redirect(url, status);
	const context = vm.createContext({
		URL, Request, Headers, TextEncoder, TextDecoder, crypto, btoa, atob, setTimeout, clearTimeout, console,
		Response: TestResponse, WebSocketPair, HTMLRewriter: FakeRewriter,
		caches: { default: {
			match: async (k) => cache.get(k.url)?.clone(),
			put: async (k, r) => { cache.set(k.url, r); },
		} },
	});
	const connect = (addr) => {
		const up = upstream();
		connects.push({ addr, ...up });
		return up.socket;
	};
	const mod = new vm.SourceTextModule(source, { context });
	await mod.link((specifier) => {
		if (specifier === "./wisp.js") return new vm.SourceTextModule(wispSource, { context });
		if (specifier === "./ip.js") return new vm.SourceTextModule(ipSource, { context });
		if (specifier === "./cloudflare-address.js") return new vm.SourceTextModule(readFileSync(new URL("../../cloudflare/cloudflare-address.js", import.meta.url), "utf8"), { context });
		if (specifier === "./fdroid.js") return new vm.SourceTextModule(readFileSync(new URL("../../cloudflare/fdroid.js", import.meta.url), "utf8"), { context });
		if (specifier === "./csp.js") return new vm.SourceTextModule(readFileSync(new URL("../../cloudflare/csp.js", import.meta.url), "utf8"), { context });
		if (specifier !== "cloudflare:sockets") throw new Error(`unexpected import ${specifier}`);
		return new vm.SyntheticModule(["connect"], function () { this.setExport("connect", connect); }, { context });
	});
	await mod.evaluate();
	const { default: worker } = /** @type {{ default: { fetch(req: Request, env: object): Promise<any> } }} */ (mod.namespace);
	return { worker, servers, connects };
}

const env = (extra = {}) => ({
	WISP_SECRET: SECRET,
	ALLOWED_ORIGINS: `${SITE}, https://other.test`,
	CANONICAL_ORIGIN: SITE,
	ASSETS: { fetch: async () => new Response("<html><head></head><body></body></html>", { headers: { "content-type": "text/html" } }) },
	...extra,
});

const b64url = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function token({ ip = IP, secret = SECRET, exp = Math.floor(Date.now() / 1000) + 3600 } = {}) {
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ip}\n${exp}`));
	return `${exp}.${b64url(new Uint8Array(sig))}`;
}

const wisp = ({ origin = SITE, ip = IP, tok = "", url = `${SITE}/wisp/`, upgrade = "websocket" } = {}) => new Request(url, {
	headers: {
		...(upgrade ? { Upgrade: upgrade } : {}), Origin: origin, "CF-Connecting-IP": ip,
		...(tok ? { Cookie: `theme=dark; wisp=${tok}` } : {}),
	},
});

function packet(type, id, payload = []) {
	const b = new Uint8Array(5 + payload.length);
	b[0] = type;
	new DataView(b.buffer).setUint32(1, id, true);
	b.set(payload, 5);
	return b;
}
const connectPacket = (id, host, port, kind = 1) =>
	packet(T_CONNECT, id, [kind, port & 0xff, port >> 8, ...new TextEncoder().encode(host)]);
const closeReason = (server, id) => {
	const p = server.sent.find((b) => b[0] === T_CLOSE && new DataView(b.buffer).getUint32(1, true) === id);
	return p?.[5];
};

async function session() {
	const w = await load();
	const res = await w.worker.fetch(wisp({ tok: await token() }), env());
	assert.equal(res.status, 101);
	return { ...w, server: w.servers.at(-1) };
}

test("relay: refuses plain HTTP with 426", async () => {
	const { worker } = await load();
	assert.equal((await worker.fetch(wisp({ upgrade: null }), env())).status, 426);
});

test("relay: refuses an origin that is not the site's with 403", async () => {
	const { worker } = await load();
	assert.equal((await worker.fetch(wisp({ origin: "https://evil.test", tok: await token() }), env())).status, 403);
});

test("relay: 503 without a WISP_SECRET", async () => {
	const { worker } = await load();
	assert.equal((await worker.fetch(wisp({ tok: await token() }), env({ WISP_SECRET: "" }))).status, 503);
});

test("relay: needs a token for this IP, unexpired, signed with the secret", async () => {
	const status = async (tok, ip = IP) => (await (await load()).worker.fetch(wisp({ tok, ip }), env())).status;
	assert.equal(await status(undefined), 403);
	assert.equal(await status("garbage"), 403);
	assert.equal(await status(await token({ ip: "198.51.100.1" })), 403);
	assert.equal(await status(await token({ secret: "other" })), 403);
	assert.equal(await status(await token({ exp: Math.floor(Date.now() / 1000) - 1 })), 403);
	assert.equal(await status(await token(), "198.51.100.2"), 403);
	assert.equal(await status(await token()), 101);
});

test("relay: takes the token from ?t= too", async () => {
	const { worker } = await load();
	const res = await worker.fetch(wisp({ url: `${SITE}/wisp/?t=${encodeURIComponent(await token())}` }), env());
	assert.equal(res.status, 101);
});

test("relay: local testing needs ALLOW_LOCAL and no token", async () => {
	const { worker } = await load();
	const req = () => wisp({ origin: "http://127.0.0.1:8787", url: "http://127.0.0.1:8787/wisp/" });
	assert.equal((await worker.fetch(req(), env())).status, 403);
	assert.equal((await worker.fetch(req(), env({ ALLOW_LOCAL: "1", WISP_SECRET: "" }))).status, 101);
});

test("relay: rate-limits opens per IP to 5 a minute", async () => {
	const { worker } = await load();
	const tok = await token();
	const codes = [];
	for (let i = 0; i < 6; i++) codes.push((await worker.fetch(wisp({ tok }), env())).status);
	assert.deepEqual(codes, [101, 101, 101, 101, 101, 429]);
	const other = await token({ ip: "198.51.100.9" });
	assert.equal((await worker.fetch(wisp({ tok: other, ip: "198.51.100.9" }), env())).status, 101);
});

test("session: starts with CONTINUE for a 128-packet buffer", async () => {
	const { server } = await session();
	assert.deepEqual([...server.sent[0]], [T_CONTINUE, 0, 0, 0, 0, 128, 0, 0, 0]);
});

test("session: blocks private, loopback, link-local and internal hosts, and mail ports", async () => {
	const { server, connects } = await session();
	const blocked = [
		["127.0.0.1", 80], ["10.1.2.3", 443], ["172.16.0.1", 443], ["192.168.1.1", 443], ["169.254.169.254", 80],
		["100.64.0.1", 443], ["0.0.0.0", 80], ["224.0.0.1", 80], ["[::1]", 80], ["fd00::1", 80], ["fe80::1", 80],
		["::ffff:127.0.0.1", 80], ["localhost", 80], ["printer.local", 80], ["metadata.internal", 80],
		["example.com", 25], ["example.com", 465], ["example.com", 587], ["example.com", 0],
	];
	blocked.forEach(([host, port], i) => server.emit("message", { data: connectPacket(i + 1, host, port) }));
	await flush();
	blocked.forEach(([host, port], i) => assert.equal(closeReason(server, i + 1), R_BLOCKED, `${host}:${port}`));
	assert.equal(connects.length, 0);
});

test("session: refuses UDP streams and malformed CONNECTs", async () => {
	const { server, connects } = await session();
	server.emit("message", { data: connectPacket(1, "example.com", 53, 2) });
	server.emit("message", { data: packet(T_CONNECT, 2, [1, 80]) });
	await flush();
	assert.equal(closeReason(server, 1), R_INVALID);
	assert.equal(closeReason(server, 2), R_INVALID);
	assert.equal(connects.length, 0);
});

test("session: relays a TCP stream both ways and closes it when the host does", async () => {
	const { server, connects } = await session();
	server.emit("message", { data: connectPacket(7, "example.com", 443) });
	await flush();
	assert.equal(connects.length, 1);
	assert.deepEqual({ ...connects[0].addr }, { hostname: "example.com", port: 443 });
	server.emit("message", { data: packet(T_DATA, 7, [1, 2, 3]) });
	await flush();
	assert.deepEqual(connects[0].written.map((b) => [...b]), [[1, 2, 3]]);
	connects[0].push(Uint8Array.of(9, 8));
	connects[0].end();
	await flush();
	const data = server.sent.find((b) => b[0] === T_DATA);
	assert.deepEqual([...data], [T_DATA, 7, 0, 0, 0, 9, 8]);
	assert.equal(closeReason(server, 7), R_NORMAL);
});

test("session: ignores text frames and packets shorter than a header", async () => {
	const { server, connects } = await session();
	server.emit("message", { data: "hello" });
	server.emit("message", { data: Uint8Array.of(1, 2) });
	await flush();
	assert.equal(server.sent.length, 1);
	assert.equal(connects.length, 0);
});

test("page: mints a relay token that the relay accepts", async () => {
	const { worker } = await load();
	const res = await worker.fetch(new Request(`${SITE}/`, { headers: { "CF-Connecting-IP": IP } }), env());
	assert.equal(res.headers.get("cache-control"), "private, no-store");
	const cookie = res.headers.getSetCookie().find((c) => c.startsWith("wisp="));
	assert.match(cookie, /HttpOnly; Secure; SameSite=Strict; Path=\/wisp; Max-Age=86400/);
	const tok = /^wisp=([^;]+)/.exec(cookie)[1];
	assert.ok((await res.text()).includes(`<meta name="undroid-wisp" content="${tok}">`));
	assert.equal((await worker.fetch(wisp({ tok }), env())).status, 101);
});

test("page: sends a CSP whose nonce is on every script, the beacon's too", async () => {
	const { worker } = await load();
	const html = '<html><head><script>document.documentElement.className = "x"</script></head><body><script type="module" src="./a.js"></script></body></html>';
	const res = await worker.fetch(new Request(`${SITE}/`, { headers: { "CF-Connecting-IP": IP } }), env({
		CF_BEACON_TOKEN: "beacon-token",
		ASSETS: { fetch: async () => new Response(html, { headers: { "content-type": "text/html" } }) },
	}));
	const nonce = /script-src 'nonce-([^']+)'/.exec(res.headers.get("content-security-policy") ?? "")?.[1];
	assert.ok(nonce, "CSP with a script nonce");
	const scripts = (await res.text()).match(/<script\b[^>]*>/g) ?? [];
	assert.equal(scripts.length, 3);
	for (const tag of scripts) assert.ok(tag.includes(` nonce="${nonce}"`), tag);
});

test("page: each response gets its own nonce, and other files get no CSP", async () => {
	const { worker } = await load();
	const page = () => worker.fetch(new Request(`${SITE}/`, { headers: { "CF-Connecting-IP": IP } }), env());
	assert.notEqual((await page()).headers.get("content-security-policy"), (await page()).headers.get("content-security-policy"));
	const js = await worker.fetch(new Request(`${SITE}/android.js`), env({
		ASSETS: { fetch: async () => new Response("1", { headers: { "content-type": "text/javascript" } }) },
	}));
	assert.equal(js.headers.get("content-security-policy"), null);
});

test("page: moves other hosts to CANONICAL_ORIGIN, but not localhost", async () => {
	const { worker } = await load();
	const res = await worker.fetch(new Request("https://www.undroid.test/?cpus=2"), env());
	assert.equal(res.status, 301);
	assert.equal(res.headers.get("location"), `${SITE}/?cpus=2`);
	assert.equal((await worker.fetch(new Request("http://localhost:8787/"), env())).status, 200);
});

test("page: the TV page gets the page's CSP and relay token, and its own canonical address", async () => {
	const { worker } = await load();
	const res = await worker.fetch(new Request(`${SITE}/tv/`, { headers: { "CF-Connecting-IP": IP } }), env());
	assert.ok(res.headers.get("content-security-policy")?.includes("'nonce-"));
	assert.ok(res.headers.getSetCookie().some((c) => c.startsWith("wisp=")));
	const moved = await worker.fetch(new Request("https://www.undroid.test/tv/?net=0"), env());
	assert.equal(moved.headers.get("location"), `${SITE}/tv/?net=0`);
});

test("page: permanent redirects normalize document paths and hosts without losing settings", async () => {
	const { worker } = await load();
	const query = "?screen=pixel-11-pro&cpus=2&net=0&utm_source=test";
	const cases = [
		["http://undroid.test/", "/"],
		["https://www.undroid.test/index.html", "/"],
		["https://undroid.legacy.workers.dev/index", "/"],
		[SITE + "/index/", "/"],
		[SITE + "/tv", "/tv/"],
		["https://www.undroid.test/tv/index.html", "/tv/"],
		[SITE + "/bridge.html", "/bridge"],
		["https://www.undroid.test/bridge/", "/bridge"],
		["https://undroid.legacy.workers.dev/bridge", "/bridge"],
		["https://www.undroid.test/robots.txt", "/robots.txt"],
		["https://undroid.legacy.workers.dev/sitemap.xml", "/sitemap.xml"],
		["https://www.undroid.test/agents.md", "/agents.md"],
		["https://www.undroid.test/llms.txt", "/llms.txt"],
	];
	for (const [from, to] of cases) {
		const res = await worker.fetch(new Request(from + query), env({
			ASSETS: { fetch: async () => { throw new Error("redirects must not fetch assets"); } },
		}));
		assert.equal(res.status, 301, from);
		assert.equal(res.headers.get("location"), SITE + to + query, from);
	}
});

test("page: clean URLs fetch exact assets; only emulator pages receive the relay token", async () => {
	const { worker } = await load();
	const requests = [];
	const e = env({ ASSETS: { fetch: async (req) => {
		requests.push(req.url);
		return new Response("<html><head></head><body></body></html>", { headers: { "content-type": "text/html" } });
	} } });
	for (const path of ["/?cpus=2", "/tv/"]) {
		const res = await worker.fetch(new Request(SITE + path, { headers: { "CF-Connecting-IP": IP } }), e);
		assert.equal(res.status, 200);
		assert.ok(res.headers.getSetCookie().some((c) => c.startsWith("wisp=")));
		await res.text();
	}
	const bridge = await worker.fetch(new Request(SITE + "/bridge"), e);
	assert.equal(bridge.status, 200);
	assert.equal(bridge.headers.get("content-security-policy"), null);
	assert.equal(bridge.headers.get("set-cookie"), null);
	assert.deepEqual(requests, [SITE + "/index.html?cpus=2", SITE + "/tv/index.html", SITE + "/bridge.html"]);
});

test("page: missing assets stay 404 and bulk static requests do not redirect", async () => {
	const { worker } = await load();
	const e = env({ ASSETS: { fetch: async (req) => new Response(null, {
		status: new URL(req.url).pathname.startsWith("/img/") ? 200 : 404,
	}) } });
	assert.equal((await worker.fetch(new Request(SITE + "/missing"), e)).status, 404);
	assert.equal((await worker.fetch(new Request(SITE + "/tv/"), e)).status, 404);
	assert.equal((await worker.fetch(new Request("https://www.undroid.test/img/system/000001"), e)).status, 200);
	const local = await worker.fetch(new Request("http://127.0.0.1:8787/index.html?idle=1"), e);
	assert.equal(local.headers.get("location"), "http://127.0.0.1:8787/?idle=1");
});
