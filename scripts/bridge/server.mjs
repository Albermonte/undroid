// SPDX-License-Identifier: MIT
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { blockedHost, wispSession } from "../../cloudflare/wisp.js";
import { nodeConnect } from "../wisp-node.mjs";
import { createAdbBridge } from "./adb.mjs";
import { createAuth } from "./auth.mjs";
import { localBlocked, parseBlock } from "./local-block.mjs";

export const DEFAULT_WS_PORT = 47555;
export const DEFAULT_ADB_PORT = 47556;
export const DEFAULT_ORIGINS = ["https://undroid.run", "http://127.0.0.1:8788", "http://localhost:8788"];
export const PROTOCOL_VERSION = 1;

const FIRST_MESSAGE_MS = 10_000;
const CLOSE_TOKEN = 4401, CLOSE_BUSY = 4409;
const RELAY_LIMITS = { maxStreams: 256, sessionBytes: Infinity };

function refuse(socket, status, text) {
	socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function firstMessage(ws) {
	return new Promise((resolve) => {
		const timer = setTimeout(() => { ws.close(1008, "no message"); resolve(null); }, FIRST_MESSAGE_MS);
		ws.once("message", (data, isBinary) => {
			clearTimeout(timer);
			try {
				resolve(isBinary ? null : JSON.parse(data.toString()));
			} catch {
				resolve(null);
			}
		});
		ws.once("close", () => { clearTimeout(timer); resolve(null); });
	});
}

/**
 * The computer side of the page's link: pairing, the control link, adb and
 * Android's internet, on 127.0.0.1 only. Ports 0 pick free ones.
 * @param {{ wsPort?: number, adbPort?: number, origins?: string[], statePath: string, blocks?: string[], adb?: string | null, dialTimeoutMs?: number, interfaces?: () => NodeJS.Dict<import("node:os").NetworkInterfaceInfo[]>, log?: (line: string) => void }} opts
 */
export async function startBridge({
	wsPort = DEFAULT_WS_PORT,
	adbPort = DEFAULT_ADB_PORT,
	origins = DEFAULT_ORIGINS,
	statePath,
	blocks = [],
	adb = null,
	dialTimeoutMs = 15_000,
	interfaces = undefined,
	log = () => {},
}) {
	const unreadable = blocks.filter((b) => !parseBlock(b));
	if (unreadable.length) throw new Error(`--block: not an address or a CIDR range: ${unreadable.join(", ")}`);
	const shown = (code) => (listeningPort === DEFAULT_WS_PORT ? code : `${code}@${listeningPort}`);
	const auth = createAuth({ statePath, origins, onCode: (code) => log(`pairing code: ${shown(code)}`) });
	const wss = new WebSocketServer({ noServer: true });
	const accept = (req, socket, head, onOpen) =>
		wss.handleUpgrade(req, socket, head, (ws) => {
			ws.on("error", () => ws.terminate());
			onOpen(ws);
		});
	/** @type {Map<string, Set<import("ws").WebSocket>>} */
	const owned = new Map();
	/** @type {{ token: string, ws: import("ws").WebSocket } | null} */
	let link = null;
	const adbBridge = createAdbBridge({ port: adbPort, dialTimeoutMs, log });
	const adbAddress = () => `127.0.0.1:${listeningAdbPort}`;
	const runAdb = (verb) => {
		if (!adb) return;
		execFile(adb, [verb, adbAddress()], { timeout: 15_000 }, (err, out) => log(`adb ${verb}: ${(out || err?.message || "").trim()}`));
	};

	const own = (token, ws) => {
		if (!owned.has(token)) owned.set(token, new Set());
		owned.get(token).add(ws);
		ws.once("close", () => owned.get(token)?.delete(ws));
	};
	const forget = (token) => {
		auth.revoke(token);
		for (const ws of owned.get(token) ?? []) ws.close(CLOSE_TOKEN, "forgotten");
		owned.delete(token);
		log("the page forgot this computer");
	};

	async function servePair(ws, origin) {
		const msg = await firstMessage(ws);
		if (!msg) return;
		const r = auth.pair(origin, String(msg.code ?? ""));
		ws.send(JSON.stringify(r));
		ws.close(1000);
		log(r.ok ? `paired with ${origin}` : `pairing refused (${r.reason}) from ${origin}`);
	}

	async function serveLink(ws, origin) {
		const msg = await firstMessage(ws);
		if (!msg) return;
		const token = String(msg.token ?? "");
		if (!auth.check(origin, token)) {
			ws.send(JSON.stringify({ type: "hello", ok: false, reason: "token" }));
			return ws.close(CLOSE_TOKEN, "token");
		}
		if (link) {
			ws.send(JSON.stringify({ type: "hello", ok: false, reason: "busy" }));
			return ws.close(CLOSE_BUSY, "busy");
		}
		link = { token, ws };
		own(token, ws);
		adbBridge.attach((id) => ws.send(JSON.stringify({ type: "dial", id })));
		ws.once("close", () => {
			if (link?.ws !== ws) return;
			link = null;
			adbBridge.detach();
			runAdb("disconnect");
			log("page unlinked");
		});
		ws.on("message", (data, isBinary) => {
			if (isBinary) return;
			let m;
			try {
				m = JSON.parse(data.toString());
			} catch {
				return;
			}
			if (m?.type === "forget") forget(token);
			else if (m?.type === "dial-failed") adbBridge.failed(String(m.id));
		});
		ws.send(JSON.stringify({ type: "hello", ok: true, version: PROTOCOL_VERSION, adbPort: listeningAdbPort }));
		log(`page linked from ${origin}`);
		runAdb("connect");
	}

	/** @type {Map<string, number>} */
	const relays = new Map();
	const relayCount = (token, delta) => {
		const n = (relays.get(token) ?? 0) + delta;
		if (n) relays.set(token, n);
		else relays.delete(token);
		if (link?.token === token) link.ws.send(JSON.stringify({ type: "relay", sessions: n }));
	};
	const blocked = (address) => blockedHost(address) || localBlocked(address, { blocks, interfaces });
	const relayConnect = (target) => nodeConnect(target, { blocked });

	function upgradeWisp(req, socket, head, origin, params) {
		const token = params.get("t") ?? "";
		if (!auth.check(origin, token)) return refuse(socket, 401, "Unauthorized");
		accept(req, socket, head, (ws) => {
			own(token, ws);
			relayCount(token, 1);
			ws.once("close", () => relayCount(token, -1));
			wispSession(ws, relayConnect, RELAY_LIMITS);
			log("Android's internet session open");
		});
	}

	function upgradeAdb(req, socket, head, origin, params) {
		const token = params.get("t") ?? "";
		const id = params.get("id") ?? "";
		if (!link || link.token !== token || !auth.check(origin, token) || !adbBridge.has(id)) return refuse(socket, 401, "Unauthorized");
		accept(req, socket, head, (ws) => {
			own(token, ws);
			if (!adbBridge.accept(ws, id)) ws.close(1008, "dial gone");
		});
	}

	const server = createServer((_, res) => {
		res.writeHead(426, { "content-type": "text/plain" });
		res.end("Undroid bridge: WebSocket only\n");
	});
	server.on("upgrade", (req, socket, head) => {
		socket.on("error", () => {});
		const origin = req.headers.origin ?? "";
		const url = URL.parse(req.url ?? "/", "http://127.0.0.1");
		if (!url) return refuse(socket, 400, "Bad Request");
		const path = url.pathname;
		if (!auth.originAllowed(origin)) return refuse(socket, 403, "Forbidden");
		if (path === "/adb") return upgradeAdb(req, socket, head, origin, url.searchParams);
		if (path === "/wisp/" || path === "/wisp") return upgradeWisp(req, socket, head, origin, url.searchParams);
		const route = { "/pair": servePair, "/link": serveLink }[path];
		if (!route) return refuse(socket, 404, "Not Found");
		accept(req, socket, head, (ws) => void route(ws, origin));
	});
	server.listen(wsPort, "127.0.0.1");
	await once(server, "listening");
	const listeningPort = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
	const listeningAdbPort = await adbBridge.listen();

	return {
		wsPort: listeningPort,
		adbPort: listeningAdbPort,
		adb,
		code: () => shown(auth.code()),
		revokeAll: () => auth.revokeAll(),
		async close() {
			await adbBridge.close();
			for (const ws of wss.clients) ws.terminate();
			wss.close();
			server.closeAllConnections();
			await new Promise((r) => server.close(r));
		},
	};
}
