// SPDX-License-Identifier: MIT
import { test, expect, chromium } from "@playwright/test";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOOT_READY_MS, bootReady, camera2Shutter, openCamera2, pushFile, shellOk } from "./guest.mjs";
import { fakeWebcamY4m, testCardPng, webcamLaunchArgs } from "./camera-card.mjs";

const images = ["kernel.wasm", "base.cpio", "system.img", "vendor.img"];
const haveImages = images.every((f) => existsSync(new URL(`../../run/${f}`, import.meta.url)));
const BUILT_CAMCHECK = new URL("../../.build/camera/tools/camcheck", import.meta.url);
const camcheck = existsSync(BUILT_CAMCHECK) ? BUILT_CAMCHECK : new URL("../../run/camcheck", import.meta.url);
const NO_CAMCHECK = "needs .build/camera/tools/camcheck (docker/camera/build.sh) or run/camcheck (pnpm run fetch-images)";
const WEBCAM_Y4M = join(tmpdir(), "undroid-fake-webcam.y4m");
fakeWebcamY4m(WEBCAM_Y4M);
const GUEST_CAMCHECK = "/data/local/tmp/camcheck";
const GBM_LOCK_ERROR = "GRALLOC-GBM: Can not lock buffer, invalid format: 0x23";
const MESA_LIBDRM_HANDLES = "Using gralloc header from libdrm/android/gralloc_handle.h";
const MESA_FALLBACK = "Using fallback gralloc implementation";

const pidsLogging = (log, text) =>
	new Set(log.split("\n").filter((line) => line.includes(text)).map((line) => line.trim().split(/\s+/)[2]));

const planesOf = (line) =>
	Object.fromEntries([...line.matchAll(/\[p(\d+) px=(\d+) row=(\d+) off=(-?\d+)\]/g)].map(([, i, px, row, off]) => [
		`p${i}`,
		{ px: Number(px), row: Number(row), off: Number(off) },
	]));

const chromaPlanar = (line) => {
	const { p1, p2 } = planesOf(line);
	return line.includes("| planes=3 ") && p1?.px === 1 && p2?.px === 1 && p1.off !== p2.off;
};

test("gralloc locks YCbCr_420_888, and YV12 as one buffer", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.skip(!existsSync(camcheck), NO_CAMCHECK);
	test.setTimeout(600_000);
	await bootReady(page);
	await pushFile(page, camcheck, GUEST_CAMCHECK);
	const report = await shellOk(page, `${GUEST_CAMCHECK} gralloc`, 300);
	const yuv = report.split("\n").filter((line) => line.includes(" fmt=0x23 "));
	expect(yuv.length, report).toBeGreaterThan(0);
	expect.soft(yuv.filter((line) => !chromaPlanar(line))).toEqual([]);
	const yv12 = report.split("\n").filter((line) => line.includes(" fmt=0x32315659 "));
	expect(yv12.length, report).toBeGreaterThan(0);
	expect.soft(yv12.filter((line) => !/ \| planes=3 .* \| lock r=0$/.test(line))).toEqual([]);
	expect(await shellOk(page, `logcat -d | grep -F '${GBM_LOCK_ERROR}' || true`)).toBe("");
});

test("Mesa reads gralloc handles with its fallback reader, which imports one fd per plane", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.setTimeout(600_000);
	await bootReady(page);
	const log = await shellOk(page, "logcat -d -s MESA:*");
	expect(pidsLogging(log, MESA_FALLBACK).size, log).toBeGreaterThan(0);
	expect(pidsLogging(log, MESA_LIBDRM_HANDLES).size, log).toBe(0);
});

const clamp = (n) => Math.min(255, Math.max(0, n));

const colourOf = ({ y, u, v }) => {
	const luma = 1.164 * (y - 16);
	const high = [luma + 1.596 * (v - 128), luma - 0.813 * (v - 128) - 0.392 * (u - 128), luma + 2.017 * (u - 128)].map((c) => clamp(c) > 128);
	const names = { "1,0,0": "red", "0,1,0": "green", "0,0,1": "blue", "1,1,1": "white" };
	return names[high.map(Number).join(",")] ?? "other";
};

