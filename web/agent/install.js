// SPDX-License-Identifier: MIT

import { inAndroid, LIST_PACKAGES, changedPackage } from "./guest.js";

const EXT = /\.(apk|apkm|xapk|apks)$/i;
const CHUNK = 8 << 20;
const NO_GAME_DATA = 3; // android-install.sh: the app is installed, its game data is not
const TMP = "/android/data/local/tmp";
const NO_ARM64 =
	"this download has no 64-bit ARM (arm64-v8a) code, and this Android runs 64-bit apps only. Look for an arm64-v8a variant of the app";
/** @type {[RegExp, string][]} */
const PLAIN_REFUSALS = [
	[/INSTALL_FAILED_NO_MATCHING_ABIS/, NO_ARM64],
	[/INSTALL_FAILED_MISSING_SHARED_LIBRARY/, "this app needs a system library this phone does not have, often a Google one that microG does not provide"],
	[/INSTALL_FAILED_OLDER_SDK/, "this app needs a newer Android than this phone's Android 16"],
	[/INSTALL_FAILED_INSUFFICIENT_STORAGE/, "the phone has no room for this app. Uninstall apps to make room"],
	[/INSTALL_FAILED_UPDATE_INCOMPATIBLE/, "another copy of this app, signed by someone else, is installed. Uninstall it first"],
	[/INSTALL_FAILED_VERSION_DOWNGRADE/, "a newer version of this app is already installed"],
	[/INSTALL_FAILED_DEPRECATED_SDK_VERSION/, "this app was made for Android 6 or older, which Android 16 does not install"],
	[/INSTALL_FAILED_TEST_ONLY/, "this is a test build of the app, which Android installs only when asked with its -t flag"],
	[/INSTALL_PARSE_FAILED_/, "Android cannot read this file as an app: it is damaged, not signed or badly built"],
];

/** Android's install refusal in plain words, or its own text when there are none. */
export function installFailureText(out) {
	return PLAIN_REFUSALS.find(([code]) => code.test(out))?.[1] ?? out;
}

