import { test, expect } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { readHeader, encodeHeader } from "../../web/agent/checkpoint-file.js";
import { STARTING, haveImages, images, readyTest, status, waitReady, watchErrors } from "./android-fixture.mjs";

const shell = (page, args) => page.evaluate((a) => /** @type {any} */ (window).undroid.shell(a), args);
const USER_0_STATE = "cmd activity get-started-user-state 0";
const shellError = (page, args) =>
	page.evaluate(
		(a) => /** @type {any} */ (window).undroid.shell(a).then(() => "resolved", (e) => String(e.message)),
		args,
	);

async function seconds(fn) {
	const start = Date.now();
	const value = await fn();
	return { value, s: (Date.now() - start) / 1000 };
}

readyTest("agent tools: status before boot and shell after", async ({ page, phone }) => {
	test.setTimeout(600_000);
	expect(STARTING).toContain(phone.startPhase);
	expect((await shell(page, { cmd: USER_0_STATE })).stdout.trim()).toBe("RUNNING_UNLOCKED");

	const sdk = await shell(page, { cmd: "getprop ro.build.version.sdk" });
	expect(sdk.exitCode).toBe(0);
	expect(sdk.stdout.trim()).toBe("36");
	expect((await shell(page, { cmd: "cat /proc/sys/kernel/randomize_va_space" })).stdout.trim()).toBe("2");
	expect((await shell(page, { cmd: "cat /sys/devices/system/cpu/online" })).stdout.trim()).toBe("0-3");
	expect((await shell(page, { cmd: "exit 3" })).exitCode).toBe(3);
	expect((await shell(page, { cmd: "exit 124" })).exitCode).toBe(124);
	expect(await shellError(page, { cmd: "sleep 30", timeoutS: 2 })).toMatch(/^TIMEOUT/);
	for (const cmd of ["sleep 30 | cat", "logcat | grep -m1 no-such-text"]) {
		const stopped = await seconds(() => shellError(page, { cmd, timeoutS: 2 }));
		expect(stopped.value, cmd).toMatch(/^TIMEOUT/);
		expect(stopped.s, cmd).toBeLessThan(15);
		expect((await shell(page, { cmd: "true" })).exitCode).toBe(0);
	}
	const background = await seconds(() => shell(page, { cmd: "sleep 60 & exit 0", timeoutS: 30 }));
	expect(background.value.exitCode).toBe(0);
	expect(background.s).toBeLessThan(5);
	const big = await shell(page, { cmd: "head -c 100000000 /dev/zero | tr '\\0' a", maxBytes: 1024 });
	expect(big.exitCode).toBe(0);
	expect(big.stdout.length).toBe(1024);
	expect(big.truncated).toBe(true);
	expect((await shell(page, { cmd: "uiautomator dump /data/local/tmp/u.xml" })).exitCode).toBe(0);
	await expect(page.locator("#agent-last")).toHaveText("shell");
});

test("status answers on an idle page", async ({ page }) => {
	await page.goto("/?idle=1");
	expect((await status(page)).phase).toBe("idle");
	expect(await shellError(page, { cmd: "true" })).toMatch(/^NOT_READY/);
});

readyTest("a second tab is locked", async ({ page }) => {
	test.setTimeout(600_000);
	const second = await page.context().newPage();
	await second.goto("/");
	await expect.poll(async () => (await status(second)).phase, { timeout: 60_000 }).toBe("locked");
	expect(await shellError(second, { cmd: "true" })).toMatch(/^LOCKED/);
	await second.close();
});

test("the off switch disables calls and is remembered", async ({ page }) => {
	await page.goto("/?idle=1");
	await expect(page.locator('[data-agent="on"]')).toHaveAttribute("aria-pressed", "true");
	await page.getByRole("link", { name: "More settings" }).click();
	await page.click('[data-agent="off"]');
	expect(await page.evaluate(() => /** @type {any} */ (window).undroid.status().then(() => "resolved", (e) => String(e.message)))).toMatch(
		/^DISABLED/,
	);
	await page.reload();
	await expect(page.locator('[data-agent="off"]')).toHaveAttribute("aria-pressed", "true");
});

test("turning agent tools off in one tab turns them off in the others", async ({ page, context }) => {
	await page.goto("/?idle=1");
	const other = await context.newPage();
	await other.goto("/?idle=1#settings");
	await other.click('[data-agent="off"]');
	await expect(page.locator('[data-agent="off"]')).toHaveAttribute("aria-pressed", "true");
	expect(await page.evaluate(() => /** @type {any} */ (window).undroid.status().then(() => "resolved", (e) => String(e.message)))).toMatch(
		/^DISABLED/,
	);
	await page.getByRole("link", { name: "More settings" }).click();
	await page.click('[data-agent="on"]');
	await expect(other.locator('[data-agent="on"]')).toHaveAttribute("aria-pressed", "true");
	expect((await other.evaluate(() => /** @type {any} */ (window).undroid.status())).phase).toBe("idle");
});