const pixelsOf = (report) =>
	[...report.matchAll(/^PIX (\d+),(\d+) Y=(\d+) U=(\d+) V=(\d+)$/gm)].map(([, x, y, Y, U, V]) => ({ x: +x, y: +y, y_: +Y, u: +U, v: +V }));

const STATUS_LIMIT_MS = 15_000;
const LATE = Symbol("late");

const pageLog = (page) =>
	page.locator("#log").textContent({ timeout: 5000 }).then((text) => (text ?? "").slice(-4000), () => "(page log unreadable)");

async function cameraOf(page) {
	let timer;
	const late = new Promise((resolve) => (timer = setTimeout(() => resolve(LATE), STATUS_LIMIT_MS)));
	const camera = await Promise.race([page.evaluate(async () => (await /** @type {any} */ (window).undroid.status()).camera), late]).finally(() =>
		clearTimeout(timer),
	);
	if (camera === LATE) throw new Error(`status() did not answer within ${STATUS_LIMIT_MS / 1000} s; page log:\n${await pageLog(page)}`);
	return camera;
}

const cameraState = async (page) => (await cameraOf(page)).state;

test("kwcam carries the page's Image to the guest", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.skip(!existsSync(camcheck), NO_CAMCHECK);
	test.setTimeout(600_000);
	await bootReady(page);
	await pushFile(page, camcheck, GUEST_CAMCHECK);
	await page.setInputFiles("#agent-upload", { name: "card.png", mimeType: "image/png", buffer: testCardPng(720, 1280) });
	const staged = await page.evaluate(() => /** @type {any} */ (window).undroid.uploads());
	expect(staged.map((f) => f.name)).toContain("card.png");
	const uploadId = staged.find((f) => f.name === "card.png").uploadId;
	const picked = await page.evaluate((id) => /** @type {any} */ (window).undroid.camera_source({ source: "image", uploadId: id }), uploadId);
	expect(picked.source).toBe("image");

	expect(await shellOk(page, "ls -l /dev/video0")).toContain("system camera");
	expect(await cameraState(page)).toBe("idle");

	const run = shellOk(page, `${GUEST_CAMCHECK} v4l2 NV12 640 480 30`, 120);
	let finished = false;
	void run.finally(() => (finished = true)).catch(() => {});
	let streamed = false;
	while (!finished) {
		streamed ||= (await cameraState(page)) === "streaming";
		await page.waitForTimeout(100);
	}
	const report = await run;
	expect(streamed, report).toBe(true);
	await expect.poll(() => cameraState(page), { timeout: 5000 }).toBe("idle");

	const fps = Number(/^V4L2 640x480 first=\d+ fps=([\d.]+)$/m.exec(report)?.[1]);
	expect(fps, report).toBeGreaterThanOrEqual(25);
	const ts = /^TSFLAGS (\w+)$/m.exec(report)?.[1];
	console.log(`TSFLAGS ${ts}`);
	test.info().annotations.push({ type: "TSFLAGS", description: String(ts) });
	const quadrants = pixelsOf(report).map((p) => colourOf({ y: p.y_, u: p.u, v: p.v }));
	expect(quadrants, report).toEqual(["green", "white", "red", "blue"]);
});

