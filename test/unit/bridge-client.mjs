import WebSocket from "ws";

/** A page's side of the helper's WebSockets, for tests: JSON frames in order, binary frames apart. */
export function bridgeClient(port, origin) {
	const open = (path) => new Promise((resolve) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { origin });
		const texts = [], binary = [], waiters = [];
		let closeCode = null;
		const closed = new Promise((r) => ws.on("close", (code) => { closeCode = code; r(code); }));
		ws.on("message", (data, isBinary) => {
			if (isBinary) return binary.push(/** @type {Buffer} */ (data));
			texts.push(JSON.parse(data.toString()));
			while (waiters.length && texts.length) waiters.shift()(texts.shift());
		});
		ws.on("unexpected-response", (_, res) => resolve({ status: res.statusCode }));
		ws.on("error", () => resolve({ status: 0 }));
		ws.on("open", () => resolve({
			status: 101,
			ws,
			binary,
			closed,
			closeCode: () => closeCode,
			send: (msg) => ws.send(JSON.stringify(msg)),
			next: () => new Promise((r) => texts.length ? r(texts.shift()) : waiters.push(r)),
			close: () => ws.close(),
		}));
	});
	const pair = async (code) => {
		const p = await open("/pair");
		p.send({ code: code.split("@")[0].replace(/\D/g, "") });
		const r = await p.next();
		if (!r.ok) throw new Error(`pairing refused: ${r.reason}`);
		return r.token;
	};
	return { open, pair };
}
