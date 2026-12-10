import { test, expect } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";

const images = ["kernel.wasm", "base.cpio", "system.img", "vendor.img"];
const haveImages = images.every((f) => existsSync(new URL(`../../run/${f}`, import.meta.url)));
const TONE = new URL("fixtures/android-tone", import.meta.url);

test("Android's sound plays in the page after a click", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(600_000);
	await page.goto("/");
	await expect(page.locator("#log")).toContainText("Android is ready (boot completed)", { timeout: 540_000 });
	const sh = (cmd) => page.evaluate((c) => /** @type {any} */ (window).undroid.shell({ cmd: c, timeoutS: 60 }), cmd);
	const sound = () => page.evaluate(() => /** @type {any} */ (window).KW.sound());

	const b64 = readFileSync(TONE).toString("base64");
	await sh("rm -f /data/local/tmp/tone.b64");
	for (let i = 0; i < b64.length; i += 6000) await sh(`echo -n '${b64.slice(i, i + 6000)}' >> /data/local/tmp/tone.b64`);
	expect((await sh("base64 -d /data/local/tmp/tone.b64 > /data/local/tmp/tone && chmod 755 /data/local/tmp/tone")).exitCode).toBe(0);

	expect((await sound()).state, "no AudioContext before a gesture").toBeNull();
	await page.mouse.click(3, 3);
	await expect.poll(async () => (await sound()).state, { message: "a click starts Web Audio" }).toBe("running");

	const seen = [];
	let playing = true;
	let watchError;
	const watch = (async () => {
		while (playing) {
			seen.push(await sound());
			await page.waitForTimeout(250);
		}
	})().catch((e) => {
		watchError = e;
	});
	let tone;
	try {
		tone = await sh("/data/local/tmp/tone 2");
	} finally {
		playing = false;
		await watch;
	}
	if (watchError) throw watchError;
	expect(tone.stdout, tone.stderr).toMatch(/^played 88200 frames at 44100 Hz/);
	expect(seen.some((s) => s.playing && s.output === "running" && s.queuedS > 0), JSON.stringify(seen.at(-1))).toBe(true);
	const last = seen.at(-1);
	test.info().annotations.push({ type: "sound", description: `underruns ${last.underruns}, dropped ${last.dropped}, most queued ${Math.max(...seen.map((s) => s.queuedS)).toFixed(3)} s` });
});

test("a sound file Android decodes plays in the page", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(600_000);
	await page.goto("/");
	await expect(page.locator("#log")).toContainText("Android is ready (boot completed)", { timeout: 540_000 });
	const sh = (cmd) => page.evaluate((c) => /** @type {any} */ (window).undroid.shell({ cmd: c, timeoutS: 60 }), cmd);
	const sound = () => page.evaluate(() => /** @type {any} */ (window).KW.sound());
	await page.mouse.click(3, 3);
	await expect.poll(async () => (await sound()).state, { message: "a click starts Web Audio" }).toBe("running");

	const seen = [];
	let watching = true;
	let watchError;
	const watch = (async () => {
		while (watching) {
			seen.push(await sound());
			await page.waitForTimeout(100);
		}
	})().catch((e) => {
		watchError = e;
	});
	const heard = () => seen.some((s) => s.playing && s.output === "running" && s.queuedS > 0);
	const ogg = "/product/media/audio/notifications/Adara.ogg";
	try {
		const started = await sh(`am start -W -a android.intent.action.VIEW -d file://${ogg} -t audio/ogg`);
		expect(started.exitCode, `${started.stdout}${started.stderr}`).toBe(0);
		await expect.poll(heard, { message: "Android decodes the OGG and plays it", timeout: 20_000, intervals: [100] }).toBe(true);
	} finally {
		watching = false;
		await watch;
	}
	if (watchError) throw watchError;
});