const ANDROID_FAILURE = /Failure \[(INSTALL_(?:PARSE_)?FAILED_[A-Z0-9_]+)/;
const ANDROID_FAILURE_CODES = new Set(
	[
		"ABORTED", "ALREADY_EXISTS", "BAD_DEX_METADATA", "BAD_PERMISSION_GROUP", "BAD_SIGNATURE", "CONFLICTING_PROVIDER", "CONTAINER_ERROR",
		"CPU_ABI_INCOMPATIBLE", "DEPRECATED_SDK_VERSION", "DEXOPT", "DUPLICATE_PACKAGE", "DUPLICATE_PERMISSION", "DUPLICATE_PERMISSION_GROUP",
		"INSTANT_APP_INVALID", "INSUFFICIENT_STORAGE", "INTERNAL_ERROR", "INVALID_APK", "INVALID_INSTALL_LOCATION", "INVALID_URI",
		"MEDIA_UNAVAILABLE", "MISSING_FEATURE", "MISSING_SHARED_LIBRARY", "MISSING_SPLIT", "MULTIPACKAGE_INCONSISTENCY", "NEWER_SDK",
		"NO_MATCHING_ABIS", "NO_SHARED_USER", "OLDER_SDK", "OTHER_STAGED_SESSION_IN_PROGRESS", "PACKAGE_CHANGED", "PERMISSION_MODEL_DOWNGRADE",
		"PROCESS_NOT_DEFINED", "REPLACE_COULDNT_DELETE", "SANDBOX_VERSION_DOWNGRADE", "SESSION_INVALID", "SHARED_USER_INCOMPATIBLE", "TEST_ONLY",
		"UID_CHANGED", "UPDATE_INCOMPATIBLE", "USER_RESTRICTED", "VERIFICATION_FAILURE", "VERIFICATION_TIMEOUT", "VERSION_DOWNGRADE",
		"WRONG_INSTALLED_VERSION",
	].map((code) => `INSTALL_FAILED_${code}`).concat(
		[
			"BAD_MANIFEST", "BAD_PACKAGE_NAME", "BAD_SHARED_USER_ID", "CERTIFICATE_ENCODING", "INCONSISTENT_CERTIFICATES", "MANIFEST_EMPTY",
			"MANIFEST_MALFORMED", "NO_CERTIFICATES", "NOT_APK", "RESOURCES_ARSC_COMPRESSED", "SKIPPED", "UNEXPECTED_EXCEPTION",
		].map((code) => `INSTALL_PARSE_FAILED_${code}`),
	),
);
const failureReason = (output) => {
	const code = ANDROID_FAILURE.exec(output)?.[1];
	return code && ANDROID_FAILURE_CODES.has(code) ? code.toLowerCase() : "install_failed";
};

export function createInstaller({ exec, readiness, gate, say, chunk = CHUNK, report = undefined, now = () => performance.now() }) {
	let queue = Promise.resolve();
	let counter = 0;

	const result = (file, ok, output, pkg = null) => ({ ok, name: file.name, pkg, output });
	const fail = (file, message, reason) => {
		say(message);
		return { result: result(file, false, message), reason };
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
		if (r.exitCode !== 0) return fail(file, `${file.name}: cannot copy (${r.stderr || r.exitCode})`, "copy_failed");
		for (let off = 0; off < file.size; off += chunk) {
			say(`Copying ${file.name}: ${Math.min(100, Math.round(((off + chunk) / file.size) * 100))}% of ${mb} MB`, true);
			const piece = new Uint8Array(await file.slice(off, off + chunk).arrayBuffer());
			r = await exec(`cat >> ${path}`, { input: piece });
			if (r.exitCode !== 0) return fail(file, `${file.name}: copy failed (${r.stderr || r.exitCode})`, "copy_failed");
		}
		say(`Installing ${file.name}…`, true);
		r = await exec(`/mnt/host/android-install.sh ${path}${webview ? " webview" : ""}`);
		const out = String(r.stdout || r.stderr || "").trim();
		if (r.exitCode !== 0) {
			const why = installFailureText(out) || `exit ${r.exitCode}`;
			say(`${file.name}: ${r.exitCode === NO_GAME_DATA ? "" : "not installed: "}${why}`);
			return { result: result(file, false, out || `exit ${r.exitCode}`), reason: failureReason(out) };
		}
		const pkg = changedPackage(before, await listPackages());
		say(`Installed ${file.name}`);
		return { result: result(file, true, out, pkg), reason: null };
	}

	async function install(file, { webview = false } = {}) {
		const ext = EXT.exec(file.name)?.[1].toLowerCase();
		if (!ext) return fail(file, `${file.name}: not an Android app (.apk, .apkm, .xapk or .apks)`, "not_an_app");
		if (readiness.phase !== "ready") {
			say(`${file.name}: waiting for Android to finish starting…`, true);
			try {
				await readiness.untilReady();
			} catch {
				return fail(file, `${file.name}: not installed, Android did not start`, "android_not_started");
			}
		}
		let started = null;
		const seconds = () => (started === null ? null : Math.round((now() - started) / 100) / 10);
		try {
			const outcome = await gate.admit(() => {
				started = now();
				return copyAndInstall(file, ext, webview);
			});
			return { ...outcome, seconds: seconds() };
		} catch (e) {
			if (e?.code === "BUSY") return { ...fail(file, `${file.name}: not installed: the phone is restarting`, "restarting"), seconds: seconds() };
			return { ...fail(file, `${file.name}: ${e?.message || e}`, "error"), seconds: seconds() };
		}
	}

	return {
		installQueued(file, opts = undefined) {
			const attempt = queue.then(() => install(file, opts));
			attempt.then(({ result: r, reason, seconds = null }) => report?.({
				ok: r.ok,
				reason,
				extension: EXT.exec(file.name)?.[1].toLowerCase() ?? null,
				sizeMb: Math.round(file.size / 104857.6) / 10,
				webview: !!opts?.webview,
				seconds,
			}), () => {});
			const run = attempt.then(({ result }) => result);
			queue = run.catch(() => {});
			return run;
		},
	};
}
