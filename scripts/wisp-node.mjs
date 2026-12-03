// SPDX-License-Identifier: MIT
import { lookup as dnsLookup } from "node:dns";
import { connect as netConnect } from "node:net";
import { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { blockedHost, wispSession } from "../cloudflare/wisp.js";

function publicLookup(hostname, options, callback) {
	dnsLookup(hostname, options, (err, address, family) => {
		if (err) return callback(err, address, family);
		const all = Array.isArray(address) ? address : [{ address, family }];
		const open = all.filter((a) => !blockedHost(a.address));
		if (!open.length) return callback(Object.assign(new Error(`${hostname} resolves to a blocked address`), { code: "EACCES" }), address, family);
		if (Array.isArray(address)) return callback(null, open);
		return callback(null, open[0].address, open[0].family);
	});
}

/** Cloudflare's connect() on node:net, for wispSession: never reaches an address blockedHost refuses, also after DNS. */
export function nodeConnect({ hostname, port }) {
	const socket = netConnect({ host: hostname, port, lookup: publicLookup });
	const opened = new Promise((resolve, reject) => {
		if (blockedHost(hostname)) {
			socket.destroy();
			reject(new Error(`${hostname} is a blocked address`));
			return;
		}
		socket.once("connect", resolve);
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
