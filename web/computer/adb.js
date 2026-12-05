// SPDX-License-Identifier: MIT

/**
 * One adb connection: the helper's /adb WebSocket (as streams) and a vsock
 * connection to adbd. The helper's bytes go to the guest one message at a
 * time, each followed by its credit; the guest's bytes go to the helper with
 * the stream's backpressure. Either side ending closes both.
 * @param {{
 *   socket: { readable: ReadableStream<ArrayBuffer | Uint8Array | string>, writable: WritableStream<Uint8Array | string>, close(): void },
 *   conn: { readable: ReadableStream<Uint8Array>, writable: WritableStream<Uint8Array>, close(): void },
 * }} ends
 */
export async function pipeAdb({ socket, conn }) {
	const toHelper = socket.writable.getWriter();
	const toGuest = conn.writable.getWriter();
	const fromGuest = conn.readable.getReader();
	const fromHelper = socket.readable.getReader();
	const up = async () => {
		for (;;) {
			const { value, done } = await fromGuest.read();
			if (done) return;
			await toHelper.write(value);
		}
	};
	const down = async () => {
		for (;;) {
			const { value, done } = await fromHelper.read();
			if (done) return;
			if (typeof value === "string") continue;
			const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
			await toGuest.write(bytes);
			await toHelper.write(JSON.stringify({ credit: bytes.byteLength }));
		}
	};
	await Promise.race([up(), down()]).catch(() => {});
	fromGuest.cancel().catch(() => {});
	fromHelper.cancel().catch(() => {});
	socket.close();
	conn.close();
}