const call = (page, name, args = {}) =>
	page.evaluate(([n, a]) => /** @type {any} */ (window).undroid.call(n, a), /** @type {const} */ ([name, args]));

function clickableWithText(nodes, text) {
	for (let i = 0; i < nodes.length; i++) {
		const node = nodes[i];
		if (!node.clickable) continue;
		if (node.text.includes(text)) return node;
		for (let j = i + 1; j < nodes.length && nodes[j].depth > node.depth; j++) {
			if (nodes[j].text.includes(text)) return node;
		}
	}
	return null;
}

const topActivity = async (page) =>
	(await shell(page, { cmd: "dumpsys activity activities | grep -m1 topResumedActivity" })).stdout.trim();

readyTest("agent tools: launch Settings, read its tree, tap, go home", async ({ page }) => {
	test.setTimeout(600_000);

	await expect.poll(async () => {
		const { nodes } = await call(page, "ui_tree");
		const aurora = nodes.find((node) => node.text === "Aurora Store");
		const fdroid = nodes.find((node) => node.text === "F-Droid");
		return !!(aurora && fdroid && fdroid.bounds[1] === aurora.bounds[1] && fdroid.bounds[2] === aurora.bounds[0]);
	}, { timeout: 60_000 }).toBe(true);

	expect((await call(page, "launch", { pkg: "com.android.settings" })).component).toContain("com.android.settings/");
	let network = null;
	await expect
		.poll(async () => (network = clickableWithText((await call(page, "ui_tree")).nodes, "Network")) !== null, { timeout: 180_000 })
		.toBe(true);
	const [x1, y1, x2, y2] = network.bounds;
	await call(page, "tap", { x: Math.floor((x1 + x2) / 2), y: Math.floor((y1 + y2) / 2) });
	await expect
		.poll(
			async () => {
				const texts = (await call(page, "ui_tree")).nodes.map((n) => n.text);
				return texts.includes("Internet") && !texts.includes("Connected devices");
			},
			{ timeout: 180_000 },
		)
		.toBe(true);

	await call(page, "key", { key: "back" });
	await call(page, "key", { key: "recents" });
	await expect.poll(() => topActivity(page), { timeout: 60_000 }).not.toContain("com.android.settings");
	console.log(`after recents: ${await topActivity(page)}`);
	const home = (
		await shell(page, { cmd: "cmd package resolve-activity --brief -c android.intent.category.HOME -a android.intent.action.MAIN | tail -1" })
	).stdout.trim();
	await call(page, "key", { key: "home" });
	await expect.poll(() => topActivity(page), { timeout: 60_000 }).toContain(home.split("/")[0]);
	console.log(`after home: ${await topActivity(page)} (home ${home})`);

	const log = await call(page, "logcat", { tags: "ActivityTaskManager", lines: 50 });
	expect(log.lines.some((line) => line.includes("com.android.settings"))).toBe(true);
});

const decodedShot = (page, args) =>
	page.evaluate(async (a) => {
		const s = await /** @type {any} */ (window).undroid.screenshot(a);
		const blob = await (await fetch(s.image)).blob();
		const bmp = await createImageBitmap(blob);
		const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
		ctx.drawImage(bmp, 0, 0);
		const seen = new Set();
		for (let i = 0; i < 20; i++) {
			const x = Math.floor((bmp.width * (i + 0.5)) / 20);
			const y = Math.floor((bmp.height * (((i * 7) % 20) + 0.5)) / 20);
			seen.add(ctx.getImageData(x, y, 1, 1).data.join(","));
		}
		return { width: s.width, height: s.height, scale: s.scale, decoded: [bmp.width, bmp.height], type: blob.type, bytes: blob.size, distinct: seen.size };
	}, args);

