import { expect, test } from "@playwright/test";

for (const path of ["/", "/tv/"]) {
	test(`the dashboard shows links and quick settings on ${path}`, async ({ page }) => {
		await page.goto(`${path}?idle=1`);
		const profile = page.getByRole("link", { name: "Albermonte on X (Twitter)" });
		const repo = page.getByRole("link", { name: "Undroid on GitHub" });
		await expect(profile).toBeInViewport();
		await expect(profile).toHaveAttribute("href", "https://x.com/Albermonte1");
		await expect(repo).toBeInViewport();
		await expect(repo).toHaveAttribute("href", "https://github.com/Albermonte/undroid");
		const quick = page.getByRole("region", { name: "Quick settings" });
		await expect(quick.getByText("Screen", { exact: true })).toBeInViewport();
		for (const name of ["Internet", "Sound"]) await expect(quick.getByRole("group", { name })).toBeInViewport();
		await expect(page.locator("#apk-pick")).toBeInViewport();
		await expect(page.getByRole("button", { name: "F-Droid apps" })).toBeInViewport();
		const actions = quick.getByRole("group", { name: "Device actions" });
		for (const name of ["Restart Android", "Reboot", "Factory reset"]) {
			await expect(actions.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
		}
	});
}

test("TV starts online and can switch offline and back", async ({ page }) => {
	await page.goto("/tv/?idle=1");
	const internet = page.getByRole("group", { name: "Internet" });
	const on = internet.getByRole("button", { name: "On", exact: true });
	const off = internet.getByRole("button", { name: "Off", exact: true });
	await expect(on).toHaveAttribute("aria-pressed", "true");
	await off.click();
	await expect(page).toHaveURL("/tv/?idle=1&net=0");
	await expect(off).toHaveAttribute("aria-pressed", "true");
	await on.click();
	await expect(page).toHaveURL("/tv/?idle=1");
	await expect(on).toHaveAttribute("aria-pressed", "true");
});

test("phone panels open one at a time without reloading", async ({ page }) => {
	await page.goto("/?idle=1");
	const start = await page.evaluate(() => performance.timeOrigin);
	const open = page.locator(".secondary section:visible");
	await expect(open).toHaveCount(0);
	for (const [name, id] of [["More settings", "settings"], ["Checkpoints", "checkpoints"], ["Help", "guide"]]) {
		await page.getByRole("link", { name }).click();
		await expect(page.locator(`#${id}:target`)).toBeInViewport();
		await expect(open).toHaveCount(1);
		await expect(page.getByRole("region", { name: "Quick settings" })).toBeVisible();
	}
	await page.locator("#details summary").press("Enter");
	await expect(page.locator("#log")).toBeVisible();
	await page.getByRole("link", { name: "Back to device" }).click();
	await expect(open).toHaveCount(0);
	await expect(page.locator("#screen-box")).toBeInViewport();
	expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
});

test("TV keeps all panels open without shortcuts and stacks them on narrow screens", async ({ page }) => {
	await page.goto("/tv/?idle=1");
	const settings = page.locator("#settings");
	const checkpoints = page.locator("#checkpoints");
	const guide = page.locator("#guide");
	await expect(page.getByRole("navigation", { name: "Device controls" })).toHaveCount(0);
	await expect(page.locator(".secondary section:visible")).toHaveCount(3);
	const left = await settings.boundingBox();
	const right = await checkpoints.boundingBox();
	expect(left.y).toBe(right.y);
	expect(left.x + left.width).toBeLessThan(right.x);
	expect(right.y + right.height).toBeLessThan((await guide.boundingBox()).y);
	await page.setViewportSize({ width: 320, height: 640 });
	const top = await settings.boundingBox();
	const middle = await checkpoints.boundingBox();
	expect(top.y + top.height).toBeLessThan(middle.y);
	expect(middle.y + middle.height).toBeLessThan((await guide.boundingBox()).y);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
	await page.locator("#details summary").press("Enter");
	await expect(page.locator("#log")).toBeVisible();
	await page.getByRole("link", { name: "Back to device" }).click();
	await expect(page.locator("#screen-box")).toBeInViewport();
	await expect(page.locator(".secondary section:visible")).toHaveCount(3);
});

test("the switcher links the phone and TV dashboards to each other and UniOS", async ({ page }) => {
	await page.goto("/?idle=1");
	const devices = page.getByRole("navigation", { name: "Devices" });
	await expect(devices.locator("[aria-current=page]")).toHaveText("Android phone");
	const ios = devices.getByRole("link", { name: /iOS phone/ });
	await expect(ios).toHaveAttribute("href", "https://unios.run/");
	await expect(ios).toContainText("unios.run");
	const tv = devices.getByRole("link", { name: "Android TV" });
	await expect(tv).toHaveAttribute("href", "/tv/");
	const nav = await devices.boundingBox();
	expect(nav.x + nav.width).toBeLessThan((await page.locator("#screen-box").boundingBox()).x);
	await expect(page.locator("#remote")).toBeHidden();

	await page.goto("/tv/?idle=1");
	await expect(devices.locator("[aria-current=page]")).toHaveText("Android TV");
	await expect(devices.getByRole("link", { name: "Android phone" })).toHaveAttribute("href", "/");
	await expect(page.getByRole("heading", { name: "Android TV in your browser" })).toBeVisible();
	await expect(page.locator("#screen-pick")).toBeHidden();
	await expect(page.locator("#px-custom")).toHaveText("1280×720");
	await expect(page.getByRole("button", { name: "OK", exact: true })).toBeDisabled();

	await page.goto("/?phone=1&idle=1");
	await expect(devices).toBeHidden();
	await expect(page.locator("#screen-box")).toHaveCSS("width", "1280px");
});

test("the TV keeps its aspect ratio and fits the remote beside or below it", async ({ page }) => {
	await page.goto("/tv/?idle=1");
	for (const [width, height] of [[1440, 900], [1024, 768], [900, 600], [844, 390], [390, 844], [320, 640]]) {
		await page.setViewportSize({ width, height });
		const screen = await page.locator("#screen-box").boundingBox();
		const remote = await page.locator("#remote").boundingBox();
		expect(screen.width / screen.height).toBeCloseTo(16 / 9, 2);
		expect(screen.width).toBeGreaterThan(width * 0.6);
		expect(remote.x + remote.width).toBeLessThanOrEqual(width);
		if (width >= 844) expect(screen.x + screen.width).toBeLessThan(remote.x);
		else expect(screen.y + screen.height).toBeLessThan(remote.y);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
	}
});

test("full screen letterboxes the TV and returns to the dashboard", async ({ page }) => {
	await page.goto("/tv/?idle=1");
	await page.getByRole("button", { name: "Full screen", exact: true }).click();
	await expect(page.locator(":fullscreen")).toBeVisible();
	const screen = await page.locator("#screen-box").boundingBox();
	expect(screen.width).toBe(1280);
	expect(screen.height).toBe(720);
	await page.getByRole("button", { name: "Exit full screen" }).click();
	await expect(page.locator(":fullscreen")).toHaveCount(0);
	await expect(page.locator("#remote")).toBeVisible();
});

test("the keyboard can find the screen and skips the upload reserved for agents", async ({ page }) => {
	await page.goto("/?idle=1");
	const screen = page.getByRole("group", { name: "Android screen", exact: true });
	await expect(screen).toHaveCount(1);
	await screen.focus();
	await expect(screen).toBeFocused();
	await page.getByRole("button", { name: "F-Droid apps" }).focus();
	await page.keyboard.press("Tab");
	await expect(page.locator("#screen-pick")).toBeFocused();
	await page.setInputFiles("#agent-upload", { name: "sample.txt", mimeType: "text/plain", buffer: Buffer.from("sample") });
	await expect(page.locator("#log")).toContainText("sample.txt");
});

test("checkpoint actions and the confirmation name the checkpoint", async ({ page }) => {
	await page.route("**/agent/checkpoint-store.js", (route) => route.fulfill({
		contentType: "text/javascript",
		body: `export function openStore() {
			return { list: async () => ["First", "Second"].map(name => ({ name, bytes: 42, created: 0 })) };
		}`,
	}));
	await page.goto("/?idle=1#checkpoints");
	const list = page.locator("#cp-list");
	await expect(list.locator("li")).toHaveCount(2);
	for (const action of ["Restore", "Download", "Delete"]) {
		await expect(list.getByRole("button", { name: action + " Second" })).toHaveCount(1);
	}
	const remove = list.getByRole("button", { name: "Delete Second" });
	// Idle mode leaves device actions disabled because there is no data disk.
	await remove.evaluate((button) => button.removeAttribute("disabled"));
	await remove.press("Enter");
	await expect(page.getByRole("dialog", { name: 'Delete the checkpoint "Second"?' })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(remove).toBeFocused();
});

test("the keyboard focus ring stays inside the standalone screen in forced colors", async ({ page }) => {
	await page.emulateMedia({ forcedColors: "active" });
	await page.goto("/?idle=1&phone");
	const screen = page.locator("#screen-box");
	await screen.focus();
	await expect(screen).toHaveCSS("outline-style", "solid");
	expect(await screen.evaluate((box) => {
		const style = getComputedStyle(box);
		return parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
	})).toBeLessThanOrEqual(0);
});

test("reduced motion skips the settings color transition", async ({ page }) => {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/?idle=1#settings");
	await expect(page.locator("html")).toHaveClass(/ui-live/);
	await expect(page.locator('[data-mem="2048"]')).toHaveCSS("transition-duration", "0s");
});
