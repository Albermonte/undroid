// SPDX-License-Identifier: MIT
// The undroid Worker: the site's static files (the `assets` binding serves
// them before this code runs except the phone and TV pages), and a Wisp relay
// at /wisp/ (wisp.js) that gives the Android in the page its internet,
// opened from Cloudflare's network with connect().
//
// Abuse limits: Origin must be this site; the HTML the Worker serves mints an
// IP-bound HMAC token (cookie + meta) that /wisp/ must present; rate limits
// on opens per IPv4 address or IPv6 /64, per minute and per hour; and the
// session's own limits (wisp.js). Origin alone is not enough: any client
// can send it.
import { connect } from "cloudflare:sockets";
import { wispSession } from "./wisp.js";
import { cloudflareDenied } from "./cloudflare-address.js";
import { clientNetwork } from "./ip.js";
import { fetchApk, isApkPath } from "./apk.js";
import { newNonce, pageCsp } from "./csp.js";

/** How long a page-issued relay token is valid (covers boot + reconnects). */
const WISP_TOKEN_TTL_S = 24 * 60 * 60;
/** Opens of /wisp/ per client network (clientNetwork) in WISP_RATE_PERIOD_S. */
const WISP_RATE_LIMIT = 5;
const WISP_RATE_PERIOD_S = 60;
/** Opens of /wisp/ per client network in WISP_HOURLY_PERIOD_S. */
const WISP_HOURLY_LIMIT = 20;
const WISP_HOURLY_PERIOD_S = 60 * 60;

const clientIp = (req) => req.headers.get("CF-Connecting-IP") || "";

function allowedOrigin(origin, env) {
	const list = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
	if (list.includes(origin)) return true;
	// local testing (wrangler dev)
	return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) && env.ALLOW_LOCAL === "1";
}

function cookieGet(header, name) {
	for (const part of String(header || "").split(";")) {
		const i = part.indexOf("=");
		if (i < 0) continue;
		if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
	}
	return "";
}