for (const wayland of ["", "&wayland=0"]) {
	test(`screenshot returns a frame the size of the screen${wayland ? " (KMS only)" : ""}`, async ({ page }) => {
		test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
		test.setTimeout(600_000);
		const errors = watchErrors(page);
		await page.goto(`/?screen=600x1200@320${wayland}`);
		await waitReady(page);
		const png = { maxEdge: 2048, format: "png" };
		await expect.poll(async () => (await decodedShot(page, png)).distinct, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
		const full = await decodedShot(page, png);
		expect(full.type).toBe("image/png");
		expect(full.decoded).toEqual([600, 1200]);
		expect([full.width, full.height, full.scale]).toEqual([600, 1200, 1]);
		const small = await decodedShot(page, {});
		expect(small.type).toBe("image/jpeg");
		expect(small.decoded).toEqual([512, 1024]);
		expect(small.scale).toBe(1.172);
		expect(small.bytes).toBeLessThan(200_000);
		const log = (await page.locator("#log").textContent()) ?? "";
		console.log(log.split("\n").filter((l) => l.includes("wayland:")).join("\n") || "no wayland lines");
		expect(errors).toEqual([]);
	});
}

async function waitJob(page, jobId) {
	for (;;) {
		const j = await call(page, "job", { jobId, waitS: 25 });
		if (j.state !== "running") return j;
	}
}

async function reloadedBy(page, name, args = {}) {
	const loaded = page.waitForEvent("load", { timeout: 60_000 });
	expect(await call(page, name, args)).toEqual({ reloading: true });
	await loaded;
	return waitReady(page);
}

test("restart_android comes back ready with a new boot id", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	const errors = watchErrors(page);
	await page.goto("/");
	const before = await waitReady(page);
	const probe = "/data/local/tmp/undroid-restart.log";
	await shell(page, {
		cmd: `rm -f ${probe}; setsid sh -c 'for i in $(seq 240); do echo "$i $(getprop sys.boot_completed) $(pidof system_server)" >> ${probe}; sleep 1; done' > /dev/null 2>&1 < /dev/null &`,
	});
	const started = Date.now();
	const { jobId } = await call(page, "restart_android");
	await expect.poll(async () => (await status(page)).phase, { timeout: 30_000, intervals: [100] }).toBe("restarting");
	expect(await shellError(page, { cmd: "true" })).toMatch(/^NOT_READY/);
	expect(await page.evaluate(() => /** @type {any} */ (window).undroid.restart_android().then(() => "resolved", (e) => String(e.message)))).toMatch(/^BUSY/);
	const done = await waitJob(page, jobId);
	expect(done.state, JSON.stringify(done.error)).toBe("done");
	const after = await status(page);
	expect(after.phase).toBe("ready");
	expect(after.bootId).not.toBe(before.bootId);
	expect((await shell(page, { cmd: USER_0_STATE })).stdout.trim()).toBe("RUNNING_UNLOCKED");
	const trace = (await shell(page, { cmd: `cat ${probe}` })).stdout.trim().split("\n");
	const dropped = trace.some((line) => line.split(" ")[1] !== "1");
	console.log(`spike 5: restart took ${((Date.now() - started) / 1000).toFixed(1)} s; sys.boot_completed dropped: ${dropped}`);
	console.log(trace.filter((line, i) => i === 0 || line.split(" ").slice(1).join(" ") !== trace[i - 1].split(" ").slice(1).join(" ")).join("\n"));
	expect((await shell(page, { cmd: "cmd package path android" })).exitCode).toBe(0);
	expect(errors).toEqual([]);
});

test("reboot reloads and boots again with the data kept", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	await page.goto("/");
	const before = await waitReady(page);
	expect((await shell(page, { cmd: "echo kept > /data/local/tmp/undroid-keep" })).exitCode).toBe(0);
	const after = await reloadedBy(page, "reboot");
	expect(after.bootId).not.toBe(before.bootId);
	expect((await shell(page, { cmd: "cat /data/local/tmp/undroid-keep" })).stdout.trim()).toBe("kept");
});

test("a phone with a lock screen PIN boots to ready at its lock screen", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	await page.goto("/");
	await waitReady(page);
	expect((await shell(page, { cmd: "cmd lock_settings set-pin 1234" })).exitCode).toBe(0);
	await reloadedBy(page, "reboot");
	expect((await shell(page, { cmd: USER_0_STATE })).stdout.trim()).toBe("RUNNING_LOCKED");
});

test("factory_reset erases the phone's data", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	await page.goto("/");
	await waitReady(page);
	expect((await shell(page, { cmd: "echo x > /data/local/tmp/undroid-marker" })).exitCode).toBe(0);
	expect(await page.evaluate(() => /** @type {any} */ (window).undroid.factory_reset({}).then(() => "resolved", (e) => String(e.message)))).toMatch(
		/^NEEDS_CONFIRM/,
	);
	await reloadedBy(page, "factory_reset", { confirm: "erase" });
	expect((await shell(page, { cmd: "ls /data/local/tmp/undroid-marker" })).exitCode).not.toBe(0);
	expect(await page.evaluate(() => localStorage.getItem("undroid:pending:opfs"))).toBeNull();
});