test("webcam frames reach the guest", async ({ baseURL }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.skip(!existsSync(camcheck), NO_CAMCHECK);
	test.setTimeout(600_000);
	const browser = await chromium.launch({ args: webcamLaunchArgs(WEBCAM_Y4M) });
	try {
		const page = await (await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } })).newPage();
		await bootReady(page);
		await pushFile(page, camcheck, GUEST_CAMCHECK);
		await page.setInputFiles("#agent-upload", { name: "card.png", mimeType: "image/png", buffer: testCardPng(720, 1280) });
		const staged = await page.evaluate(() => /** @type {any} */ (window).undroid.uploads());
		const uploadId = staged.find((f) => f.name === "card.png").uploadId;
		await page.evaluate((id) => /** @type {any} */ (window).undroid.camera_source({ source: "image", uploadId: id }), uploadId);

		const run = shellOk(page, `${GUEST_CAMCHECK} v4l2 NV12 640 480 120`, 120);
		let finished = false;
		void run.finally(() => (finished = true)).catch(() => {});
		await page.evaluate(() => /** @type {any} */ (window).undroid.camera_source({ source: "webcam" }));
		const seen = [];
		while (!finished) {
			const camera = await cameraOf(page);
			seen.push(`${camera.source}:${camera.state}`);
			await page.waitForTimeout(100);
		}
		const report = await run;
		const firstStreaming = seen.indexOf("webcam:streaming");
		expect(firstStreaming, seen.join(" ")).toBeGreaterThanOrEqual(0);
		const during = seen.slice(firstStreaming);
		while (during.at(-1) === "webcam:idle") during.pop();
		expect(new Set(during), seen.join(" ")).toEqual(new Set(["webcam:streaming"]));
		const colours = /^UNIFORM_COLORS(.*)$/m.exec(report)?.[1] ?? "";
		console.log(`UNIFORM_COLORS${colours}`);
		expect(colours.split(" "), report).toEqual(expect.arrayContaining(["magenta", "cyan"]));
		await expect.poll(() => cameraState(page), { timeout: 5000 }).toBe("idle");
	} finally {
		await browser.close();
	}
});

const STREAM_SIZES = ["1280x720", "960x720", "640x480", "640x360", "320x240"];
const JPEG_SIZES = ["1280x720", "960x720", "640x480", "320x240"];
const NDK_FORMATS = { private: "0x22", yuv420888: "0x23", jpeg: "0x100" };

const EXPECTED_CAMERAS = ["CAMERA 0 facing=back level=0 orientation=90", "CAMERA 1 facing=front level=0 orientation=270"];
const GUEST_PROVIDER = "/vendor/bin/hw/android.hardware.camera.provider-service.undroid";
const CAMERA_LOG = "camera-provider-undroid|undroid-camera|CameraProviderManager|CameraService|ICameraProvider|ACameraManager";

const streamsOf = (id) =>
	[
		...STREAM_SIZES.flatMap((size) => [NDK_FORMATS.private, NDK_FORMATS.yuv420888].map((fmt) => `STREAM ${id} fmt=${fmt} ${size}`)),
		...JPEG_SIZES.map((size) => `STREAM ${id} fmt=${NDK_FORMATS.jpeg} ${size}`),
	].sort();

const cameraServerState = async (page) =>
	[
		await shellOk(page, "ls -l /dev/video0 2>&1; dumpsys media.camera 2>&1 | head -40; true"),
		await shellOk(page, `logcat -d -b all | grep -E '${CAMERA_LOG}' | tail -100; true`),
	].join("\n");

test("cameraserver lists two cameras", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.skip(!existsSync(camcheck), NO_CAMCHECK);
	test.setTimeout(600_000);
	await bootReady(page);
	expect(
		await shellOk(page, `ls ${GUEST_PROVIDER} 2>&1; true`),
		`the booted vendor.img has no camera provider; is ${test.info().project.use.baseURL} served from this worktree's run/?`,
	).toBe(`${GUEST_PROVIDER}\n`);
	expect(await shellOk(page, "getprop init.svc.vendor.camera-provider-undroid"), "init state of the camera provider").toBe("running\n");
	const features = (await shellOk(page, "pm list features")).split("\n").map((line) => line.trim());
	for (const feature of ["android.hardware.camera.front", "android.hardware.camera.autofocus", "android.hardware.camera.any"])
		expect.soft(features, features.join("\n")).toContain(`feature:${feature}`);
	await pushFile(page, camcheck, GUEST_CAMCHECK);
	const report = await shellOk(page, `${GUEST_CAMCHECK} list`, 120);
	const lines = report.split("\n");
	const cameras = lines.filter((line) => line.startsWith("CAMERA "));
	const listed = cameras.join("\n") === EXPECTED_CAMERAS.join("\n");
	expect(cameras, listed ? report : `${report}\n${await cameraServerState(page)}`).toEqual(EXPECTED_CAMERAS);
	for (const id of ["0", "1"]) expect(lines.filter((line) => line.startsWith(`STREAM ${id} `)).sort(), report).toEqual(streamsOf(id));
});

