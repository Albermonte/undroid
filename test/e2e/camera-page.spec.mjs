// SPDX-License-Identifier: MIT
import { test, expect, chromium } from "@playwright/test";
import { testCardPng, webcamLaunchArgs } from "./camera-card.mjs";

const SIZES = [
	{ width: 640, height: 480 },
	{ width: 1280, height: 720 },
];

test("image source keeps one field of view", async ({ page }) => {
	await page.goto("/?idle=1");
	const card = testCardPng(720, 1280).toString("base64");
	const found = await page.evaluate(
		async ({ card, sizes }) => {
			const dir = "/camera";
			const { createImageSource } = await import(`${dir}/image.js`);
			const { fieldCrop } = await import(`${dir}/geometry.js`);
			const bytes = Uint8Array.from(atob(card), (c) => c.charCodeAt(0));
			const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
			const source = createImageSource({ createCanvas: (width, height) => new OffscreenCanvas(width, height) });
			source.setImage(bitmap);
			const centroids = [];
			for (const { width, height } of sizes) {
				const format = { pixelFormat: "NV12", width, height, fps: 30, bytes: (width * height * 3) / 2 };
				const out = new Uint8Array(format.bytes);
				source.start(format);
				source.read(out, format);
				source.stop();
				let sx = 0;
				let sy = 0;
				let n = 0;
				for (let y = 0; y < height; y++) {
					for (let x = 0; x < width; x++) {
						if (out[y * width + x] >= 28) continue;
						sx += x + 0.5;
						sy += y + 0.5;
						n++;
					}
				}
				const crop = fieldCrop(width, height);
				centroids.push({ width, height, n, u: 1 - sy / n / height, v: crop.x + (sx / n / width) * crop.w });
			}
			return centroids;
		},
		{ card, sizes: SIZES },
	);
	for (const c of found) {
		expect(c.n, `${c.width}x${c.height} marker pixels`).toBeGreaterThan(100);
		expect(Math.abs(c.u - 0.5), `${c.width}x${c.height} u`).toBeLessThan(0.02);
		expect(Math.abs(c.v - 0.35), `${c.width}x${c.height} v`).toBeLessThan(0.02);
	}
});

test("scene renders a varied, moving frame", async ({ page }) => {
	await page.goto("/?idle=1");
	const result = await page.evaluate(async () => {
		const dir = "/camera";
		const { createSceneSource } = await import(`${dir}/scene.js`);
		const width = 640;
		const height = 480;
		const canvases = document.querySelectorAll("canvas").length;
		let t = 0;
		const source = createSceneSource({ createCanvas: (width, height) => new OffscreenCanvas(width, height), now: () => t });
		const format = { pixelFormat: "NV12", width, height, fps: 30, bytes: (width * height * 3) / 2 };
		const colours = [];
		for (const time of [0, 2000]) {
			t = time;
			const out = new Uint8Array(format.bytes);
			source.start(format);
			source.read(out, format);
			source.stop();
			const keys = new Uint32Array(width * height);
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					const uv = width * height + (y >> 1) * width + (x >> 1) * 2;
					keys[y * width + x] = out[y * width + x] | (out[uv] << 8) | (out[uv + 1] << 16);
				}
			}
			colours.push(keys);
		}
		const counts = new Map();
		for (const key of colours[0]) counts.set(key, (counts.get(key) ?? 0) + 1);
		let differing = 0;
		for (let i = 0; i < colours[0].length; i++) if (colours[0][i] !== colours[1][i]) differing++;
		return {
			commonShare: Math.max(...counts.values()) / (width * height),
			differingShare: differing / (width * height),
			canvasesBefore: canvases,
			canvasesAfter: document.querySelectorAll("canvas").length,
		};
	});
	expect(result.commonShare).toBeLessThan(0.5);
	expect(result.differingShare).toBeGreaterThan(0.01);
	expect(result.canvasesAfter).toBe(result.canvasesBefore);
});