test("a reset marker left by a closed tab runs in the next one", async ({ page, context }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	await page.goto("/");
	await waitReady(page);
	expect((await shell(page, { cmd: "echo x > /data/local/tmp/undroid-marker" })).exitCode).toBe(0);
	expect(await page.evaluate(() => /** @type {any} */ (window).KW.sync())).toBe(true);
	await page.evaluate(() => localStorage.setItem("undroid:pending:opfs", JSON.stringify({ kind: "reset", backend: "opfs" })));
	await page.close();
	const next = await context.newPage();
	// Chromium can finish closing the tab before releasing its disk locks.
	await next.goto("/?idle=1");
	await expect.poll(
		() => next.evaluate(async () => (await navigator.locks.query()).held?.filter((lock) => lock.name?.startsWith("kwdisk:"))),
		{ timeout: 30_000 },
	).toEqual([]);
	await next.goto("/");
	await waitReady(next);
	expect(await next.locator("#log").textContent()).toContain("/data: erased by a factory reset (opfs)");
	expect(await next.evaluate(() => localStorage.getItem("undroid:pending:opfs"))).toBeNull();
	expect((await shell(next, { cmd: "ls /data/local/tmp/undroid-marker" })).exitCode).not.toBe(0);
});

test("a factory reset waits for a worker that still has the disk open", async ({ page, context }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	// The kernel worker of a page that is gone keeps /data open a moment
	// longer. Here a worker of a tab without the lock does, until that tab closes.
	const other = await context.newPage();
	await other.goto("/?idle=1");
	await other.evaluate(async () => {
		const source = `const all = await (await navigator.storage.getDirectory()).getDirectoryHandle("kwdisk", { create: true });
			const disk = await all.getDirectoryHandle("redroid16-data-preboot-3", { create: true });
			self.held = await (await disk.getFileHandle("meta", { create: true })).createSyncAccessHandle();
			postMessage("open");`;
		const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })), { type: "module" });
		await new Promise((resolve, reject) => {
			worker.onmessage = resolve;
			worker.onerror = (e) => reject(new Error(e.message || "the worker did not start"));
		});
		/** @type {any} */ (window).holder = worker;
	});
	await page.goto("/?idle=1");
	await page.evaluate(() => localStorage.setItem("undroid:pending:opfs", JSON.stringify({ kind: "reset", backend: "opfs" })));
	await page.goto("/");
	await expect(page.locator("#log")).toContainText("/data: still open in the page before this one", { timeout: 120_000 });
	await expect(page.locator("#error")).toBeHidden();
	await other.close();
	await expect(page.locator("#log")).toContainText("/data: erased by a factory reset (opfs)", { timeout: 120_000 });
	expect(await page.evaluate(() => localStorage.getItem("undroid:pending:opfs"))).toBeNull();
});

test("factory_reset works on the error page of a failed restore", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	await page.goto("/?idle=1");
	await page.evaluate(() =>
		localStorage.setItem("undroid:pending:opfs", JSON.stringify({ kind: "restore", backend: "opfs", name: "gone", untrusted: false })),
	);
	await page.goto("/");
	await expect.poll(async () => (await status(page)).phase, { timeout: 120_000 }).toBe("error");
	await reloadedBy(page, "factory_reset", { confirm: "erase" });
	expect(await page.locator("#log").textContent()).toContain("/data: erased by a factory reset (opfs)");
});

test("a FIFO at the class path file does not stop the next boot", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	const file = "/data/system/environ/classpath";
	await page.goto("/");
	await waitReady(page);
	expect((await shell(page, { cmd: `rm -f ${file} && mkfifo ${file}` })).exitCode).toBe(0);
	const loaded = page.waitForEvent("load", { timeout: 60_000 });
	expect(await call(page, "reboot")).toEqual({ reloading: true });
	await loaded;
	await expect.poll(async () => (await status(page)).phase, { timeout: 300_000, intervals: [5000] }).toBe("ready");
	expect((await shell(page, { cmd: `test -f ${file} && ! test -p ${file}` })).exitCode).toBe(0);
});

test("an uploaded checkpoint whose class path FIFO cannot be removed stops with an error", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(1_500_000);
	const dir = "/data/system/environ";
	await page.goto("/");
	await waitReady(page);
	expect((await shell(page, { cmd: `rm -f ${dir}/classpath && mkfifo ${dir}/classpath && chattr +i ${dir}` })).exitCode).toBe(0);
	expect((await shell(page, { cmd: "true", timeoutS: 10 })).exitCode).toBe(0);
	const uploadId = await staged(page, await saveToFile(page, "fifo"));
	const loaded = page.waitForEvent("load", { timeout: 120_000 });
	expect((await call(page, "checkpoint_restore", { uploadId, confirm: "replace" })).reloading).toBe(true);
	await loaded;
	await expect.poll(async () => (await status(page)).phase, { timeout: 300_000, intervals: [5000] }).toBe("error");
	expect((await status(page)).lastError).toMatch(/could not be removed/);
});

