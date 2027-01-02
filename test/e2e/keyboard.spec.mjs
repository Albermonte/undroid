import { test, expect } from "@playwright/test";

// Keep the real page listeners, recording the events at the virtual keyboard.
// The built site is minified, so the test reaches them through the module's export.
async function open(page, path = "/?idle=1") {
	await page.goto(path);
	await page.evaluate(async (modules) => {
		const [{ wireInput }, { createKeyboard }] = await Promise.all(modules.map((url) => import(url)));
		const box = document.getElementById("screen-box");
		const evdev = { key(code, down) {
			box.dataset.events += (down ? "+" : "-") + code;
			return true;
		} };
		box.dataset.events = "";
		wireInput({ evdev }, box, createKeyboard());
	}, ["/android.js", "/keyboard.js"]);
}

for (const path of ["/?idle=1", "/?idle=1&phone", "/tv/?idle=1"]) {
	test(`typing and navigation work without clicking the screen at ${path}`, async ({ page }) => {
		await open(page, path);
		await page.keyboard.press("a");
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Tab");
		const tab = path.endsWith("&phone") ? "+15-15" : "";
		expect(await page.locator("#screen-box").getAttribute("data-events")).toBe("+30-30+106-106" + tab);
	});
}

test("moving to page controls releases the phone's keys", async ({ page }) => {
	await open(page);
	await page.keyboard.down("Control");
	await page.locator("#screen-pick").focus();
	const screen = page.locator("#screen-box");
	expect(await screen.getAttribute("data-events")).toBe("+29-29");
	await page.keyboard.up("Control");
	await page.keyboard.press("a");
	expect(await screen.getAttribute("data-events")).toBe("+29-29");
});

for (const [name, key, expected] of /** @type {const} */ ([
	["ShiftLeft", "Digit2", "+42-42+42+3-3-42+30-30"],
	["ShiftRight", "Digit2", "+54-54+42+3-3-42+30-30"],
	["ControlLeft", "a", "+29-29+29+30-30-29+30-30"],
])) {
	test(`${name} held through a page control still counts back on the screen`, async ({ page }) => {
		await open(page);
		const control = page.locator("#screen-pick");
		await page.keyboard.down(name);
		await control.focus();
		await control.blur();
		await page.keyboard.press(key);
		await page.keyboard.up(name);
		await page.keyboard.press("a");
		expect(await page.locator("#screen-box").getAttribute("data-events")).toBe(expected);
	});
}

test("terminal shortcuts still reach Android", async ({ page }) => {
	await open(page);
	await page.keyboard.press("Control+l");
	await page.keyboard.press("F5");
	await page.keyboard.press("Control+a");
	await page.keyboard.press("Control+Alt+t");
	expect(await page.locator("#screen-box").getAttribute("data-events")).toBe("+29+38-38-29+63-63+29+30-30-29+29+56+20-20-56-29");
});

test("Spanish punctuation uses the typed character and preserves held Shift", async ({ page }) => {
	await open(page);
	const screen = page.locator("#screen-box");
	await screen.evaluate((box) => {
		const send = (type, code, key, shiftKey = false) =>
			box.dispatchEvent(new KeyboardEvent(type, { code, key, shiftKey, bubbles: true }));
		for (const [code, key] of [["Slash", "-"], ["IntlBackslash", "<"], ["Quote", "Dead"], ["KeyA", "Process"]]) {
			send("keydown", code, key);
			send("keyup", code, key);
		}
		send("keydown", "ShiftLeft", "Shift", true);
		send("keydown", "Digit2", '"', true);
		send("keyup", "Digit2", '"', true);
		send("keyup", "ShiftLeft", "Shift");
	});
	expect(await screen.getAttribute("data-events")).toBe("+12-12+42+51-51-42+42+40-40-42");
});

for (const [name, platform, modifierAltGraph, expected] of /** @type {const} */ ([
	["AltGr", "Win32", true, "+42+3-3-42"],
	["Chrome Option", "MacIntel", false, "+56-56+42+3-3-42+56-56"],
	["Firefox Option", "MacIntel", true, "+56-56+42+3-3-42+56-56"],
	["Linux Alt", "Linux x86_64", false, "+56+3-3-56"],
])) {
	test(`${name} with Digit2`, async ({ page }) => {
		await page.addInitScript((value) => Object.defineProperty(navigator, "platform", { value }), platform);
		await open(page);
		const screen = page.locator("#screen-box");
		await screen.evaluate((box, { ctrlKey, modifierAltGraph }) => {
			const alt = ctrlKey ? { code: "AltRight", key: "AltGraph" } : { code: "AltLeft", key: "Alt" };
			const at = { code: "Digit2", key: "@" };
			for (const [type, event] of /** @type {const} */ ([["keydown", alt], ["keydown", at], ["keyup", at], ["keyup", alt]])) {
				box.dispatchEvent(new KeyboardEvent(type, { ...event, bubbles: true, ctrlKey, altKey: true, modifierAltGraph }));
			}
		}, { ctrlKey: name === "AltGr", modifierAltGraph });
		expect(await screen.getAttribute("data-events")).toBe(expected);
	});
}

for (const [held, code, key, target] of /** @type {const} */ ([
	["Digit2", "KeyQ", "@", 3],
	["Comma", "IntlBackslash", "<", 51],
])) {
	test(`typing ${key} while holding ${held} keeps the destination down until release`, async ({ page }) => {
		await open(page);
		const screen = page.locator("#screen-box");
		await page.keyboard.down("a");
		await page.keyboard.down(held);
		await screen.evaluate((box, { code, key }) => {
			for (const type of ["keydown", "keyup"]) {
				box.dispatchEvent(new KeyboardEvent(type, { code, key, bubbles: true, modifierAltGraph: key === "@" }));
			}
		}, { code, key });
		const events = `+30+${target}-${target}+42+${target}-42`;
		expect(await screen.getAttribute("data-events")).toBe(events);
		await page.keyboard.up(held);
		await page.keyboard.up("a");
		expect(await screen.getAttribute("data-events")).toBe(`${events}-${target}-30`);
	});
}

// Windows sends a Left Ctrl of its own before AltGr.
for (const [name, platform, code, key, expected] of /** @type {const} */ ([
	["Windows AltGr typing ą does not become Ctrl+A", "Win32", "KeyA", "ą", "+29-29+30-30+30-30"],
	["Windows AltGr typing @ leaves Ctrl released", "Win32", "KeyQ", "@", "+29-29+42+3-3-42+30-30"],
	["Linux keeps a held Ctrl through AltGr", "Linux x86_64", "KeyA", "ą", "+29+30-30-29+30-30"],
])) {
	test(name, async ({ page }) => {
		await page.addInitScript((value) => Object.defineProperty(navigator, "platform", { value }), platform);
		await open(page);
		const screen = page.locator("#screen-box");
		await screen.evaluate((box, { code, key }) => {
			const send = (type, code, key, ctrlKey, altKey) => box.dispatchEvent(new KeyboardEvent(type, {
				code, key, bubbles: true, ctrlKey, altKey, modifierAltGraph: altKey,
			}));
			send("keydown", "ControlLeft", "Control", true, false);
			send("keydown", "AltRight", "AltGraph", true, true);
			send("keydown", code, key, true, true);
			send("keyup", code, key, true, true);
			send("keyup", "AltRight", "AltGraph", true, false);
			send("keyup", "ControlLeft", "Control", false, false);
		}, { code, key });
		await page.keyboard.press("a");
		expect(await screen.getAttribute("data-events")).toBe(expected);
	});
}