test("scene is upright for orientation 90", async ({ page }) => {
	await page.goto("/?idle=1");
	const found = await page.evaluate(
		async ({ sizes }) => {
			const dir = "/camera";
			const { createSceneSource } = await import(`${dir}/scene.js`);
			const { uprightToSensor } = await import(`${dir}/geometry.js`);
			const shares = [];
			for (const { width, height } of sizes) {
				const source = createSceneSource({ createCanvas: (width, height) => new OffscreenCanvas(width, height), now: () => 0 });
				const format = { pixelFormat: "NV12", width, height, fps: 30, bytes: (width * height * 3) / 2 };
				const out = new Uint8Array(format.bytes);
				source.start(format);
				source.read(out, format);
				source.stop();
				const floorShare = (from, to) => {
					let floor = 0;
					let n = 0;
					for (let v = Math.floor(from * width); v < Math.floor(to * width); v++) {
						for (let u = 0; u < height; u++) {
							const { x, y } = uprightToSensor({ u, v }, width, height);
							const uv = width * height + (y >> 1) * width + (x >> 1) * 2;
							if (out[uv] < 122 && out[uv + 1] < 118) floor++;
							n++;
						}
					}
					return floor / n;
				};
				shares.push({ width, height, top: floorShare(0, 1 / 3), bottom: floorShare(2 / 3, 1) });
			}
			return shares;
		},
		{ sizes: SIZES },
	);
	for (const s of found) {
		expect(s.bottom, `${s.width}x${s.height} floor share in the upright bottom band`).toBeGreaterThan(0.25);
		expect(s.top, `${s.width}x${s.height} floor share in the upright top band`).toBeLessThan(0.05);
	}
});

test("webcam streams moving frames and releases its tracks", async ({ baseURL }) => {
	const browser = await chromium.launch({ args: webcamLaunchArgs() });
	try {
		const page = await (await browser.newContext({ baseURL })).newPage();
		await page.goto("/?idle=1");
		const result = await page.evaluate(async () => {
			const dir = "/camera";
			const { createCameraSwitch } = await import(`${dir}/switch.js`);
			const { createWebcamSource, createTrackGrabber } = await import(`${dir}/webcam.js`);
			const { createSceneSource } = await import(`${dir}/scene.js`);
			const { convertFrame } = await import(`${dir}/convert.js`);
			const tracks = [];
			const grabber = createTrackGrabber({ createVideo: () => document.createElement("video"), createCanvas: (width, height) => new OffscreenCanvas(width, height) });
			const webcam = createWebcamSource({
				mediaDevices: {
					getUserMedia: async (constraints) => {
						const stream = await navigator.mediaDevices.getUserMedia(constraints);
						tracks.push(...stream.getTracks());
						return stream;
					},
				},
				grab: grabber.grab,
				release: grabber.release,
				convert: convertFrame,
				setInterval: (fn, ms) => setInterval(fn, ms),
				clearInterval: (id) => clearInterval(id),
			});
			const scene = createSceneSource({ createCanvas: (width, height) => new OffscreenCanvas(width, height), now: () => performance.now() });
			const cam = createCameraSwitch({ sources: { scene, webcam, image: scene }, initial: "scene", onChange: () => {} });
			const format = { pixelFormat: "NV12", width: 640, height: 480, fps: 30, bytes: (640 * 480 * 3) / 2 };
			cam.pick("webcam");
			cam.onStream(format);
			const first = cam.state().state;
			const deadline = performance.now() + 15000;
			while (cam.state().state !== "streaming" && performance.now() < deadline) await new Promise((r) => setTimeout(r, 50));
			const streaming = cam.state().state;
			const a = new Uint8Array(format.bytes);
			const b = new Uint8Array(format.bytes);
			cam.read(a, format);
			await new Promise((r) => setTimeout(r, 500));
			cam.read(b, format);
			let differing = 0;
			for (let i = 0; i < format.width * format.height; i++) if (a[i] !== b[i]) differing++;
			cam.onStream(null);
			return { first, streaming, differing, tracks: tracks.length, states: tracks.map((t) => t.readyState) };
		});
		expect(result.first).toBe("asking");
		expect(result.streaming).toBe("streaming");
		expect(result.differing).toBeGreaterThan(100);
		expect(result.tracks).toBeGreaterThan(0);
		expect(result.states.every((s) => s === "ended")).toBe(true);
	} finally {
		await browser.close();
	}
});

const CAMERA_KEY = "undroid.camera.source";
const cameraStatus = (page) => page.evaluate(() => /** @type {any} */ (window).undroid.status().then((s) => s.camera));
const pressed = (page, source) => page.locator(`#chip-camera [data-camera="${source}"]`).getAttribute("aria-pressed");

