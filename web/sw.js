// SPDX-License-Identifier: MIT
// Service worker for the hosted page (static hosting, e.g. Cloudflare Pages):
// the disk images are stored as 1 MiB pieces (img/NAME/NNNNNN, made by
// scripts/build-site.mjs; files of at most 25 MiB on Pages) with a manifest
// (img/NAME.json: size, piece size, version, the pieces that are all zeros
// and not stored). The page reads img/NAME.img with Range requests, as from
// one file; this worker answers them from the pieces, which it keeps in the
// Cache API: a return visit downloads nothing it has read before.
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));
const CACHE = "img-pieces-v2";
const MEM_MAX = 16;
const manifests = new Map();
const mem = new Map();
let cachePromise = null;

const openCache = () =>
	(cachePromise ??= caches.open(CACHE).catch((err) => {
		cachePromise = null;
		throw err;
	}));

function memGet(url) {
	const bytes = mem.get(url);
	if (!bytes) return null;
	mem.delete(url);
	mem.set(url, bytes);
	return bytes;
}

function memSet(url, bytes) {
	mem.delete(url);
	mem.set(url, bytes);
	if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value);
}

sw.addEventListener("install", () => sw.skipWaiting());
sw.addEventListener("activate", (e) => {
	e.waitUntil((async () => {
		// Pieces of image versions no manifest names any more are dropped as
		// the page opens those manifests (see prune()); old caches here
		for (const k of await caches.keys()) if (k.startsWith("img-pieces-") && k !== CACHE) await caches.delete(k);
		await sw.clients.claim();
	})());
});

const RETRY_PAUSES_MS = [500, 1000, 2000];
const isTransient = (status) => status >= 500 || status === 408 || status === 429;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchBody(url, init, decompress = false) {
	for (let tries = 0; ; tries++) {
		const last = tries === RETRY_PAUSES_MS.length;
		let status;
		try {
			const r = await fetch(url, init);
			if (r.ok) {
				if (decompress && r.body) {
					const out = await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
					return new Uint8Array(out);
				}
				const bytes = new Uint8Array(await r.arrayBuffer());
				if (!decompress) return bytes;
				const out = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
				return new Uint8Array(out);
			}
			status = r.status;
		} catch (err) {
			if (last) throw err;
		}
		if (status !== undefined && (last || !isTransient(status))) throw new Error(`${url}: HTTP ${status}`);
		await pause(RETRY_PAUSES_MS[tries]);
	}
}

async function manifest(base) {
	let m = manifests.get(base);
	if (!m) {
		m = fetchBody(`${base}.json`, { cache: "no-cache" }).then(async (bytes) => {
			const j = await new Response(bytes).json();
			j.zero = new Set(j.zero || []);
			j.plain = new Set(j.plain || []);
			prune(base, j.version).catch(() => {});
			return j;
		});
		manifests.set(base, m);
		m.catch(() => manifests.delete(base));
	}
	return m;
}

// Drops the cached pieces of this image's other versions (pieces live under
// img/NAME/VERSION/, so a new image version would otherwise leave the old
// one's pieces in the visitor's storage for good)
async function prune(base, version) {
	const all = new URL(`${base}/`, location.href).href;
	const keep = new URL(`${base}/${version}/`, location.href).href;
	for (const k of mem.keys()) {
		const href = new URL(k, location.href).href;
		if (href.startsWith(all) && !href.startsWith(keep)) mem.delete(k);
	}
	const cache = await openCache();
	for (const req of await cache.keys()) {
		if (req.url.startsWith(all) && !req.url.startsWith(keep)) await cache.delete(req);
	}
}

// Pieces being downloaded (one download per piece), and how far to read
// ahead after a piece that was not cached: each piece is its own request,
// so one at a time is bound by the network's latency, not its bandwidth
const inflight = new Map();
const AHEAD = 8;
const pieceUrl = (base, m, i) => `${base}/${m.version}/${String(i).padStart(6, "0")}`;

