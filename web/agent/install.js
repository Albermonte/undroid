// SPDX-License-Identifier: MIT

import { inAndroid, LIST_PACKAGES, changedPackage } from "./guest.js";

const EXT = /\.(apk|apkm|xapk|apks)$/i;
const CHUNK = 8 << 20;
const TMP = "/android/data/local/tmp";
const NO_ARM64 =
	"this download has no 64-bit ARM (arm64-v8a) code, and this Android runs 64-bit apps only. Look for an arm64-v8a variant of the app";

export function createInstaller({ exec, readiness, gate, say, chunk = CHUNK, report = undefined }) {
	let queue = Promise.resolve();
	let counter = 0;

	const result = (file, ok, output, pkg = null) => ({ ok, name: file.name, pkg, output });
	const fail = (file, message) => {
		say(message);
		return result(file, false, message);
	};

	async function listPackages() {
		const r = await exec(inAndroid(LIST_PACKAGES, { timeoutS: 60, maxBytes: 1048576 }));
		return r.exitCode === 0 ? String(r.stdout ?? "") : "";
	}

	async function copyAndInstall(file, ext, webview) {
		const path = `${TMP}/install-${Date.now()}-${++counter}.${ext}`;
		const mb = (file.size / 1048576).toFixed(1);
		const before = await listPackages();
		let r = await exec(`mkdir -p ${TMP} && : > ${path}`);
		if (r.exitCode !== 0) return fail(file, `${file.name}: cannot copy (${r.stderr || r.exitCode})`);
		for (let off = 0; off < file.size; off += chunk) {
			say(`Copying ${file.name}: ${Math.min(100, Math.round(((off + chunk) / file.size) * 100))}% of ${mb} MB`, true);
			const piece = new Uint8Array(await file.slice(off, off + chunk).arrayBuffer());
			r = await exec(`cat >> ${path}`, { input: piece });
			if (r.exitCode !== 0) return fail(file, `${file.name}: copy failed (${r.stderr || r.exitCode})`);
		}
		say(`Installing ${file.name}…`, true);
		r = await exec(`/mnt/host/android-install.sh ${path}${webview ? " webview" : ""}`);
		const out = String(r.stdout || r.stderr || "").trim();
		if (r.exitCode !== 0) {
			const why = /INSTALL_FAILED_NO_MATCHING_ABIS/.test(out) ? NO_ARM64 : out || `exit ${r.exitCode}`;
			say(`${file.name}: not installed: ${why}`);
			return result(file, false, out || `exit ${r.exitCode}`);
		}
		const pkg = changedPackage(before, await listPackages());
		say(`Installed ${file.name}`);
		return result(file, true, out, pkg);
	}

	async function install(file, { webview = false } = {}) {
		const ext = EXT.exec(file.name)?.[1].toLowerCase();
		if (!ext) return fail(file, `${file.name}: not an Android app (.apk, .apkm, .xapk or .apks)`);
		if (readiness.phase !== "ready") {
			say(`${file.name}: waiting for Android to finish starting…`, true);
			try {
				await readiness.untilReady();
			} catch {
				return fail(file, `${file.name}: not installed, Android did not start`);
			}
		}
		try {
			return await gate.admit(() => copyAndInstall(file, ext, webview));
		} catch (e) {
			if (e?.code === "BUSY") return fail(file, `${file.name}: not installed: the phone is restarting`);
			return fail(file, `${file.name}: ${e?.message || e}`);
		}
	}

	return {
		installQueued(file, opts = undefined) {
			const run = queue.then(() => install(file, opts));
			run.then((r) => report?.({ ok: r.ok, extension: EXT.exec(file.name)?.[1].toLowerCase() ?? null, sizeMb: Math.round(file.size / 104857.6) / 10, pkg: r.pkg, webview: !!opts?.webview }), () => {});
			queue = run.catch(() => {});
			return run;
		},
	};
}