test("an uploaded checkpoint whose disk does not mount stops with an error", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(1_500_000);
	await page.goto("/");
	await waitReady(page);
	const broken = await withUnmountableDisk(await saveToFile(page, "base"), test.info().outputPath("broken-disk.undroid-checkpoint"));
	const uploadId = await staged(page, broken);
	const loaded = page.waitForEvent("load", { timeout: 120_000 });
	expect((await call(page, "checkpoint_restore", { uploadId, confirm: "replace" })).reloading).toBe(true);
	await loaded;
	await expect.poll(async () => (await status(page)).phase, { timeout: 300_000, intervals: [5000] }).toBe("error");
	expect((await status(page)).lastError).toMatch(/data disk did not mount/);
});

test("a trusted checkpoint restored after a failed upload restore keeps its WebView", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(1_200_000);
	const trust = "/data/misc/undroid-webview.path";
	await page.goto("/");
	await waitReady(page);
	expect((await shell(page, { cmd: `echo /data/app/x/base.apk > ${trust}` })).exitCode).toBe(0);
	await saveCheckpoint(page, { name: "trusted" });
	await page.evaluate(() => localStorage.setItem("undroid:untrusted-data", JSON.stringify(["opfs"])));
	await restoredBy(page, { name: "trusted" });
	expect(await exists(page, trust)).toBe(true);
	expect(await page.evaluate(() => localStorage.getItem("undroid:untrusted-data"))).toBeNull();
});

test("a trusted restore that fails keeps the untrusted mark", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(600_000);
	await page.goto("/?idle=1");
	expect((await status(page)).phase).toBe("idle");
	await page.evaluate(async () => {
		const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("undroid-checkpoints", { create: true });
		const writable = await (await dir.getFileHandle("broken.undroid-checkpoint", { create: true })).createWritable();
		await writable.write("not a checkpoint");
		await writable.close();
		localStorage.setItem("undroid:untrusted-data", JSON.stringify(["opfs"]));
		localStorage.setItem("undroid:pending:opfs", JSON.stringify({ kind: "restore", backend: "opfs", name: "broken", untrusted: false }));
	});
	await page.goto("/");
	await expect.poll(async () => (await status(page)).phase, { timeout: 120_000 }).toBe("error");
	expect(await page.evaluate(() => localStorage.getItem("undroid:untrusted-data"))).toBe(JSON.stringify(["opfs"]));
});

readyTest("a second tab cannot reboot", async ({ page, context }) => {
	test.setTimeout(600_000);
	const second = await context.newPage();
	await second.goto("/");
	await expect.poll(async () => (await status(second)).phase, { timeout: 60_000 }).toBe("locked");
	for (const [name, args] of /** @type {const} */ ([["reboot", {}], ["factory_reset", { confirm: "erase" }]])) {
		expect(await second.evaluate(([n, a]) => /** @type {any} */ (window).undroid.call(n, a).then(() => "resolved", (e) => String(e.message)), [name, args])).toMatch(
			/^LOCKED/,
		);
	}
	await second.close();
	expect((await status(page)).phase).toBe("ready");
	expect((await shell(page, { cmd: "true" })).exitCode).toBe(0);
});

const testApk = process.env.UNDROID_TEST_APK;
const apkTest = testApk ? readyTest : test.skip;

apkTest("install an APK from an upload, launch it, uninstall it", async ({ page }) => {
	test.setTimeout(900_000);
	const name = testApk.split("/").pop();
	const installUpload = async () => {
		await page.setInputFiles("#agent-upload", testApk);
		const staged = await call(page, "uploads");
		const upload = staged.find((u) => u.name === name);
		expect(upload).toBeTruthy();
		const { jobId } = await call(page, "install_apk", { uploadId: upload.uploadId });
		const done = await waitJob(page, jobId);
		expect(done.state, JSON.stringify(done.error)).toBe("done");
		expect((await call(page, "uploads")).some((u) => u.uploadId === upload.uploadId)).toBe(false);
		return done.result;
	};
	const first = await installUpload();
	expect(first.ok).toBe(true);
	expect(first.pkg).toMatch(/^[A-Za-z0-9_.]+$/);
	expect((await call(page, "launch", { pkg: first.pkg })).component).toContain(`${first.pkg}/`);

	const installedLines = async () => ((await page.locator("#log").textContent()) ?? "").split("\n").filter((l) => l.includes(`apk: Installed ${name}`)).length;
	const before = await installedLines();
	await page.setInputFiles("#apk-file", testApk);
	await expect.poll(installedLines, { timeout: 120_000 }).toBe(before + 1);
	await expect(page.locator("#apk-status")).toHaveText(`Installed ${name}`);
	// Both inputs use the same install queue. Wait for any duplicate picker install to finish.
	expect((await installUpload()).pkg).toBe(first.pkg);
	expect(await installedLines()).toBe(before + 2);

	expect((await call(page, "uninstall", { pkg: first.pkg })).ok).toBe(true);
	expect((await shell(page, { cmd: `pm path ${first.pkg}` })).exitCode).not.toBe(0);
});

