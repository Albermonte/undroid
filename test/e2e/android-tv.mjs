// SPDX-License-Identifier: MIT
// Run against the local server. Each run gets a fresh browser profile.
import { chromium, expect } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { readHeader } from "../../web/agent/checkpoint-file.js";

const url = new URL("/tv/", process.env.UNDROID_BASE_URL || "http://127.0.0.1:8788");
url.search = "?net=0&data=idb";
const output = ".build/android-tv";
const home = "org.lineageos.tv.launcher/.MainActivity";
const colorBars = new URL("fixtures/color-bars.mp4", import.meta.url);
const guestBars = "/data/local/tmp/color-bars.mp4";
const BAR_ROWS = [90, 270, 450, 630];
const BAR_COLORS = ["red", "green", "blue", "white"];
await mkdir(output, { recursive: true });
// A private context can exhaust its quota caching hosted disk pieces alongside /data.
const browser = await chromium.launchPersistentContext("", { channel: "chrome", args: ["--use-gl=angle", "--use-angle=swiftshader-webgl", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage();
const call = (name, args) => page.evaluate(([tool, input]) => /** @type {any} */ (window).undroid.call(tool, input), [name, args]);
const shell = async (cmd) => {
	const { stdout, exitCode } = await call("shell", { cmd });
	if (exitCode !== 0) throw Error(`TV shell exited ${exitCode}: ${cmd}`);
	return stdout.trim();
};
const foreground = () => shell("dumpsys activity activities | sed -n '/topResumedActivity/{p;q;}'");
const waitActivity = (activity) => expect.poll(foreground, { timeout: 90000 }).toContain(activity);
async function keys(...sequence) {
	for (const key of sequence) {
		await page.keyboard.press(key);
		await page.waitForTimeout(600);
	}
}
async function capture(file) {
	const { width, height, image } = await call("screenshot", { maxEdge: 1280, format: "png" });
	expect([width, height]).toEqual([1280, 720]);
	await writeFile(`${output}/${file}.png`, Buffer.from(image.split(",")[1], "base64"));
}
async function push(file, to) {
	const chunks = (await readFile(file)).toString("base64").match(/.{1,6000}/g) ?? [];
	await shell(`rm -f ${to}.b64`);
	for (const chunk of chunks) await shell(`echo -n '${chunk}' >> ${to}.b64`);
	await shell(`base64 -d ${to}.b64 > ${to} && rm ${to}.b64 && chmod 644 ${to}`);
}
const colorName = ([r, g, b]) =>
	({ "1,0,0": "red", "0,1,0": "green", "0,0,1": "blue", "1,1,1": "white" })[[r, g, b].map((c) => Number(c > 160)).join(",")] ??
	`rgb(${r},${g},${b})`;
async function barColors() {
	const { image } = await call("screenshot", { maxEdge: 1280, format: "png" });
	const pixels = await page.evaluate(
		async ([png, rows]) => {
			const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
			const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
			const context = /** @type {OffscreenCanvasRenderingContext2D} */ (new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d"));
			context.drawImage(bitmap, 0, 0);
			// Just Player's first-run hint covers the bottom right of the video.
			return rows.map((y) => [...context.getImageData(bitmap.width / 8, y, 1, 1).data.slice(0, 3)]);
		},
		[image.split(",")[1], BAR_ROWS],
	);
	return pixels.map(colorName);
}
async function setup() {
	await expect.poll(foreground, { timeout: 90000 }).toMatch(/AddAccessoryActivity|org\.lineageos\.tv\.launcher\/\.MainActivity/);
	if ((await foreground()).includes(home)) return;
	if (process.argv.includes("--expect-home")) throw Error("The new browser profile opened first-run setup.");
	await keys("Escape");
	for (const [activity, ...sequence] of [
		["WelcomeActivity", "Enter"],
		["LocaleActivity", "ArrowRight", "Enter"],
		["LineageSettingsActivity", "ArrowUp", "Enter", "ArrowDown", "Enter"],
		["FinishActivity", "Enter"],
	]) {
		await waitActivity(activity);
		// The wizard reports the new activity before its entrance animation finishes.
		await page.waitForTimeout(2500);
		await keys(...sequence);
	}
	await waitActivity(home);
}
async function saveTemplate() {
	expect(await shell("settings get global device_provisioned; settings get secure user_setup_complete; settings get secure tv_user_setup_complete")).toBe("1\n1\n1");
	await shell("pm disable-user --user 0 org.lineageos.setupwizard && cmd package set-home-activity --user 0 org.lineageos.tv.launcher/.MainActivity");
	expect(await shell("cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME")).toContain(home);
	// PackageManager writes Home preferences to disk asynchronously.
	await page.waitForTimeout(20000);
	await shell("sync");
	const download = page.waitForEvent("download", { timeout: 180000 });
	const { jobId } = await call("checkpoint_save", { name: "TV Home", to: "file" });
	let job;
	do { job = await call("job", { jobId, waitS: 25 }); } while (job.state === "running");
	expect(job.state, JSON.stringify(job.error)).toBe("done");
	const checkpoint = new Blob([await readFile(await (await download).path())]);
	const { meta, imageOffset } = await readHeader(checkpoint);
	expect(meta.dataName).toBe("lineage23-tv-data");
	expect(meta.size).toBe(2 * 1024 ** 3);
	await writeFile(`${output}/home.kwsparse.gz`, new Uint8Array(await checkpoint.slice(imageOffset).arrayBuffer()));
}
try {
	await page.goto(url.href);
	await expect(page.locator("html")).toHaveAttribute("data-android-tv", "");
	await page.locator("#boot").waitFor({ state: "hidden", timeout: 600000 });
	expect(await shell("getprop sys.boot_completed")).toBe("1");
	expect(await shell("wm size")).toContain("1280x720");
	expect(await shell("pm list features")).toContain("android.software.leanback_only");
	expect(await shell("service check media.resource_manager")).toBe("Service media.resource_manager: found");
	await page.locator("#screen-box").focus();
	await setup();
	const labels = async () => (await call("ui_tree")).nodes.map((node) => node.text);
	await expect.poll(labels, { timeout: 30000 }).toContain("All apps");
	const apps = await shell("cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER");
	for (const pkg of ["com.brouken.player", "app.flicky", "com.alexcantini.blockstv"]) {
		expect(apps).toContain(pkg + "/");
		expect(await shell("pm path " + pkg)).toContain("package:/system/product/app/");
	}
	expect(apps).not.toContain("com.stremio.one/");
	await capture("launcher");
	if (process.argv.includes("--save-template")) await saveTemplate();
	// Focus can start in the header or Favorites. Move to the bottom row first.
	for (const key of ["ArrowDown", "ArrowDown", "ArrowLeft", "ArrowLeft"]) {
		await page.locator(`#remote [data-key="${key}"]`).click();
		await page.waitForTimeout(600);
	}
	await expect.poll(labels, { timeout: 30000 }).toContain("Settings");
	await page.locator('#remote [data-key="Enter"]').click();
	await waitActivity("com.android.tv.settings/.MainSettings");
	await page.getByRole("button", { name: "Back", exact: true }).click();
	await waitActivity(home);
	await page.setInputFiles("#apk-file", ".build/test.apk");
	await expect.poll(() => shell("cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LEANBACK_LAUNCHER -p app.undroid.testfixture"), { timeout: 120000 }).toContain("app.undroid.testfixture/");
	await keys("Home", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowLeft");
	// The launcher shows only the focused tile's name. App order can vary.
	for (let i = 0; i < 6 && !(await labels()).includes("Undroid test"); i++) await keys("ArrowRight");
	await expect.poll(labels, { timeout: 30000 }).toContain("Undroid test");
	await capture("apps");
	await keys("Enter");
	await waitActivity("app.undroid.testfixture/");
	await page.getByRole("button", { name: "Home", exact: true }).click();
	await waitActivity(home);
	await push(colorBars, guestBars);
	await shell("logcat -c");
	await shell(`am start -a android.intent.action.VIEW -d file://${guestBars} -t video/mp4 -n com.brouken.player/.PlayerActivity`);
	await waitActivity("com.brouken.player/");
	await expect.poll(barColors, { timeout: 90000 }).toEqual(BAR_COLORS);
	await capture("video");
	const media = await shell("logcat -d | grep -E 'Created component \\[c2.android.aac.decoder\\]|Invalid AAC|decoderErr|E gralloc-shim' || true");
	expect(media).toContain("Created component [c2.android.aac.decoder]");
	expect(media.split("\n").filter((line) => !line.includes("Created component"))).toEqual([]);
	await page.getByRole("button", { name: "Home", exact: true }).click();
	await waitActivity(home);
	if (process.argv.includes("--stremio")) {
		await page.getByRole("button", { name: "Install Stremio" }).click();
		await expect(page.locator("#apk-status")).toHaveText("Stremio installed. Turn on Internet to sign in.", { timeout: 240000 });
		await call("launch", { pkg: "com.stremio.one" });
		await waitActivity("com.stremio.one/");
		await capture("stremio");
	}
	console.log("TV boot, preinstalled apps, remote navigation, APK launch, video playback and Home passed.");
} finally {
	await writeFile(`${output}/boot.log`, await page.locator("#log").textContent().catch(() => ""));
	await browser.close();
}
