// SPDX-License-Identifier: MIT
// Validate the built documents, or smoke-test the public deployment without
// starting Android or downloading its disk images.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const origin = "https://undroid.run";
const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
assert.equal(/"CANONICAL_ORIGIN"\s*:\s*"([^"]+)"/.exec(config)?.[1], origin, "Worker canonical origin");
const built = (file) => new URL("../.build/site/" + file, import.meta.url);
const pages = [["/", "index.html"], ["/bridge", "bridge.html"]];
if (existsSync(built("tv/index.html"))) pages.push(["/tv/", "tv/index.html"]);

function checkPage(html, path) {
	const links = [...html.matchAll(/<link\s+rel="canonical"\s+href="([^"]+)"/gi)].map((m) => m[1]);
	assert.deepEqual(links, [origin + path], path + " canonical");
	assert.doesNotMatch(html, /<meta\b[^>]*\bcontent=["'][^"']*\bnoindex\b/i, path + " must be indexable");
	assert.doesNotMatch(html, /\{\{ORIGIN\}\}/);
	assert.match(html, /<title>[^<]+<\/title>/i);
	assert.match(html, /<meta\s+name="description"\s+content="[^"]+"/i);
	assert.match(html, /<h1>[^<]+<\/h1>/i);
	if (path === "/") {
		assert.match(html, /<h1>Android in your browser<\/h1>/);
		assert.match(html, /<p class="lede">A real Android 16 system/);
		assert.match(html, /href="\/bridge"/);
	}
	if (path === "/tv/") assert.match(html, /<h1>Android TV in your browser<\/h1>/);
}

function checkSitemap(xml) {
	assert.match(xml, /<urlset\b[^>]*xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9"/);
	assert.deepEqual([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).sort(), pages.map(([path]) => origin + path).sort());
}

function checkRobots(body) {
	assert.ok(body.split(/\r?\n/).includes("Sitemap: " + origin + "/sitemap.xml"), "robots sitemap");
	assert.doesNotMatch(body, /^Disallow:\s*(?:\/\s*$|\/(?:sdk|wland)\/|\/\*\?)/mi);
	assert.match(body, /^Disallow: \/img\//m);
}

const get = (url) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15_000) });

async function readPage(url, path) {
	const res = await get(url);
	assert.equal(res.status, 200, url);
	assert.match(res.headers.get("content-type") || "", /text\/html/i);
	assert.doesNotMatch(res.headers.get("x-robots-tag") || "", /\bnoindex\b/i);
	checkPage(await res.text(), path);
}

async function checkRedirect(from, expected) {
	let url = from;
	for (let i = 0; i < 3; i++) {
		const res = await get(url);
		await res.body?.cancel();
		assert.ok([301, 308].includes(res.status), url + ": expected permanent redirect, got " + res.status);
		const location = res.headers.get("location");
		assert.ok(location, url + ": missing Location");
		url = new URL(location, url).href;
		if (url === expected) return;
	}
	assert.fail(from + ": did not redirect to " + expected);
}

async function checkLive() {
	const query = "?cpus=2&mem=1024&screen=pixel-11-pro&utm_source=seo-check";
	const aliases = ["http://undroid.run", "https://www.undroid.run"];
	if (process.env.UNDROID_LEGACY_ORIGIN) aliases.push(new URL(process.env.UNDROID_LEGACY_ORIGIN).origin);
	const checks = [
		...pages.map(([path]) => readPage(origin + path, path)),
		readPage(origin + "/" + query, "/"),
		checkRedirect(origin + "/index.html" + query, origin + "/" + query),
		checkRedirect(origin + "/bridge.html", origin + "/bridge"),
		checkRedirect(origin + "/bridge/", origin + "/bridge"),
		...aliases.flatMap((alias) => [
			checkRedirect(alias + "/" + query, origin + "/" + query),
			checkRedirect(alias + "/bridge", origin + "/bridge"),
			checkRedirect(alias + "/sitemap.xml", origin + "/sitemap.xml"),
			checkRedirect(alias + "/robots.txt", origin + "/robots.txt"),
		]),
		(async () => {
			const res = await get(origin + "/robots.txt");
			assert.equal(res.status, 200);
			assert.match(res.headers.get("content-type") || "", /text\/plain/i);
			checkRobots(await res.text());
		})(),
		(async () => {
			const res = await get(origin + "/sitemap.xml");
			assert.equal(res.status, 200);
			assert.match(res.headers.get("content-type") || "", /xml/i);
			checkSitemap(await res.text());
		})(),
		(async () => {
			const res = await get(origin + "/__undroid_seo_missing__");
			assert.equal(res.status, 404, "unknown routes must return a real 404");
			await res.body?.cancel();
		})(),
	];
	if (pages.some(([path]) => path === "/tv/")) {
		checks.push(checkRedirect(origin + "/tv", origin + "/tv/"));
		checks.push(checkRedirect(origin + "/tv/index.html" + query, origin + "/tv/" + query));
		for (const alias of aliases) checks.push(checkRedirect(alias + "/tv/" + query, origin + "/tv/" + query));
	}
	const results = await Promise.allSettled(checks);
	const failed = results.filter((result) => result.status === "rejected");
	if (failed.length) throw new AggregateError(failed.map((result) => result.reason), "SEO smoke checks failed");
}

if (process.argv.includes("--live")) {
	// Allow a short propagation window after Cloudflare deployment.
	for (let attempt = 1; ; attempt++) {
		try {
			await checkLive();
			break;
		} catch (error) {
			if (attempt === 3) throw error;
			console.warn("SEO smoke check failed; retrying", error);
			await sleep(10_000);
		}
	}
} else {
	for (const [path, file] of pages) checkPage(readFileSync(built(file), "utf8"), path);
	checkSitemap(readFileSync(built("sitemap.xml"), "utf8"));
	checkRobots(readFileSync(built("robots.txt"), "utf8"));
}
console.log("SEO checks passed");
