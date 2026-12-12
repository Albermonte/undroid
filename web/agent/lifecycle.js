// SPDX-License-Identifier: MIT

import { AgentError } from "./core.js";
import { inAndroid } from "./guest.js";

const BACKENDS = ["opfs", "idb"];
const SYNC_LIMIT_MS = 10_000;
const GUEST_SYNC_LIMIT_MS = 30_000;
const PREPARE_LIMIT_MS = 60_000;

export const pendingKey = (backend) => `undroid:pending:${backend}`;
export const UNTRUSTED_KEY = "undroid:untrusted-data";

/**
 * @param {Storage} storage
 * @param {string} prefix
 * @returns {Pick<Storage, "getItem" | "setItem" | "removeItem">}
 */
export function scopedStorage(storage, prefix) {
	return {
		getItem: (key) => storage.getItem(prefix + key),
		setItem: (key, value) => storage.setItem(prefix + key, value),
		removeItem: (key) => storage.removeItem(prefix + key),
	};
}
const WEBVIEW = "com.android.webview";

function isPending(op, backend) {
	if (!op || typeof op !== "object" || op.backend !== backend) return false;
	if (op.kind === "reset") return true;
	return op.kind === "restore" && typeof op.name === "string" && op.name !== "" && typeof op.untrusted === "boolean";
}

function parseJson(raw) {
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
}

export function setPending(storage, op) {
	if (!BACKENDS.includes(op.backend)) throw new AgentError("BAD_ARGS", `unknown storage backend "${op.backend}"`);
	storage.setItem(pendingKey(op.backend), JSON.stringify(op));
}

export function peekPending(storage, backend) {
	const key = pendingKey(backend);
	const raw = storage.getItem(key);
	if (raw === null) return null;
	const op = parseJson(raw);
	if (isPending(op, backend)) return op;
	storage.removeItem(key);
	return null;
}

export function clearPending(storage, backend) {
	storage.removeItem(pendingKey(backend));
}

export async function runReset(sdk, data, backend) {
	for (const version of [data.version, ...data.earlier]) {
		await sdk.resetDataDisk({ name: data.name, version, backend });
	}
}

export function within(promise, ms, onLate) {
	let timer;
	const late = new Promise((resolve, reject) => {
		timer = setTimeout(() => onLate(resolve, reject), ms);
	});
	return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function succeeded(run, ms) {
	try {
		return (await within(Promise.resolve().then(run), ms, (resolve) => resolve(false))) === true;
	} catch {
		return false;
	}
}

async function written(syncGuest, sync) {
	if (syncGuest && !(await succeeded(syncGuest, GUEST_SYNC_LIMIT_MS))) return false;
	return succeeded(() => sync({ timeout: SYNC_LIMIT_MS }), SYNC_LIMIT_MS);
}

const asGuestError = (e) => (e instanceof AgentError ? e : new AgentError("GUEST_ERROR", e?.message ?? String(e)));

export async function restartPage({ gate, sync, needSync, syncGuest = undefined, prepare = undefined, mark = undefined, reload, defer }) {
	const { drained, running } = await gate.close();
	try {
		if (prepare) {
			await within(Promise.resolve().then(prepare), PREPARE_LIMIT_MS, (_, reject) =>
				reject(new AgentError("GUEST_ERROR", "the browser's storage did not answer within 60 s")),
			);
		}
		if (!(await written(syncGuest, sync)) && needSync) {
			throw new AgentError("GUEST_ERROR", "could not write the disk; reload the page to reboot anyway, recent changes may be lost");
		}
		mark?.();
	} catch (e) {
		gate.open();
		throw asGuestError(e);
	}
	defer(reload);
	return drained ? { reloading: true } : { reloading: true, waited: running };
}

function untrustedList(storage) {
	const list = parseJson(storage.getItem(UNTRUSTED_KEY));
	return Array.isArray(list) ? list.filter((b) => BACKENDS.includes(b)) : [];
}

export function isUntrusted(storage, backend) {
	return untrustedList(storage).includes(backend);
}

export function markUntrusted(storage, backend) {
	const list = untrustedList(storage);
	if (!list.includes(backend)) storage.setItem(UNTRUSTED_KEY, JSON.stringify([...list, backend]));
}

export function clearUntrusted(storage, backend) {
	const list = untrustedList(storage).filter((b) => b !== backend);
	if (list.length) storage.setItem(UNTRUSTED_KEY, JSON.stringify(list));
	else storage.removeItem(UNTRUSTED_KEY);
}

export async function checkWebView(exec) {
	const run = async (cmd) => {
		const r = await exec(inAndroid(cmd, { timeoutS: 60, maxBytes: 65536 }));
		return { exitCode: r.exitCode, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
	};
	const listed = async (flags, what) => {
		const r = await run(`cmd package list packages ${flags} ${WEBVIEW}`);
		const lines = r.output.split("\n").map((line) => line.trim()).filter(Boolean);
		if (r.exitCode !== 0 || !lines.every((line) => line.startsWith("package:"))) {
			throw new AgentError("GUEST_ERROR", `the package manager did not answer ${what} (exit ${r.exitCode}): ${r.output.trim()}`);
		}
		return lines.includes(`package:${WEBVIEW}`);
	};
	const installed = () => listed("-u", `whether ${WEBVIEW} is installed for any user`);
	const system = await listed("-s", "its system packages");
	if (!(await installed())) return { ok: true, removed: false, output: "" };
	if (system) return { ok: true, removed: false, output: "a system WebView" };
	const uninstall = await run(`cmd package uninstall ${WEBVIEW}`);
	const left = await installed();
	return { ok: !left, removed: !left, output: uninstall.output.trim() };
}
