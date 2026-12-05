// SPDX-License-Identifier: MIT
import { lookup as dnsLookup } from "node:dns";
import { connect as netConnect, Socket } from "node:net";
import { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { blockedHost, wispSession } from "../cloudflare/wisp.js";
import { parseIp } from "../cloudflare/ip.js";

function publicLookup(blocked) {
	return (hostname, options, callback) => dnsLookup(hostname, options, (err, address, family) => {
		if (err) return callback(err, address, family);
		const all = Array.isArray(address) ? address : [{ address, family }];
		const open = all.filter((a) => !blocked(a.address));
		if (!open.length) return callback(Object.assign(new Error(`${hostname} resolves to a blocked address`), { code: "EACCES" }), address, family);
		if (Array.isArray(address)) return callback(null, open);
		return callback(null, open[0].address, open[0].family);
	});
}

/**
 * Cloudflare's connect() on node:net, for wispSession: never reaches an address
 * `blocked` refuses, checked on the name, on each DNS answer and on the peer.
 */
export function nodeConnect({ hostname, port }, { blocked = blockedHost } = {}) {
	const refused = blocked(hostname);
	const literal = parseIp(hostname);
	const host = literal ? hostname.replace(/^\[|\]$/g, "") : hostname;
	const socket = refused ? new Socket() : netConnect({ host, port, lookup: publicLookup(blocked) });
	const opened = new Promise((resolve, reject) => {
		if (refused) {
			reject(new Error(`${hostname} is a blocked address`));
			return;
		}
		socket.once("connect", () => {
			if (!blocked(socket.remoteAddress ?? "")) return resolve(undefined);
			socket.destroy();
			reject(new Error(`${hostname} reached a blocked address`));
		});
		socket.once("error", reject);
	});
	opened.catch(() => {});
	const { readable, writable } = Duplex.toWeb(socket);
	return { opened, readable, writable, close: () => socket.destroy() };
}

const localHost = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

/** Serves Wisp at /wisp/ on a local http server, to pages from that same server only. */
export function attachWisp(server) {
	const wss = new WebSocketServer({ noServer: true });
	server.on("upgrade", (req, socket, head) => {
		const path = new URL(req.url || "/", "http://localhost").pathname;
		const host = req.headers.host || "";
		const sameOrigin = localHost.test(host) && req.headers.origin === `http://${host}`;
		if ((path !== "/wisp/" && path !== "/wisp") || !sameOrigin) {
			socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
			return;
		}
		wss.handleUpgrade(req, socket, head, (ws) => {
			ws.binaryType = "arraybuffer";
			wispSession(ws, nodeConnect);
		});
	});
}