const CAPTURE_LOG = "undroid-camera|Camera3-|CameraDeviceClient|CameraService|ACameraDevice|AImageReader";
const MARKER_TOLERANCE = 0.03;
const MARKER_16_9 = { u: 0.5, v: 0.35 };
const MARKER_4_3 = { u: 0.5, v: (0.35 - 0.125) / 0.75 };
const QUIET_CPUS = 0.5;
const QUIET_TIMEOUT_MS = 180_000;

const cpuTimes = (line) => {
	const [user, nice, system, idle, iowait, irq, softirq, steal] = line.trim().split(/\s+/).slice(1, 9).map(Number);
	return { idle: idle + iowait, total: user + nice + system + idle + iowait + irq + softirq + steal };
};

const busyCpus = async (page) => {
	const [first, second, ...cores] = (await shellOk(page, "grep '^cpu ' /proc/stat; sleep 2; grep '^cpu' /proc/stat")).trim().split("\n");
	const before = cpuTimes(first);
	const after = cpuTimes(second);
	return cores.length * (1 - (after.idle - before.idle) / (after.total - before.total));
};

const settle = (page) =>
	expect.poll(() => busyCpus(page), { message: "guest CPU quiet after boot", timeout: QUIET_TIMEOUT_MS }).toBeLessThan(QUIET_CPUS);

const camcheckOn = (page) => (args) =>
	shellOk(page, `${GUEST_CAMCHECK} ${args}`, 240).catch(async (error) => {
		const log = await shellOk(page, `logcat -d -b all | grep -E '${CAPTURE_LOG}' | tail -120; true`);
		throw new Error(`${error.message}\n${log}`);
	});

const showTestCard = async (page) => {
	await page.setInputFiles("#agent-upload", { name: "card.png", mimeType: "image/png", buffer: testCardPng(720, 1280) });
	const staged = await page.evaluate(() => /** @type {any} */ (window).undroid.uploads());
	const uploadId = staged.find((f) => f.name === "card.png").uploadId;
	const picked = await page.evaluate((id) => /** @type {any} */ (window).undroid.camera_source({ source: "image", uploadId: id }), uploadId);
	expect(picked.source).toBe("image");
};

const phasesOf = (report) =>
	report
		.split(/^(?=PHASE )/m)
		.filter((part) => part.startsWith("PHASE "))
		.map((part) => ({
			size: /^PHASE \d+ (\d+x\d+)$/m.exec(part)?.[1],
			frames: (part.match(/^FRAME \d+ ts=\d+$/gm) ?? []).length,
			fps: Number(/^FPS ([\d.]+)$/m.exec(part)?.[1]),
			first: Number(/^FIRST (\d+)$/m.exec(part)?.[1]),
			upright: /^UPRIGHT (.+)$/m.exec(part)?.[1],
			gpuUpright: /^PRIVATE_UPRIGHT (.+)$/m.exec(part)?.[1],
			marker: /^MARKER ([\d.]+) ([\d.]+)$/m.exec(part)?.slice(1).map(Number),
		}));

const expectMarker = (phase, want, report) => {
	expect(phase.marker, report).toHaveLength(2);
	expect(Math.abs(phase.marker[0] - want.u), report).toBeLessThanOrEqual(MARKER_TOLERANCE);
	expect(Math.abs(phase.marker[1] - want.v), report).toBeLessThanOrEqual(MARKER_TOLERANCE);
};

