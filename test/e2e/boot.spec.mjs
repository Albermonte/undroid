import { test, expect } from "@playwright/test";
import { existsSync } from "node:fs";

const images = ["kernel.wasm", "base.cpio", "system.img", "vendor.img"];
const haveImages = images.every((f) => existsSync(new URL(`../../run/${f}`, import.meta.url)));

function watchErrors(page) {
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	return errors;
}

test("draws the page without booting", async ({ page }) => {
	const errors = watchErrors(page);
	await page.goto("/?idle=1");
	await expect(page.locator("#log")).toContainText("idle: not booting");
	expect(errors).toEqual([]);
});

test("boots Android to boot_completed", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(600_000);
	const errors = watchErrors(page);
	await page.goto("/");
	await expect(page.locator("#log")).toContainText("Android is ready (boot completed)", { timeout: 540_000 });
	expect(errors).toEqual([]);
	const keptByPage = await page.evaluate(() => [
		{ code: "F12" },
		{ code: "KeyI", metaKey: true, altKey: true },
		{ code: "KeyI", ctrlKey: true, shiftKey: true },
		{ code: "KeyA" },
	].map((init) => {
		const down = new KeyboardEvent("keydown", { cancelable: true, ...init });
		dispatchEvent(down);
		dispatchEvent(new KeyboardEvent("keyup", { cancelable: true, ...init }));
		return down.defaultPrevented;
	}));
	expect(keptByPage, "browser shortcuts reach the browser; other keys go to Android").toEqual([false, false, false, true]);
});
