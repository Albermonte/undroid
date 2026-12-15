import { test, expect } from "@playwright/test";

test("search F-Droid, reject a damaged APK, and keep the catalog available", async ({ page }) => {
	const app = { id: "org.fdroid.fdroid", name: "F-Droid", summary: "App catalog", file: "org.fdroid.fdroid_1.apk", size: 3, sha256: "0".repeat(64) };
	await page.route("**/fdroid-catalog.json", (route) => route.fulfill({ json: [app] }));
	await page.route("**/fdroid/*.apk", (route) => route.fulfill({ body: "bad" }));
	await page.goto("/?idle=1");
	await page.getByRole("button", { name: "F-Droid apps" }).click();
	const search = page.getByRole("searchbox", { name: "Search F-Droid apps" });
	await search.fill("missing");
	await expect(page.getByText("No matching apps.")).toBeVisible();
	await search.fill("org.fdroid");
	await page.getByRole("button", { name: "Install F-Droid" }).click();
	await expect(page.getByText("The APK did not match F-Droid's checksum.")).toBeVisible();
	await expect(page.getByRole("button", { name: "Install F-Droid" })).toBeEnabled();
	await page.getByRole("button", { name: "Close", exact: true }).click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("only TV offers Stremio and downloads it on click, with retry after a bad APK", async ({ page }) => {
	let requests = 0;
	await page.route("**/stremio-1.10.4.apk", async (route) => {
		requests++;
		await route.fulfill({ body: "bad" });
	});
	const install = page.getByRole("button", { name: "Install Stremio" });
	await page.goto("/?idle=1");
	await expect(install).toHaveCount(0);
	await page.goto("/tv/?idle=1");
	await expect(install).toBeInViewport();
	expect(requests).toBe(0);
	await install.click();
	await expect(page.locator("#apk-status")).toContainText("did not match Stremio's checksum");
	await expect(install).toBeEnabled();
	expect(requests).toBe(1);
});