test("capture: frames upright on both cameras", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.skip(!existsSync(camcheck), NO_CAMCHECK);
	test.setTimeout(BOOT_READY_MS + QUIET_TIMEOUT_MS + 300_000);
	await bootReady(page);
	await pushFile(page, camcheck, GUEST_CAMCHECK);
	await showTestCard(page);
	await settle(page);
	const camcheckRun = camcheckOn(page);

	expect(await camcheckRun("eglself")).toContain("EGLSELF red green blue white");

	for (const id of ["0", "1"]) {
		const report = await camcheckRun(`capture ${id} 640x480 --frames 60 --private --pause 3000`);
		const phases = phasesOf(report);
		console.log(`camera ${id} fps ${phases.map((p) => p.fps).join(" ")}`);
		expect(phases.map((p) => p.size), report).toEqual(["640x480", "640x480"]);
		for (const phase of phases) {
			expect(phase.frames, report).toBe(60);
			expect(phase.upright, report).toBe("red green blue white");
			expect(phase.gpuUpright, report).toBe("red green blue white");
			expect(phase.first, report).toBeLessThan(1000);
			expectMarker(phase, MARKER_4_3, report);
		}
	}

	const report = await camcheckRun("capture 0 640x480 --frames 30 --reconfigure 640x360");
	const [before, after] = phasesOf(report);
	expect([before?.size, after?.size], report).toEqual(["640x480", "640x360"]);
	expect([before.frames, after.frames], report).toEqual([30, 30]);
	expectMarker(before, MARKER_4_3, report);
	expectMarker(after, MARKER_16_9, report);
});

const EXIF_ORIENTATION = { 0: "6", 1: "8" };
const JPEG_MS_LIMIT = 1000;
const STREAMING_TIMEOUT_MS = 60_000;
const IDLE_AFTER_KILL_MS = 5000;
const GUEST_PID = "/data/local/tmp/cc.pid";

const DETACH_POLLS = 50;

const startDetachedCamcheck = (page, args) =>
	shellOk(
		page,
		`setsid nohup ${GUEST_CAMCHECK} ${args} >/dev/null 2>&1 & echo $! > ${GUEST_PID}; ` +
			`for i in $(seq ${DETACH_POLLS}); do [ "$(cat /proc/$!/comm)" = camcheck ] && exit 0; sleep 0.1; done; exit 1`,
	);

const stillOf = (report) => {
	const [, size, bytes, orientation, ms] = /^JPEG (\d+x\d+) bytes=(\d+) exifOrientation=(\d+) ms=(\d+)$/m.exec(report) ?? [];
	return { size, bytes: Number(bytes), orientation, ms: Number(ms), upright: /^JPEG_UPRIGHT (.+)$/m.exec(report)?.[1] };
};

test("jpeg: stills with EXIF from both cameras", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.skip(!existsSync(camcheck), NO_CAMCHECK);
	test.setTimeout(BOOT_READY_MS + QUIET_TIMEOUT_MS + 600_000);
	await bootReady(page);
	await pushFile(page, camcheck, GUEST_CAMCHECK);
	await showTestCard(page);
	await settle(page);
	const camcheckRun = camcheckOn(page);
	const measured = [];
	for (const id of ["0", "1"])
		for (const size of JPEG_SIZES) {
			const report = await camcheckRun(`capture ${id} 640x480 --frames 5 --jpeg ${size}`);
			const still = stillOf(report);
			measured.push(`camera ${id} ${size}: ${still.ms} ms, ${still.bytes} bytes`);
			expect(still.size, report).toBe(size);
			expect(still.bytes, report).toBeGreaterThan(0);
			expect(still.orientation, report).toBe(EXIF_ORIENTATION[id]);
			expect(still.upright, report).toBe("red green blue white");
			if (size === "1280x720") expect(still.ms, report).toBeLessThan(JPEG_MS_LIMIT);
		}
	console.log(measured.join("\n"));
	test.info().annotations.push({ type: "JPEG", description: measured.join("; ") });
});

