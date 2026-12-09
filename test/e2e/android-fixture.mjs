import { test, expect } from "@playwright/test";
import { existsSync } from "node:fs";

export const images = ["kernel.wasm", "base.cpio", "system.img", "vendor.img"];
export const haveImages = images.every((f) => existsSync(new URL(`../../run/${f}`, import.meta.url)));
export const STARTING = ["loading", "kernel", "booting", "restarting"];

export function watchErrors(page) {
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	return errors;
}

export const status = (page) => page.evaluate(() => /** @type {any} */ (window).undroid.status());

export async function waitReady(page) {
	for (;;) {
		const s = await page.evaluate(() => /** @type {any} */ (window).undroid.wait_ready({ timeoutS: 25 }));
		if (s.phase === "ready") return s;
		if (!STARTING.includes(s.phase)) {
			await test.info().attach("android-boot.log", { body: await page.locator("#log").textContent(), contentType: "text/plain" });
			throw new Error(`phase ${s.phase}: ${s.lastError}`);
		}
	}
}

export async function cspComplaints(page, context) {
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
	await page.addInitScript(() => {
		addEventListener("securitypolicyviolation", (e) => console.error(`Content-Security-Policy refused ${e.blockedURI} (${e.violatedDirective})`));
	});
	return seen;
}

/** @param {import("@playwright/test").BrowserContext} context */
async function bootPhone(context) {
	const page = await context.newPage();
	const errors = watchErrors(page);
	const refused = await cspComplaints(page, context);
	await page.goto("/");
	const startPhase = (await status(page)).phase;
	const { bootId } = await waitReady(page);
	expect(bootId).toBeTruthy();
	return { page, startPhase, bootId, timeOrigin: await page.evaluate(() => performance.timeOrigin), errors, refused };
}

/** @type {Parameters<typeof test.extend<{}, { phone: Awaited<ReturnType<typeof bootPhone>> }>>[0]} */
const fixtures = {
	phone: [async ({ browser }, use, workerInfo) => {
		const { baseURL, viewport } = workerInfo.project.use;
		const context = await browser.newContext({ baseURL, viewport });
		try {
			await use(await bootPhone(context));
		} finally {
			await context.close();
		}
	}, { scope: "worker", timeout: 600_000 }],
	page: async ({ phone }, use) => {
		await use(phone.page);
		expect((await status(phone.page)).bootId).toBe(phone.bootId);
		expect(await phone.page.evaluate(() => performance.timeOrigin)).toBe(phone.timeOrigin);
		expect(phone.page.context().pages()).toHaveLength(1);
		expect(phone.errors).toEqual([]);
		expect(phone.refused).toEqual([]);
	},
	context: async ({ phone }, use) => use(phone.page.context()),
};
const sharedTest = test.extend(fixtures);

// Use only for tests that leave the same Android boot and browser page running.
export const readyTest = haveImages ? sharedTest : sharedTest.skip;
