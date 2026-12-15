import { test, expect } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridge } from "../../scripts/bridge/server.mjs";

const haveImages = ["kernel.wasm", "base.cpio", "system.img", "vendor.img"].every((f) => existsSync(new URL(`../../run/${f}`, import.meta.url)));

async function helper(baseURL) {
	const statePath = join(mkdtempSync(join(tmpdir(), "bridge-e2e-")), "bridge.json");
	const bridge = await startBridge({ wsPort: 0, adbPort: 0, origins: [new URL(baseURL).origin], statePath, adb: null });
	return { bridge, statePath };
}

test("computer: pair, link again after a reload, forget", async ({ page, baseURL }) => {
	const { bridge, statePath } = await helper(baseURL);
	try {
		await page.goto("/?idle=1#settings");
		const status = page.locator("#computer-status");
		await expect(status).toContainText("npx @undroid-run/bridge");
		await page.locator("#computer-code").fill(bridge.code());
		await page.locator("#computer-link").click();
		await expect(status).toContainText(`127.0.0.1:${bridge.adbPort}`);
		await page.reload();
		await expect(status).toContainText(`127.0.0.1:${bridge.adbPort}`);
		await expect(page.locator("#computer-code")).toBeHidden();
		await page.locator("#computer-forget").click();
		await expect(page.locator("#computer-code")).toBeVisible();
		expect(JSON.parse(readFileSync(statePath, "utf8")).tokens).toEqual([]);
	} finally {
		await bridge.close();
	}
});

test("computer: an agent's status call shows the link and the adb port", async ({ page, baseURL }) => {
	const { bridge } = await helper(baseURL);
	const linkStatus = () => page.evaluate(() => /** @type {any} */ (window).undroid.status().then((s) => s.computer));
	try {
		await page.goto("/?idle=1#settings");
		expect(await linkStatus()).toEqual({ link: "off", adbPort: null, internet: "site", relayDropped: false });
		await page.locator("#computer-code").fill(bridge.code());
		await page.locator("#computer-link").click();
		await expect(page.locator("#computer-status")).toContainText(`127.0.0.1:${bridge.adbPort}`);
		expect(await linkStatus()).toEqual({ link: "linked", adbPort: bridge.adbPort, internet: "site", relayDropped: false });
		await page.locator("#computer-forget").click();
		await expect(page.locator("#computer-code")).toBeVisible();
	} finally {
		await bridge.close();
	}
});

test("computer: a wrong code says so", async ({ page, baseURL }) => {
	const { bridge } = await helper(baseURL);
	try {
		await page.goto("/?idle=1#settings");
		await page.locator("#computer-code").fill(`0000-0000@${bridge.wsPort}`);
		await page.locator("#computer-link").click();
		await expect(page.locator("#computer-status")).toContainText("did not match");
	} finally {
		await bridge.close();
	}
});

test("computer: with no stored token the page opens no socket to the helper", async ({ page }) => {
	const sockets = [];
	page.on("websocket", (ws) => sockets.push(ws.url()));
	await page.goto("/?idle=1");
	await expect(page.locator("#computer-status")).toContainText("npx @undroid-run/bridge");
	await page.waitForTimeout(2000);
	expect(sockets.filter((u) => /\/(pair|link|adb)\b|:47555\b/.test(u))).toEqual([]);
});

test("computer: a tab locked out of Android opens no socket to the helper", async ({ page, context, baseURL }) => {
	test.skip(!haveImages, "needs the images in run/");
	const { bridge } = await helper(baseURL);
	try {
		await page.goto("/?idle=1");
		await page.evaluate(() => void navigator.locks.request("kwdisk:redroid16-data-preboot-3", () => new Promise(() => {})));
		await page.evaluate((port) => localStorage.setItem("undroid.computer", JSON.stringify({ token: "x".repeat(43), port })), bridge.wsPort);
		const second = await context.newPage();
		const sockets = [];
		second.on("websocket", (ws) => sockets.push(ws.url()));
		await second.goto("/");
		await expect.poll(() => second.evaluate(() => /** @type {any} */ (window).undroid.status().then((s) => s.phase)), { timeout: 60_000 }).toBe("locked");
		await second.waitForTimeout(2000);
		expect(sockets.filter((u) => u.includes(`:${bridge.wsPort}/`))).toEqual([]);
		await second.close();
	} finally {
		await bridge.close();
	}
});

test("computer: a dropped link offers Retry, and Retry links again once the helper is back", async ({ page, baseURL }) => {
	const statePath = join(mkdtempSync(join(tmpdir(), "bridge-e2e-")), "bridge.json");
	const origins = [new URL(baseURL).origin];
	let bridge = await startBridge({ wsPort: 0, adbPort: 0, origins, statePath, adb: null });
	const { wsPort, adbPort } = bridge;
	try {
		await page.goto("/?idle=1#settings");
		const status = page.locator("#computer-status");
		await page.locator("#computer-code").fill(bridge.code());
		await page.locator("#computer-link").click();
		await expect(status).toContainText(`127.0.0.1:${adbPort}`);
		await bridge.close();
		await expect(status).toContainText("dropped");
		await expect(page.locator("#computer-retry")).toBeVisible();
		bridge = await startBridge({ wsPort, adbPort, origins, statePath, adb: null });
		await page.locator("#computer-retry").click();
		await expect(status).toContainText(`127.0.0.1:${adbPort}`);
	} finally {
		await bridge.close();
	}
});