test("robustness: fast reopening and rejected configurations", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.skip(!existsSync(camcheck), NO_CAMCHECK);
	test.setTimeout(BOOT_READY_MS + 300_000);
	await bootReady(page);
	await pushFile(page, camcheck, GUEST_CAMCHECK);
	await showTestCard(page);
	const camcheckRun = camcheckOn(page);
	expect(await camcheckRun("cycle 5")).toContain("CYCLE ok 5");
	const report = await camcheckRun("badconfig");
	const cases = Object.fromEntries([...report.matchAll(/^BADCONFIG (\S+) query=-?\d+ rejected=(\S+)$/gm)].map(([, name, rejected]) => [name, rejected]));
	expect(cases, report).toEqual({ "four-yuv": "1", "two-blob": "1" });
	expect(report).toMatch(/^AFTER ok$/m);
});

test("robustness: a killed client releases the camera", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.skip(!existsSync(camcheck), NO_CAMCHECK);
	test.setTimeout(BOOT_READY_MS + QUIET_TIMEOUT_MS + 300_000);
	await bootReady(page);
	await pushFile(page, camcheck, GUEST_CAMCHECK);
	await showTestCard(page);
	await settle(page);
	await startDetachedCamcheck(page, "capture 0 640x480 --frames 100000");
	await expect.poll(() => cameraState(page), { timeout: STREAMING_TIMEOUT_MS }).toBe("streaming");
	await shellOk(page, `kill -9 $(cat ${GUEST_PID})`);
	await expect.poll(() => cameraState(page), { timeout: IDLE_AFTER_KILL_MS }).toBe("idle");
	const report = await camcheckOn(page)("capture 0 640x480 --frames 10");
	expect(phasesOf(report).map((p) => p.frames), report).toEqual([10]);
});

const HOME_BACK_MS = 120_000;

const homeResumed = async (page) =>
	(await shellOk(page, "dumpsys activity activities | grep -m1 topResumedActivity || true")).includes("com.android.launcher3/");

const waitJob = async (page, jobId) => {
	for (;;) {
		const job = await page.evaluate((id) => /** @type {any} */ (window).undroid.job({ jobId: id, waitS: 25 }), jobId);
		if (job.state !== "running") return job;
	}
};

test("robustness: capture works after restart_android while an app streams", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.skip(!existsSync(camcheck), NO_CAMCHECK);
	test.setTimeout(BOOT_READY_MS + QUIET_TIMEOUT_MS + 900_000);
	await bootReady(page);
	await pushFile(page, camcheck, GUEST_CAMCHECK);
	await showTestCard(page);
	await settle(page);
	await openCamera2(page);
	const { jobId } = await page.evaluate(() => /** @type {any} */ (window).undroid.restart_android());
	const done = await waitJob(page, jobId);
	expect(done.state, JSON.stringify(done.error)).toBe("done");
	await expect.poll(() => homeResumed(page), { message: "the home screen is back after the restart", timeout: HOME_BACK_MS }).toBe(true);
	const report = await camcheckOn(page)("capture 0 640x480 --frames 10");
	expect(phasesOf(report).map((p) => p.frames), report).toEqual([10]);
});

const NEW_MEDIA_TIMEOUT_MS = 60_000;
const VIDEO_PREVIEW_TIMEOUT_MS = 60_000;
const RECORDING_TIMEOUT_MS = 60_000;
const MIN_VIDEO_SAMPLES = 30;
const MIN_VIDEO_SPAN_US = 3_000_000;
const RECORDING_SPAN_MARGIN_MS = 500;

const mediaPaths = async (page, kind) =>
	[...(await shellOk(page, `content query --uri content://media/external/${kind}/media --projection _data`)).matchAll(/_data=(\S+)/g)].map(([, path]) => path);

const recordedVideoFrames = async (page) =>
	Number(/frames encoded : (\d+)/.exec(await shellOk(page, "dumpsys media.player | grep -A2 'Video track' || true"))?.[1] ?? 0);

const newMedia = async (page, kind, before) => {
	let added = [];
	await expect
		.poll(async () => (added = (await mediaPaths(page, kind)).filter((path) => !before.includes(path))).length, {
			message: `a new ${kind} file in MediaStore`,
			timeout: NEW_MEDIA_TIMEOUT_MS,
		})
		.toBe(1);
	return added[0];
};