function b64urlEncode(bytes) {
	let s = "";
	for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlDecode(s) {
	const pad = "=".repeat((4 - (s.length % 4)) % 4);
	const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function hmacKey(secret) {
	return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function mintWispToken(secret, ip) {
	const exp = Math.floor(Date.now() / 1000) + WISP_TOKEN_TTL_S;
	const key = await hmacKey(secret);
	const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ip}\n${exp}`));
	return `${exp}.${b64urlEncode(sig)}`;
}

async function wispTokenOk(secret, ip, token) {
	const m = /^(\d+)\.([A-Za-z0-9_-]+)$/.exec(token || "");
	if (!m || Number(m[1]) < Math.floor(Date.now() / 1000)) return false;
	try {
		const key = await hmacKey(secret);
		return crypto.subtle.verify("HMAC", key, b64urlDecode(m[2]), new TextEncoder().encode(`${ip}\n${m[1]}`));
	} catch {
		return false;
	}
}

async function underCacheLimit(req, window, client, limit, periodS) {
	const cache = caches.default;
	const key = new Request(new URL(`/.wisp-rl/${window}/${encodeURIComponent(client)}`, req.url));
	const now = Date.now();
	const hit = await cache.match(key);
	let n = 1, start = now;
	if (hit) {
		const [c, t] = String(await hit.text()).split(":");
		start = Number(t) || now;
		n = (Number(c) || 0) + 1;
		if (now - start > periodS * 1000) { n = 1; start = now; }
	}
	if (n > limit) return false;
	await cache.put(key, new Response(`${n}:${start}`, {
		headers: { "Cache-Control": `max-age=${periodS}` },
	}));
	return true;
}

/** Per-client caps on relay opens, a client being an IPv4 address or an IPv6 /64. The WISP binding is the paid limiter; Cache API always runs too (WebSocket upgrades are a poor fit for the binding alone), and alone holds the hourly cap (the binding's period is 10 or 60 s). */
async function wispAllowed(req, env) {
	const client = clientNetwork(clientIp(req) || "0");
	if (env.WISP?.limit) {
		try {
			const { success } = await env.WISP.limit({ key: client });
			if (!success) return false;
		} catch { /* local / unset binding */ }
	}
	return await underCacheLimit(req, "minute", client, WISP_RATE_LIMIT, WISP_RATE_PERIOD_S)
		&& await underCacheLimit(req, "hour", client, WISP_HOURLY_LIMIT, WISP_HOURLY_PERIOD_S);
}

export default {
	async fetch(req, env) {
		const url = new URL(req.url);
		if (isApkPath(url.pathname)) return fetchApk(url.pathname, req.method);
		if (url.pathname === "/wisp/" || url.pathname === "/wisp") return relay(req, env, url);
		return page(req, env, url);
	},
};

const PAGES = new Set(["/", "/index.html", "/tv", "/tv/", "/tv/index.html"]);

async function page(req, env, url) {
	// One address for the site (OPFS storage, the relay's origin check and
	// search engines all go by origin): www and workers.dev visits to the
	// page move to CANONICAL_ORIGIN (not local testing)
	const canonical = env.CANONICAL_ORIGIN ? new URL(env.CANONICAL_ORIGIN) : null;
	const local = /^(localhost|127\.0\.0\.1)$/.test(url.hostname);
	if (canonical && !local && url.host !== canonical.host && PAGES.has(url.pathname))
		return Response.redirect(`${canonical.origin}${url.pathname}${url.search}`, 301);
	const res = await env.ASSETS.fetch(req);
	if (!PAGES.has(url.pathname)) return res;
	const type = res.headers.get("content-type") || "";
	if (!type.includes("text/html")) return res;
	const headers = new Headers(res.headers);
	headers.set("Cache-Control", "private, no-store");
	headers.set("CDN-Cache-Control", "no-store");
	const ip = clientIp(req);
	let token = "";
	if (env.WISP_SECRET && ip) {
		token = await mintWispToken(env.WISP_SECRET, ip);
		headers.append("Set-Cookie", `wisp=${token}; HttpOnly; Secure; SameSite=Strict; Path=/wisp; Max-Age=${WISP_TOKEN_TTL_S}`);
	}
	const beacon = String(env.CF_BEACON_TOKEN || "").trim();
	const nonce = newNonce();
	headers.set("Content-Security-Policy", pageCsp(nonce));
	return new HTMLRewriter()
		.on("script", {
			element(e) {
				e.setAttribute("nonce", nonce);
			},
		})
		.on("head", {
			element(e) {
				if (token) e.append(`<meta name="undroid-wisp" content="${token}">`, { html: true });
			},
		})
		.on("body", {
			element(e) {
				if (beacon)
					e.append(`<script nonce="${nonce}" type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token: beacon })}'></script>`, { html: true });
			},
		})
		.transform(new Response(res.body, { status: res.status, headers }));
}

async function relay(req, env, url) {
	if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
		return new Response("Wisp relay: WebSocket only\n", { status: 426 });
	if (!allowedOrigin(req.headers.get("Origin") || "", env)) return new Response("forbidden\n", { status: 403 });
	const local = env.ALLOW_LOCAL === "1" && /^(localhost|127\.0\.0\.1)$/.test(new URL(req.url).hostname);
	if (!local) {
		if (!env.WISP_SECRET) return new Response("relay misconfigured\n", { status: 503 });
		const presented = url.searchParams.get("t") || cookieGet(req.headers.get("Cookie"), "wisp");
		if (!(await wispTokenOk(env.WISP_SECRET, clientIp(req), presented)))
			return new Response("forbidden\n", { status: 403 });
	}
	if (!(await wispAllowed(req, env))) return new Response("rate limited\n", { status: 429 });
	const [client, server] = Object.values(new WebSocketPair());
	server.accept();
	wispSession(server, connect, { cloudflareDenied });
	return new Response(null, { status: 101, webSocket: client });
}