test("camera row switches live and remembers the source", async ({ page }) => {
	await page.goto("/?idle=1#settings");
	await expect(page.locator("#k-camera")).toHaveText("Camera");
	expect(await pressed(page, "scene")).toBe("true");
	await expect(page.locator("#camera-status")).toHaveText("Not in use");
	let navigated = false;
	page.on("framenavigated", () => {
		navigated = true;
	});

	await page.locator('#chip-camera [data-camera="webcam"]').click();
	expect(await pressed(page, "webcam")).toBe("true");
	expect(await pressed(page, "scene")).toBe("false");
	expect(await page.evaluate((k) => localStorage.getItem(k), CAMERA_KEY)).toBe("webcam");
	expect((await cameraStatus(page)).source).toBe("webcam");
	await expect(page.locator("#apk-status.on")).toHaveCount(0);
	expect(navigated).toBe(false);

	await page.reload();
	expect(await pressed(page, "webcam")).toBe("true");

	await page.evaluate(() => /** @type {any} */ (window).undroid.camera_source({ source: "scene" }));
	expect(await page.evaluate((k) => localStorage.getItem(k), CAMERA_KEY)).toBe("scene");
	await page.reload();
	expect(await pressed(page, "scene")).toBe("true");
});

test("camera row asks for an image and uses it", async ({ page }) => {
	await page.goto("/?idle=1#settings");
	const change = page.getByRole("button", { name: "Change image" });
	await expect(change).toBeHidden();
	const chooser = page.waitForEvent("filechooser");
	await page.locator('#chip-camera [data-camera="image"]').click();
	await (await chooser).setFiles({ name: "card.png", mimeType: "image/png", buffer: testCardPng(720, 1280) });
	await expect.poll(async () => (await cameraStatus(page)).source).toBe("image");
	expect(await pressed(page, "image")).toBe("true");
	const replacement = page.waitForEvent("filechooser");
	await change.click();
	await (await replacement).setFiles([]);
	await page.locator('#chip-camera [data-camera="scene"]').click();
	await expect(change).toBeHidden();
	await page.locator('#chip-camera [data-camera="image"]').click();
	await expect(change).toBeVisible();
	expect((await cameraStatus(page)).source).toBe("image");
});

test("camera row falls back to scene for a stored image or junk", async ({ page }) => {
	await page.goto("/?idle=1");
	for (const stored of ["image", "bogus"]) {
		await page.evaluate(([k, v]) => localStorage.setItem(k, v), [CAMERA_KEY, stored]);
		await page.reload();
		expect(await pressed(page, "scene")).toBe("true");
	}
});

test("image source renders once while streaming and updates only when the image changes", async ({ page }) => {
	await page.goto("/?idle=1");
	const card = testCardPng(720, 1280).toString("base64");
	const stats = await page.evaluate(async (b64) => {
		const dir = "/camera";
		const { createImageSource } = await import(`${dir}/image.js`);
		let getImageDataCalls = 0;
		const source = createImageSource({
			createCanvas: (width, height) => {
				const canvas = new OffscreenCanvas(width, height);
				const origGetContext = canvas.getContext.bind(canvas);
				canvas.getContext = (...args) => {
					const ctx = origGetContext(...args);
					const origGet = ctx.getImageData.bind(ctx);
					ctx.getImageData = (...g) => {
						getImageDataCalls++;
						return origGet(...g);
					};
					return ctx;
				};
				return canvas;
			},
		});
		const format = { pixelFormat: "NV12", width: 640, height: 480, fps: 30, bytes: (640 * 480 * 3) / 2 };
		const out = new Uint8Array(format.bytes);
		source.start(format);
		await new Promise((r) => setTimeout(r, 250));
		source.read(out, format);
		source.read(out, format);
		const afterIdleReads = getImageDataCalls;
		const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
		source.setImage(await createImageBitmap(new Blob([bytes], { type: "image/png" })));
		source.read(out, format);
		source.read(out, format);
		const afterImageChange = getImageDataCalls;
		source.stop();
		return { afterIdleReads, afterImageChange };
	}, card);
	expect(stats).toEqual({ afterIdleReads: 1, afterImageChange: 2 });
});