const callError = (page, name, args = {}) =>
	page.evaluate(
		([n, a]) => /** @type {any} */ (window).undroid.call(n, a).then(() => "resolved", (e) => String(e.message)),
		/** @type {const} */ ([name, args]),
	);

async function saveCheckpoint(page, args) {
	const { jobId } = await call(page, "checkpoint_save", args);
	const done = await waitJob(page, jobId);
	expect(done.state, JSON.stringify(done.error)).toBe("done");
	return done.result;
}

async function saveToFile(page, name) {
	const downloading = page.waitForEvent("download", { timeout: 600_000 });
	await saveCheckpoint(page, { name, to: "file" });
	const download = await downloading;
	const path = test.info().outputPath(download.suggestedFilename());
	await download.saveAs(path);
	return path;
}

async function staged(page, path) {
	await page.setInputFiles("#agent-upload", path);
	const name = path.split("/").pop();
	const upload = (await call(page, "uploads")).find((u) => u.name === name);
	expect(upload).toBeTruthy();
	return upload.uploadId;
}

async function restoredBy(page, args) {
	const loaded = page.waitForEvent("load", { timeout: 120_000 });
	const r = await call(page, "checkpoint_restore", { confirm: "replace", ...args });
	expect(r.reloading).toBe(true);
	await loaded;
	await waitReady(page);
	return r;
}

const exists = async (page, path) => (await shell(page, { cmd: `ls '${path}'` })).exitCode === 0;

async function withUnmountableDisk(from, to) {
	const file = readFileSync(from);
	const { meta, imageOffset } = await readHeader(new Blob([file]));
	const raw = gunzipSync(file.subarray(imageOffset));
	const firstData = 24 + 8 * raw.readUInt32LE(20);
	raw.writeUInt32LE(0, firstData + 1024 + 40);
	const gz = gzipSync(raw);
	writeFileSync(to, Buffer.concat([encodeHeader({ ...meta, imageBytes: gz.length }), gz]));
	return to;
}

test("checkpoint save, change, restore brings the data back", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(1_200_000);
	const errors = watchErrors(page);
	await page.goto("/");
	await waitReady(page);
	expect((await shell(page, { cmd: "echo a > /data/local/tmp/undroid-a" })).exitCode).toBe(0);
	const saved = await saveCheckpoint(page, { name: "one" });
	expect(saved).toMatchObject({ name: "one", to: "browser" });
	expect(saved.bytes).toBeGreaterThan(0);
	expect((await shell(page, { cmd: "rm /data/local/tmp/undroid-a && echo b > /data/local/tmp/undroid-b" })).exitCode).toBe(0);
	expect(await callError(page, "checkpoint_restore", { name: "one" })).toMatch(/^NEEDS_CONFIRM/);
	const r = await restoredBy(page, { name: "one" });
	expect(r.name).toBe("one");
	expect(r.warning).toBeUndefined();
	expect(await exists(page, "/data/local/tmp/undroid-a")).toBe(true);
	expect(await exists(page, "/data/local/tmp/undroid-b")).toBe(false);
	expect(await page.evaluate(() => localStorage.getItem("undroid:pending:opfs"))).toBeNull();
	expect(errors).toEqual([]);
});

test("checkpoint download and upload restore round-trip", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(1_200_000);
	await page.goto("/");
	await waitReady(page);
	expect((await shell(page, { cmd: "echo a > /data/local/tmp/undroid-a" })).exitCode).toBe(0);
	await saveCheckpoint(page, { name: "one" });
	expect((await shell(page, { cmd: "rm /data/local/tmp/undroid-a" })).exitCode).toBe(0);
	const downloading = page.waitForEvent("download");
	const { fileName } = await call(page, "checkpoint_download", { name: "one" });
	const download = await downloading;
	expect(download.suggestedFilename()).toBe(fileName);
	const path = test.info().outputPath(fileName);
	await download.saveAs(path);
	await restoredBy(page, { uploadId: await staged(page, path) });
	expect(await exists(page, "/data/local/tmp/undroid-a")).toBe(true);
	const { checkpoints } = await call(page, "checkpoint_list");
	expect(checkpoints.map((c) => [c.name, c.untrusted]).sort()).toEqual([
		["one", false],
		["one-2", true],
	]);
	expect(await page.evaluate(() => localStorage.getItem("undroid:untrusted-data"))).toBeNull();
});