const guestClock = async (page) => (await shellOk(page, "date '+%m-%d %H:%M:%S.000'")).trim();

const halLogSince = (page, since, pattern) => shellOk(page, `logcat -d -T '${since}' -s undroid-camera | grep -E '${pattern}' || true`);

const tracksOf = (report) =>
	[...report.matchAll(/^TRACK (\S+) durationUs=(-?\d+) samples=(\d+) firstUs=(-?\d+) lastUs=(-?\d+)$/gm)].map(([, mime, duration, samples, first, last]) => ({
		mime,
		durationUs: Number(duration),
		samples: Number(samples),
		firstUs: Number(first),
		lastUs: Number(last),
	}));

test("camera2 app takes a photo and records video", async ({ page }) => {
	test.skip(!haveImages, `needs ${images.join(", ")} in run/`);
	test.skip(!existsSync(camcheck), NO_CAMCHECK);
	test.setTimeout(BOOT_READY_MS + QUIET_TIMEOUT_MS + 600_000);
	await bootReady(page);
	await pushFile(page, camcheck, GUEST_CAMCHECK);
	await showTestCard(page);
	await settle(page);
	const camcheckRun = camcheckOn(page);
	const photosBefore = await mediaPaths(page, "images");
	const videosBefore = await mediaPaths(page, "video");

	await openCamera2(page);
	await shellOk(page, "input keyevent KEYCODE_CAMERA");
	const photo = await newMedia(page, "images", photosBefore);
	const still = await camcheckRun(`jpeginfo ${photo}`);
	expect(still, photo).toMatch(/^(720x1280|720x960) exif=1$/m);
	expect(/^JPEG_UPRIGHT (.+)$/m.exec(still)?.[1], still).toBe("red green blue white");

	const previewSince = await guestClock(page);
	await shellOk(page, "am start -W -a android.media.action.VIDEO_CAMERA", 120);
	await expect
		.poll(() => halLogSince(page, previewSince, "configureStreams"), { message: "Camera2's video preview reaches the HAL", timeout: VIDEO_PREVIEW_TIMEOUT_MS })
		.not.toBe("");
	const tapShutter = await camera2Shutter(page);
	const recordingSince = await guestClock(page);
	await tapShutter();
	await expect
		.poll(() => recordedVideoFrames(page), { message: "Camera2's recording encodes a video frame", timeout: RECORDING_TIMEOUT_MS })
		.toBeGreaterThan(0);
	const firstFrameSeenAt = Date.now();
	await expect
		.poll(() => recordedVideoFrames(page), { message: `Camera2's recording reaches ${MIN_VIDEO_SAMPLES} video frames`, timeout: RECORDING_TIMEOUT_MS })
		.toBeGreaterThanOrEqual(MIN_VIDEO_SAMPLES);
	await page.waitForTimeout(Math.max(0, MIN_VIDEO_SPAN_US / 1000 + RECORDING_SPAN_MARGIN_MS - (Date.now() - firstFrameSeenAt)));
	await tapShutter();
	const video = await newMedia(page, "video", videosBefore);
	const rates = await halLogSince(page, recordingSince, "fps");
	const info = await camcheckRun(`mp4info ${video}`);
	console.log(`photo ${photo}\n${still}recording ${video}\n${rates}${info}`);
	test.info().annotations.push({ type: "recording fps", description: rates.trim() });

	const tracks = tracksOf(info);
	const videoTrack = tracks.find((t) => t.mime.startsWith("video/"));
	expect(videoTrack?.samples, info).toBeGreaterThanOrEqual(MIN_VIDEO_SAMPLES);
	expect(videoTrack.lastUs - videoTrack.firstUs, info).toBeGreaterThan(MIN_VIDEO_SPAN_US);
	expect(tracks.some((t) => t.mime.startsWith("audio/")), info).toBe(true);
	const frame = await camcheckRun(`mp4frame ${video} 1000000`);
	expect(/^MP4_UPRIGHT (.+)$/m.exec(frame)?.[1], frame).toBe("red green blue white");
});
