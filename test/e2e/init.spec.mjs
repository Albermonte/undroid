import { expect } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBridge } from "../../scripts/bridge/server.mjs";
import { readyTest } from "./android-fixture.mjs";

/** @param {import("@playwright/test").Page} page @param {string} cmd */
const shell = async (page, cmd) => (await page.evaluate((c) => /** @type {any} */ (window).undroid.shell({ cmd: c }), cmd)).stdout.trim();

const CNXN = 0x4e584e43;

/** @param {number} port */
function adbReply(port) {
	const banner = Buffer.from("host::\0");
	const header = Buffer.alloc(24);
	[CNXN, 0x01000001, 256 * 1024, banner.length, 0, (CNXN ^ 0xffffffff) >>> 0].forEach((v, i) => header.writeUInt32LE(v, i * 4));
	return /** @type {Promise<string>} */ (new Promise((resolve, reject) => {
		let got = Buffer.alloc(0);
		const socket = connect(port, "127.0.0.1", () => socket.write(Buffer.concat([header, banner])));
		socket.setTimeout(30_000, () => socket.destroy(new Error("no adb reply in 30 s")));
		socket.on("data", (d) => {
			got = Buffer.concat([got, d]);
			if (got.length >= 4) socket.destroy();
		});
		socket.on("error", reject);
		socket.on("close", () => resolve(got.subarray(0, 4).toString("latin1")));
	}));
}

readyTest("adbd runs from its APEX and opens no TCP port", async ({ page }) => {
	expect(await shell(page, "getprop init.svc.adbd")).toBe("running");
	expect(await shell(page, "readlink /proc/$(pidof adbd)/exe")).toBe("/apex/com.android.adbd/bin/adbd");
	expect(await shell(page, "cat /proc/net/tcp /proc/net/tcp6 | awk '$2 ~ /:15B3$/ && $4 == \"0A\"'")).toBe("");
});

readyTest("adb on a linked computer reaches adbd", async ({ page, baseURL }) => {
	await page.context().grantPermissions(["local-network-access"], { origin: new URL(baseURL).origin });
	const dir = mkdtempSync(join(tmpdir(), "bridge-e2e-"));
	const bridge = await startBridge({ wsPort: 0, adbPort: 0, origins: [new URL(baseURL).origin], statePath: join(dir, "bridge.json"), adb: null });
	const forget = page.locator("#computer-forget");
	try {
		await page.getByRole("link", { name: "More settings" }).click();
		await page.locator("#computer-code").fill(bridge.code());
		await page.locator("#computer-link").click();
		await expect(page.locator("#computer-status")).toContainText(`127.0.0.1:${bridge.adbPort}`);
		expect(await adbReply(bridge.adbPort)).toBe("CNXN");
	} finally {
		try {
			if (await forget.isVisible()) await forget.click();
		} finally {
			await bridge.close();
			rmSync(dir, { recursive: true, force: true });
		}
	}
	await expect(page.locator("#computer-code")).toBeVisible();
});

readyTest("the boot leaves redroid's own init rc files as they are", async ({ page }) => {
	const replaced = await shell(page, "awk '$5 ~ /^\\/system\\/etc\\/init\\/.*\\.rc$/ {print $5}' /proc/self/mountinfo");
	expect(replaced.split("\n").filter((p) => p && p !== "/system/etc/init/undroid-launcher.rc")).toEqual([]);
});
