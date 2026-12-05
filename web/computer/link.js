// SPDX-License-Identifier: MIT
import { pipeAdb } from "./adb.js";

export const DEFAULT_WS_PORT = 47555;
export const STORAGE_KEY = "undroid.computer";

const HOST = "127.0.0.1";
const ADB_VSOCK_PORT = 5555;
const ANSWER_MS = 3000;
const DIAL_TRIES = 10;
const RETRIED = new Set(["ECONNREFUSED", "ETIMEDOUT"]);

/**
 * @typedef {{
 *   kind: "off" | "linking" | "linked" | "no-helper" | "permission" | "denied" | "busy" | "forgotten" | "lost",
 *   internet: "computer" | "site",
 *   adbPort?: number,
 *   relayDropped?: boolean,
 *   error?: "format" | "code" | "locked",
 * }} LinkState
 */

/** The helper's pairing code as typed: `12345678` or `1234-5678`, either with `@port`. */
export function parsePairCode(text) {
	const m = /^(\d{4})-?(\d{4})(?:@(\d{1,5}))?$/.exec(String(text).replace(/\s+/g, ""));
	if (!m) return null;
	const port = m[3] ? Number(m[3]) : DEFAULT_WS_PORT;
	return port >= 1 && port <= 65535 ? { code: m[1] + m[2], port } : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The page's link to the helper on this computer (scripts/bridge.mjs).
 * Browser globals come in as options, so Node tests can stand them in.
 * @param {{
 *   WebSocket: new (url: string) => any,
 *   WebSocketStream: new (url: string) => any,
 *   storage: { getItem(k: string): string | null, setItem(k: string, v: string): void, removeItem(k: string): void } | null,
 *   permission: () => Promise<"granted" | "prompt" | "denied" | "unknown">,
 *   loopbackPage: boolean,
 *   log: (line: string) => void,
 *   onChange: (state: LinkState) => void,
 *   retryMs?: number,
 *   dialRetryMs?: number,
 * }} opts
 */
export function createComputerLink({ WebSocket, WebSocketStream, storage, permission, loopbackPage, log, onChange, retryMs = 5000, dialRetryMs = 1000 }) {
	/** @type {{ token: string, port: number } | null} */
	const stored = (() => {
		try {
			const v = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "null");
			return v && typeof v.token === "string" && Number.isInteger(v.port) ? v : null;
		} catch {
			return null;
		}
	})();
	let saved = stored;
	/** @type {LinkState} */
	let state = { kind: saved ? "linking" : "off", internet: "site", relayDropped: false };
	let control = null;
	let connecting = null;
	let vsock = null;
	let retryTimer = null;
	let forgetting = false;
	let sessions = 0;

	/** @returns {LinkState} */
	const set = (patch) => {
		state = { ...state, ...patch };
		onChange(state);
		return state;
	};
	const store = (v) => {
		saved = v;
		try {
			if (v) storage?.setItem(STORAGE_KEY, JSON.stringify(v));
			else storage?.removeItem(STORAGE_KEY);
		} catch {}
	};
	const quietAllowed = async () => loopbackPage || (await permission()) === "granted";
	const unreachable = async () => {
		if (loopbackPage) return "no-helper";
		const p = await permission();
		return p === "denied" ? "denied" : p === "prompt" ? "permission" : "no-helper";
	};

	function openSocket(url) {
		return new Promise((resolve) => {
			let ws;
			try {
				ws = new WebSocket(url);
			} catch {
				return resolve(null);
			}
			ws.binaryType = "arraybuffer";
			ws.addEventListener("open", () => resolve(ws), { once: true });
			ws.addEventListener("error", () => resolve(null), { once: true });
		});
	}
	function answer(ws) {
		return new Promise((resolve) => {
			const timer = setTimeout(() => resolve(null), ANSWER_MS);
			ws.addEventListener("message", (e) => {
				clearTimeout(timer);
				try {
					resolve(JSON.parse(String(e.data)));
				} catch {
					resolve(null);
				}
			}, { once: true });
			ws.addEventListener("close", () => { clearTimeout(timer); resolve(null); }, { once: true });
		});
	}

	function clearRetry() {
		clearTimeout(retryTimer);
		retryTimer = null;
	}
	function scheduleRetry() {
		clearRetry();
		if (forgetting || !saved) return;
		retryTimer = setTimeout(async () => {
			retryTimer = null;
			if (saved && !control && (await quietAllowed())) await connect({ quiet: true });
		}, retryMs);
	}

	async function dial(id, link) {
		const fail = () => control?.send(JSON.stringify({ type: "dial-failed", id }));
		if (!vsock) return fail();
		let conn = null;
		for (let i = 0; i < DIAL_TRIES && !conn; i++) {
			try {
				conn = await vsock.connect(ADB_VSOCK_PORT, { timeout: 3000 });
			} catch (e) {
				if (!RETRIED.has(e?.code)) break;
				if (i < DIAL_TRIES - 1) await sleep(dialRetryMs);
			}
		}
		if (!conn) {
			log("computer: adbd did not answer on vsock");
			return fail();
		}
		const url = `ws://${HOST}:${link.port}/adb?t=${encodeURIComponent(link.token)}&id=${encodeURIComponent(id)}`;
		let wss, ends;
		try {
			wss = new WebSocketStream(url);
			ends = await wss.opened;
		} catch (e) {
			conn.close();
			log(`computer: adb socket: ${e?.message || e}`);
			return fail();
		}
		await pipeAdb({ socket: { readable: ends.readable, writable: ends.writable, close: () => wss.close() }, conn });
	}

	function onControl(data, link) {
		let m;
		try {
			m = JSON.parse(String(data));
		} catch {
			return;
		}
		if (m?.type === "dial") void dial(String(m.id), link);
		else if (m?.type === "relay" && Number.isInteger(m.sessions)) {
			const before = sessions;
			sessions = m.sessions;
			if (before > 0 && sessions === 0 && state.internet === "computer") set({ relayDropped: true });
		}
	}
	function onControlClosed(ws, code) {
		if (control !== ws) return;
		control = null;
		if (forgetting || !saved) return;
		if (code === 4401) {
			store(null);
			set({ kind: "forgotten", adbPort: undefined });
			return;
		}
		set({ kind: "lost", relayDropped: state.relayDropped || state.internet === "computer" });
		scheduleRetry();
	}

	/** @returns {Promise<LinkState>} */
	async function linkNow(quiet) {
		const link = saved;
		if (!link) return set({ kind: "off" });
		if (control) return state;
		clearRetry();
		if (!quiet) set({ kind: "linking", error: undefined });
		const failed = async () => {
			if (!quiet) set({ kind: await unreachable() });
			scheduleRetry();
			return state;
		};
		const ws = await openSocket(`ws://${HOST}:${link.port}/link`);
		if (!ws) return failed();
		ws.send(JSON.stringify({ token: link.token }));
		const hello = await answer(ws);
		if (!hello?.ok) {
			ws.close();
			if (hello?.reason === "token") {
				store(null);
				return set({ kind: "forgotten", adbPort: undefined });
			}
			if (hello?.reason === "busy") {
				set({ kind: "busy" });
				scheduleRetry();
				return state;
			}
			return failed();
		}
		control = ws;
		sessions = 0;
		ws.addEventListener("message", (e) => onControl(e.data, link));
		ws.addEventListener("close", (e) => onControlClosed(ws, e.code));
		log(`computer: linked (adb at 127.0.0.1:${hello.adbPort})`);
		return set({ kind: "linked", adbPort: hello.adbPort, error: undefined });
	}
	function connect({ quiet = false } = {}) {
		connecting ??= linkNow(quiet).finally(() => { connecting = null; });
		return connecting;
	}

	return {
		state: () => state,
		async pair(text) {
			const parsed = parsePairCode(text);
			if (!parsed) return set({ error: "format" });
			clearRetry();
			set({ kind: "linking", error: undefined });
			const ws = await openSocket(`ws://${HOST}:${parsed.port}/pair`);
			if (!ws) return set({ kind: await unreachable() });
			ws.send(JSON.stringify({ code: parsed.code }));
			const r = await answer(ws);
			ws.close();
			if (!r?.ok) return set({ kind: "off", error: r?.reason === "locked" ? "locked" : "code" });
			store({ token: r.token, port: parsed.port });
			return connect();
		},
		connect: () => connect(),
		async atBoot({ timeoutMs }) {
			const link = saved;
			if (!link) return null;
			if (!(await quietAllowed())) {
				set({ kind: (await permission()) === "denied" ? "denied" : "permission" });
				return null;
			}
			const linked = connect().then((s) => s.kind === "linked");
			const ok = await Promise.race([linked, sleep(timeoutMs).then(() => false)]);
			return ok ? `ws://${HOST}:${link.port}/wisp/?t=${encodeURIComponent(link.token)}` : null;
		},
		setInternet(kind) {
			set({ internet: kind });
		},
		attachVm(v) {
			vsock = v;
		},
		async forget() {
			clearRetry();
			if (!control && saved && (await quietAllowed())) await connect({ quiet: true });
			forgetting = true;
			clearRetry();
			const ws = control;
			if (ws) {
				const closed = new Promise((r) => ws.addEventListener("close", r, { once: true }));
				ws.send(JSON.stringify({ type: "forget" }));
				await Promise.race([closed, sleep(1000)]);
				ws.close();
				control = null;
			}
			store(null);
			forgetting = false;
			return set({ kind: "off", adbPort: undefined, error: undefined, relayDropped: state.relayDropped || state.internet === "computer" });
		},
	};
}
