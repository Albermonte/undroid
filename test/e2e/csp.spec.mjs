import { test, expect } from "@playwright/test";
import { existsSync } from "node:fs";

const images = ["kernel.wasm", "base.cpio", "system.img", "vendor.img"];
const haveImages = images.every((f) => existsSync(new URL(`../../run/${f}`, import.meta.url)));

async function cspComplaints(page, context) {
	const seen = [];
	context.on("console", (m) => {
		if (/Content.Security.Policy/i.test(m.text())) seen.push(`${m.worker() ? `worker ${m.worker().url()}` : "page"}: ${m.text()}`);
	});
	await context.route("**/__csp-report", async (route) => {
		const report = JSON.parse(route.request().postData() ?? "{}")["csp-report"] ?? {};
		seen.push(`report from ${report["source-file"] || report["document-uri"]}: ${report["effective-directive"]} refused ${report["blocked-uri"]}`);
		await route.fulfill({ status: 204 });
	});
	await page.route((url) => url.pathname === "/", async (route) => {
		if (!route.request().isNavigationRequest()) return route.fallback();
		const response = await route.fetch();
		const headers = response.headers();
		headers["content-security-policy"] += "; report-uri /__csp-report";
		await route.fulfill({ response, headers });
	});
	return seen;
}

test("the page comes with a CSP that trusts its scripts by nonce", async ({ page }) => {
	const res = await page.goto("/?idle=1");
	const nonce = /script-src 'nonce-([A-Za-z0-9+/]{22}==)'/.exec(res.headers()["content-security-policy"] ?? "")?.[1];
	expect(nonce).toBeTruthy();
	expect(await page.locator("script").evaluateAll((all) => all.map((s) => s.nonce !== ""))).not.toContain(false);
});

test("the page runs with its CSP and nothing is refused", async ({ page, context }) => {
	const refused = await cspComplaints(page, context);
	await page.addInitScript(() => {
		addEventListener("securitypolicyviolation", (e) => console.error(`Content-Security-Policy refused ${e.blockedURI} (${e.violatedDirective})`));
	});
	await page.goto("/?idle=1");
	await expect(page.locator("#log")).toContainText("idle: not booting");
	await page.locator('#chip-net [aria-pressed="false"]').hover();
	expect(refused).toEqual([]);
});

test("Android boots with the CSP and nothing is refused, in the page or a worker", async ({ page, context }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(600_000);
	const refused = await cspComplaints(page, context);
	await page.addInitScript(() => {
		addEventListener("securitypolicyviolation", (e) => console.error(`Content-Security-Policy refused ${e.blockedURI} (${e.violatedDirective})`));
	});
	await page.goto("/");
	await expect(page.locator("#log")).toContainText("Android is ready (boot completed)", { timeout: 540_000 });
	expect(refused).toEqual([]);
});

test("the error screen's Reload button reloads the page", async ({ page }) => {
	await page.goto("/?idle=1");
	await page.evaluate(() => {
		document.getElementById("error").hidden = false;
	});
	const reloaded = page.waitForEvent("load");
	await page.locator("#error-reload").click();
	await reloaded;
	await expect(page.locator("#error")).toBeHidden();
});
