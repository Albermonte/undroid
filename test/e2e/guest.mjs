// SPDX-License-Identifier: MIT
import { expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const CMD_CHUNK = 8000;

export async function shellOk(page, cmd, timeoutS = 60) {
	const r = await page.evaluate((a) => /** @type {any} */ (window).undroid.shell(a), { cmd, timeoutS, maxBytes: 1048576 });
	if (r.exitCode !== 0) throw new Error(`${cmd.slice(0, 200)}: exit ${r.exitCode}: ${(r.stderr || r.stdout).trim()}`);
	return r.stdout;
}

export async function pushFile(page, localPath, guestPath) {
	const data = readFileSync(localPath);
	const b64 = data.toString("base64");
	const part = `${guestPath}.b64`;
	await shellOk(page, `rm -f '${guestPath}' '${part}'`);
	for (let i = 0; i < b64.length; i += CMD_CHUNK) await shellOk(page, `printf %s '${b64.slice(i, i + CMD_CHUNK)}' >> '${part}'`);
	const sum = await shellOk(page, `base64 -d '${part}' > '${guestPath}' && rm '${part}' && chmod 755 '${guestPath}' && md5sum '${guestPath}'`);
	const want = createHash("md5").update(data).digest("hex");
	if (sum.split(" ")[0] !== want) throw new Error(`${guestPath}: md5 ${sum.trim()}, expected ${want}`);
}

export const BOOT_READY_MS = 540_000;
const CAMERA2 = "com.android.camera2";
const CAMERA2_STREAMING_MS = 300_000;
const CAMERA2_FIRST_RUN = /^(next|ok|got it|no thanks|allow|while using the app)$/i;
const NAVIGATION_BAR = /type=navigationBars m?frame=\[\d+,(\d+)\]\[\d+,(\d+)\]/i;

const undroid = (page, name, args = {}) =>
	page.evaluate(([n, a]) => /** @type {any} */ (window).undroid[n](a), /** @type {const} */ ([name, args]));

const navigationBarTop = async (page) => {
	const bar = NAVIGATION_BAR.exec(await shellOk(page, "dumpsys window | grep -i -m1 'type=navigationBars' || true"));
	return bar && Number(bar[2]) > Number(bar[1]) ? Number(bar[1]) : Infinity;
};

const tapAboveNavigationBar = async (page, { text, bounds: [x1, y1, x2, y2] }) => {
	const bottom = Math.min(y2, await navigationBarTop(page));
	if (bottom <= y1) throw new Error(`"${text}" at [${x1},${y1}][${x2},${y2}] is under the navigation bar`);
	await undroid(page, "tap", { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + bottom) / 2) });
};

export async function camera2Shutter(page) {
	const { nodes } = await undroid(page, "ui_tree");
	const shutter = nodes.find((n) => n.id === `${CAMERA2}:id/shutter_button`);
	if (!shutter) throw new Error(`${CAMERA2} shows no shutter button`);
	return () => tapAboveNavigationBar(page, shutter);
}

export async function bootReady(page) {
	await page.goto("/");
	await expect(page.locator("#log")).toContainText("Android is ready (boot completed)", { timeout: BOOT_READY_MS });
	await shellOk(page, "true").catch(() => shellOk(page, "true"));
}

export async function openCamera2(page) {
	await shellOk(page, `pm grant ${CAMERA2} android.permission.CAMERA && pm grant ${CAMERA2} android.permission.RECORD_AUDIO`);
	await shellOk(page, `am start -W -n ${CAMERA2}/com.android.camera.CameraLauncher`, 120);
	const deadline = Date.now() + CAMERA2_STREAMING_MS;
	while ((await undroid(page, "status")).camera.state !== "streaming") {
		if (Date.now() > deadline) throw new Error(`${CAMERA2} did not stream within ${CAMERA2_STREAMING_MS / 1000} s`);
		const { nodes } = await undroid(page, "ui_tree");
		const button = nodes.find((n) => n.clickable && CAMERA2_FIRST_RUN.test(n.text.trim()));
		if (button) await tapAboveNavigationBar(page, button);
	}
}
