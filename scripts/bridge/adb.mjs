// SPDX-License-Identifier: MIT
import { createServer } from "node:net";
import { once } from "node:events";
import { randomBytes } from "node:crypto";

/**
 * adb's side: each TCP connection from the adb server is announced to the
 * linked page with a dial id; the page answers with one /adb WebSocket per
 * id, piped to adbd over vsock. The page gets at most `window` bytes it has
 * not credited back; a full adb socket pauses the page's WebSocket.
 * @param {{ port: number, window?: number, dialTimeoutMs?: number, log?: (line: string) => void }} opts
 */
export function createAdbBridge({ port, window = 1 << 20, dialTimeoutMs = 15_000, log = () => {} }) {
	/** @type {Map<string, { socket: import("node:net").Socket, timer: NodeJS.Timeout }>} */
	const pending = new Map();
	/** @type {Set<{ socket: import("node:net").Socket, ws: import("ws").WebSocket }>} */
	const pipes = new Set();
	/** @type {((id: string) => void) | null} */
	let sendDial = null;

	const server = createServer({ pauseOnConnect: true }, (socket) => {
		socket.on("error", () => {});
		if (!sendDial) return socket.destroy();
		const id = randomBytes(16).toString("base64url");
		const timer = setTimeout(() => drop(id), dialTimeoutMs);
		pending.set(id, { socket, timer });
		socket.once("close", () => drop(id));
		sendDial(id);
	});
	const drop = (id) => {
		const p = pending.get(id);
		if (!p) return;
		pending.delete(id);
		clearTimeout(p.timer);
		p.socket.destroy();
	};

	function pipe(ws, socket) {
		const entry = { socket, ws };
		pipes.add(entry);
		let credit = window;
		/** @type {Buffer | null} */
		let held = null;
		const flush = () => {
			while (held && credit > 0) {
				const n = Math.min(credit, held.length);
				ws.send(held.subarray(0, n));
				credit -= n;
				held = n < held.length ? held.subarray(n) : null;
			}
			if (held || credit <= 0) socket.pause();
			else socket.resume();
		};
		socket.on("data", (chunk) => {
			held = held ? Buffer.concat([held, chunk]) : chunk;
			flush();
		});
		socket.on("drain", () => ws.resume());
		ws.on("message", (data, isBinary) => {
			if (!isBinary) {
				let m;
				try {
					m = JSON.parse(data.toString());
				} catch {
					return;
				}
				if (Number.isSafeInteger(m?.credit) && m.credit > 0) {
					credit += m.credit;
					flush();
				}
				return;
			}
			if (!socket.write(/** @type {Buffer} */ (data))) ws.pause();
		});
		const end = () => {
			pipes.delete(entry);
			socket.destroy();
			if (ws.readyState <= 1) ws.close(1000);
		};
		ws.once("close", () => {
			pipes.delete(entry);
			socket.end();
			setTimeout(() => socket.destroy(), 5000).unref();
		});
		ws.once("error", end);
		socket.once("close", end);
		flush();
	}

	return {
		async listen() {
			server.listen(port, "127.0.0.1");
			await once(server, "listening");
			return /** @type {import("node:net").AddressInfo} */ (server.address()).port;
		},
		/** @param {(id: string) => void} send */
		attach(send) {
			sendDial = send;
		},
		detach() {
			sendDial = null;
			for (const id of [...pending.keys()]) drop(id);
			for (const { socket, ws } of [...pipes]) {
				socket.destroy();
				ws.close(1000);
			}
		},
		has: (id) => pending.has(id),
		accept(ws, id) {
			const p = pending.get(id);
			if (!p) return false;
			pending.delete(id);
			clearTimeout(p.timer);
			p.socket.removeAllListeners("close");
			pipe(ws, p.socket);
			log(`adb connection ${id.slice(0, 6)} open`);
			return true;
		},
		failed: (id) => drop(id),
		async close() {
			this.detach();
			await new Promise((r) => server.close(r));
		},
	};
}
