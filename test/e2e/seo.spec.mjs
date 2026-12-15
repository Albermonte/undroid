import { test, expect } from "@playwright/test";

test.use({ javaScriptEnabled: false });

test("public description and bridge documentation are accessible without booting Android", async ({ page }) => {
	await page.goto("/");
	await expect(page).toHaveTitle("Undroid — Android 16 in your browser");
	await expect(page.getByRole("heading", { name: "Android in your browser", level: 1 })).toBeVisible();
	await expect(page.locator(".lede")).toContainText("A real Android 16 system");
	await page.getByRole("link", { name: "Connect the computer bridge and ADB" }).click();
	await expect(page).toHaveURL(/\/bridge$/);
	await expect(page.getByRole("heading", { name: "Connect the computer bridge and ADB", level: 1 })).toBeVisible();
	await expect(page.getByRole("link", { name: "Back to Undroid" })).toBeVisible();
});
