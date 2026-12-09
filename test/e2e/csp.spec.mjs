import { test, expect } from "@playwright/test";
import { cspComplaints, readyTest } from "./android-fixture.mjs";

test("the page comes with a CSP that trusts its scripts by nonce", async ({ page }) => {
	const res = await page.goto("/?idle=1");
	const nonce = /script-src 'nonce-([A-Za-z0-9+/]{22}==)'/.exec(res.headers()["content-security-policy"] ?? "")?.[1];
	expect(nonce).toBeTruthy();
	expect(await page.locator("script").evaluateAll((all) => all.map((s) => s.nonce !== ""))).not.toContain(false);
});

test("the page runs with its CSP and nothing is refused", async ({ page, context }) => {
	const refused = await cspComplaints(page, context);
	await page.goto("/?idle=1");
	await expect(page.locator("#log")).toContainText("idle: not booting");
	await page.locator('#chip-net [aria-pressed="false"]').hover();
	expect(refused).toEqual([]);
});

readyTest("Android boots with the CSP and nothing is refused, in the page or a worker", async ({ page, phone }) => {
	test.setTimeout(600_000);
	await expect(page.locator("#log")).toContainText("Android is ready (boot completed)", { timeout: 540_000 });
	expect(phone.refused).toEqual([]);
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