function download(url, encoded, length, waitUntil) {
	let p = inflight.get(url);
	if (!p) {
		p = (async () => {
			const bytes = await fetchBody(url, undefined, encoded);
			if (bytes.length !== length) throw new Error(`${url}: ${bytes.length} bytes, not ${length}`);
			memSet(url, bytes);
			return bytes;
		})();
		const stored = p.then(async (bytes) => (await openCache()).put(url, new Response(bytes))).catch(() => {}); // full storage: still served
		waitUntil(stored);
		inflight.set(url, p);
		stored.finally(() => inflight.delete(url));
	}
	return p;
}

async function cached(url) {
	const hit = memGet(url);
	if (hit) return hit;
	const r = await (await openCache()).match(url);
	if (!r) return null;
	const bytes = new Uint8Array(await r.arrayBuffer());
	memSet(url, bytes);
	return bytes;
}

async function piece(base, m, i, waitUntil) {
	const length = (idx) => Math.min(m.piece, m.size - idx * m.piece);
	if (m.zero.has(i)) return new Uint8Array(length(i));
	const url = pieceUrl(base, m, i);
	const memHit = memGet(url);
	if (memHit) return memHit;
	const pending = inflight.get(url);
	if (pending) return pending;
	const have = await cached(url);
	if (have) return have;
	const raced = inflight.get(url);
	if (raced) return raced;
	const encoded = (idx) => m.encoding === "gzip" && !m.plain.has(idx);
	const p = download(url, encoded(i), length(i), waitUntil);
	// A miss: read the next pieces ahead too (Android reads files mostly in order)
	for (let k = i + 1; k <= i + AHEAD && k * m.piece < m.size; k++) {
		if (m.zero.has(k)) continue;
		const u = pieceUrl(base, m, k);
		if (mem.has(u) || inflight.has(u)) continue;
		waitUntil(cached(u).then((c) => c || download(u, encoded(k), length(k), waitUntil)).catch(() => {}));
	}
	return p;
}

async function serve(req, base, waitUntil) {
	const m = await manifest(base);
	const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") || "");
	let start = 0, end = m.size - 1;
	if (range) {
		start = Number(range[1]);
		if (range[2] !== "") end = Math.min(Number(range[2]), m.size - 1);
		else end = Math.min(m.size - 1, start + 16 * m.piece - 1); // open-ended: a bounded answer
	} else if (m.size > 64 * m.piece) {
		end = Math.min(m.size - 1, 16 * m.piece - 1);
	}
	// No Range header (a prefetch of a small image): all of it, as 200
	const whole = !range && end === m.size - 1;
	if (start > end || start >= m.size) {
		return new Response(null, { status: 416, headers: { "content-range": `bytes */${m.size}` } });
	}
	const p0 = Math.floor(start / m.piece), p1 = Math.floor(end / m.piece);
	let out;
	if (p0 === p1) {
		const part = await piece(base, m, p0, waitUntil);
		const off = start - p0 * m.piece;
		out = part.subarray(off, off + (end - start + 1));
	} else {
		out = new Uint8Array(end - start + 1);
		const parts = await Promise.all(Array.from({ length: p1 - p0 + 1 }, (_, k) => piece(base, m, p0 + k, waitUntil)));
		for (let k = 0; k < parts.length; k++) {
			const pStart = (p0 + k) * m.piece;
			const from = Math.max(start, pStart), to = Math.min(end, pStart + parts[k].length - 1);
			out.set(parts[k].subarray(from - pStart, to - pStart + 1), from - start);
		}
	}
	return new Response(out, {
		status: whole ? 200 : 206,
		headers: {
			"content-type": "application/octet-stream",
			"content-length": String(out.length),
			...(whole ? {} : { "content-range": `bytes ${start}-${end}/${m.size}` }),
			"accept-ranges": "bytes",
			etag: `"${m.version}"`,
			"cross-origin-resource-policy": "same-origin",
		},
	});
}

sw.addEventListener("fetch", (e) => {
	const url = new URL(e.request.url);
	if (url.origin !== location.origin || e.request.method !== "GET") return;
	const m = /^(.*\/img\/[a-z0-9_-]+)\.img$/.exec(url.pathname);
	if (!m) return;
	e.respondWith(serve(e.request, m[1], (p) => e.waitUntil(p)).catch((err) => new Response(String(err?.message || err), { status: 502 })));
});