test("an uploaded non-checkpoint or cut-short checkpoint is refused without reloading", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(1_200_000);
	const { readFileSync, writeFileSync } = await import("node:fs");
	await page.goto("/");
	await waitReady(page);
	const path = await saveToFile(page, "one");
	const text = test.info().outputPath("notes.txt");
	writeFileSync(text, "not a checkpoint\n");
	const whole = readFileSync(path);
	const short = test.info().outputPath("short.undroid-checkpoint");
	writeFileSync(short, whole.subarray(0, whole.length - 100));
	await page.evaluate(() => {
		/** @type {any} */ (window).undroidSameLoad = true;
	});
	for (const file of [text, short]) {
		expect(await callError(page, "checkpoint_restore", { uploadId: await staged(page, file), confirm: "replace" }), file).toMatch(/^BAD_ARGS/);
	}
	expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("undroid:pending:")))).toEqual([]);
	expect(await page.evaluate(() => /** @type {any} */ (window).undroidSameLoad)).toBe(true);
	expect((await status(page)).phase).toBe("ready");
	expect((await call(page, "checkpoint_list")).checkpoints).toEqual([]);
});

test("a restored upload loses its WebView, also when restored again by name", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(1_800_000);
	const errors = watchErrors(page);
	await page.goto("/");
	await waitReady(page);
	const dir = "/data/app/~~x==/com.android.webview-y==";
	const trusted = "/data/misc/undroid-webview.path";
	const plant = async () =>
		expect((await shell(page, { cmd: `mkdir -p '${dir}' && echo x > '${dir}/base.apk' && echo '${dir}/base.apk' > ${trusted} && sync` })).exitCode).toBe(0);
	await plant();
	const path = await saveToFile(page, "wv");
	await restoredBy(page, { uploadId: await staged(page, path) });
	expect(await exists(page, dir)).toBe(false);
	expect(await exists(page, trusted)).toBe(false);
	expect(await page.evaluate(() => localStorage.getItem("undroid:untrusted-data"))).toBeNull();
	const { checkpoints } = await call(page, "checkpoint_list");
	expect(checkpoints.map((c) => [c.name, c.untrusted])).toEqual([["wv", true]]);
	await plant();
	await restoredBy(page, { name: "wv" });
	expect(await exists(page, dir)).toBe(false);
	expect(await exists(page, trusted)).toBe(false);
	expect(await page.evaluate(() => localStorage.getItem("undroid:untrusted-data"))).toBeNull();
	expect(errors).toEqual([]);
});

const saveButton = "#cp-save button[type=submit]";
const cpItem = (page, name) => page.locator("#cp-list li", { hasText: name });

async function typeName(page, name) {
	await page.getByRole("link", { name: "Checkpoints" }).click();
	const field = page.locator("#cp-name");
	await field.click();
	await field.fill("");
	await page.keyboard.type(name);
}

async function confirmReloads(page, click) {
	const loaded = page.waitForEvent("load", { timeout: 120_000 });
	await click();
	await expect(page.locator("#confirm-dialog")).toBeVisible();
	await page.click("#confirm-ok");
	await loaded;
	return waitReady(page);
}

test("the panel shows Device and Checkpoints without booting", async ({ page }) => {
	const errors = watchErrors(page);
	await page.goto("/?idle=1");
	for (const selector of ["#dev-restart", "#dev-reboot", "#dev-reset", saveButton]) await expect(page.locator(selector), selector).toBeDisabled();
	await expect(page.locator("#cp-list")).toHaveText("No checkpoints in this browser yet.");
	expect(errors).toEqual([]);
});

readyTest("typing a checkpoint name types into the field, not into Android", async ({ page }) => {
	test.setTimeout(600_000);
	const servedView = async () => (await shell(page, { cmd: "dumpsys input_method | grep -o 'mServedView=[^ }]*' | head -1" })).stdout;
	await expect.poll(servedView, { timeout: 60_000 }).not.toBe("");
	const before = await servedView();
	const events = "/data/local/tmp/undroid-ev";
	await shell(page, { cmd: `rm -f ${events}; setsid sh -c 'timeout 8 getevent -q > ${events} 2>&1' > /dev/null 2>&1 < /dev/null & sleep 1` });
	await typeName(page, "page one");
	await expect(page.locator("#cp-name")).toHaveValue("page one");
	await page.waitForTimeout(8000);
	expect((await shell(page, { cmd: `cat ${events}` })).stdout).toBe("");
	expect(await servedView()).toBe(before);
});

readyTest("clicking the phone after the name field sends typing to Android", async ({ page }) => {
	test.setTimeout(600_000);
	const events = "/data/local/tmp/undroid-ev";
	await shell(page, { cmd: `rm -f ${events}; setsid sh -c 'timeout 8 getevent -q > ${events} 2>&1' > /dev/null 2>&1 < /dev/null & sleep 1` });
	await typeName(page, "x");
	await page.click("#screen-box", { position: { x: 10, y: 10 } });
	await page.keyboard.type("ab");
	await expect(page.locator("#cp-name")).toHaveValue("x");
	await page.waitForTimeout(8000);
	expect((await shell(page, { cmd: `grep -c ' 0001 001e ' ${events}` })).stdout.trim()).not.toBe("0");
});

test("save from the page, then download, restore and delete from the list", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(1_200_000);
	const errors = watchErrors(page);
	await page.goto("/");
	await waitReady(page);
	await typeName(page, "page one");
	await page.click(saveButton);
	await expect(cpItem(page, "page one")).toBeVisible({ timeout: 600_000 });
	const downloading = page.waitForEvent("download");
	await cpItem(page, "page one").locator("[data-cp-action=download]").click();
	expect((await downloading).suggestedFilename()).toMatch(/^undroid-page-one-\d{4}-\d{2}-\d{2}\.undroid-checkpoint$/);
	await cpItem(page, "page one").locator("[data-cp-action=restore]").click();
	await expect(page.locator("#confirm-dialog")).toBeVisible();
	await page.click("#confirm-dialog button[value=cancel]");
	await expect(page.locator("#confirm-dialog")).toBeHidden();
	expect((await status(page)).phase).toBe("ready");
	await confirmReloads(page, () => cpItem(page, "page one").locator("[data-cp-action=restore]").click());
	await cpItem(page, "page one").locator("[data-cp-action=delete]").click();
	await page.click("#confirm-ok");
	await expect(page.locator("#cp-list")).toHaveText("No checkpoints in this browser yet.");
	expect(errors).toEqual([]);
});

test("restore from a file on the page", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(1_200_000);
	await page.goto("/");
	await waitReady(page);
	expect((await shell(page, { cmd: "echo a > /data/local/tmp/undroid-a" })).exitCode).toBe(0);
	await typeName(page, "file one");
	await page.selectOption("#cp-to", "file");
	const downloading = page.waitForEvent("download", { timeout: 600_000 });
	await page.click(saveButton);
	const path = await (await downloading).path();
	expect((await shell(page, { cmd: "rm /data/local/tmp/undroid-a" })).exitCode).toBe(0);
	await confirmReloads(page, () => page.setInputFiles("#cp-upload", path));
	expect(await exists(page, "/data/local/tmp/undroid-a")).toBe(true);
});

test("factory reset from the page asks first", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	await page.goto("/");
	await waitReady(page);
	const marker = "/data/local/tmp/undroid-marker";
	expect((await shell(page, { cmd: `echo x > ${marker}` })).exitCode).toBe(0);
	await page.click("#dev-reset");
	await expect(page.locator("#confirm-dialog")).toBeVisible();
	await page.click("#confirm-dialog button[value=cancel]");
	expect((await status(page)).phase).toBe("ready");
	expect(await exists(page, marker)).toBe(true);
	await confirmReloads(page, () => page.click("#dev-reset"));
	expect(await exists(page, marker)).toBe(false);
});

test("restart Android from the page shows the boot screen and comes back", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	await page.goto("/");
	const before = await waitReady(page);
	await expect(page.locator("#boot")).toBeHidden({ timeout: 10_000 });
	await page.click("#dev-restart");
	await expect(page.locator("#boot")).toBeVisible({ timeout: 30_000 });
	await expect(page.locator("#dev-restart")).toBeDisabled();
	await expect(page.locator("#agent-last")).toHaveText("restart_android · running");
	const after = await waitReady(page);
	expect(after.bootId).not.toBe(before.bootId);
	await expect(page.locator("#boot")).toBeHidden({ timeout: 10_000 });
});

test("Reboot from the page reloads and keeps the data", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(900_000);
	await page.goto("/");
	const before = await waitReady(page);
	expect((await shell(page, { cmd: "echo kept > /data/local/tmp/undroid-keep" })).exitCode).toBe(0);
	const loaded = page.waitForEvent("load", { timeout: 120_000 });
	await page.click("#dev-reboot");
	await loaded;
	const after = await waitReady(page);
	expect(after.bootId).not.toBe(before.bootId);
	expect(await exists(page, "/data/local/tmp/undroid-keep")).toBe(true);
});
