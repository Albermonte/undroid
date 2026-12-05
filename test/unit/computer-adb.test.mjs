import { test } from "node:test";
import assert from "node:assert/strict";
import { pipeAdb } from "../../web/computer/adb.js";

/** One end of an in-memory duplex: what the test writes, the code reads, and the reverse. */
function duplex() {
	const buffered = () => new TransformStream(undefined, { highWaterMark: 64 }, { highWaterMark: 64 });
	const toCode = buffered();
	const fromCode = buffered();
	let closed = 0;
	const end = { readable: toCode.readable, writable: fromCode.writable, close: () => { closed++; } };
	const peer = { writer: toCode.writable.getWriter(), reader: fromCode.readable.getReader(), closes: () => closed };
	return { end, peer };
}

async function readN(reader, n) {
	const out = [];
	while (out.length < n) {
		const { value, done } = await reader.read();
		if (done) break;
		out.push(value);
	}
	return out;
}

test("pipeAdb carries bytes both ways and credits what reached the guest", async () => {
	const helper = duplex();
	const guest = duplex();
	const done = pipeAdb({ socket: helper.end, conn: guest.end });
	const sent = Promise.all([helper.peer.writer.write(Uint8Array.of(1, 2, 3)), helper.peer.writer.write(new Uint8Array(1000))]);
	assert.deepEqual(await readN(guest.peer.reader, 2), [Uint8Array.of(1, 2, 3), new Uint8Array(1000)]);
	const back = guest.peer.writer.write(Uint8Array.of(9, 8));
	const toHelper = await readN(helper.peer.reader, 3);
	await Promise.all([sent, back]);
	assert.deepEqual(toHelper.filter((m) => typeof m === "string").map((m) => JSON.parse(m)), [{ credit: 3 }, { credit: 1000 }]);
	assert.deepEqual(toHelper.filter((m) => typeof m !== "string"), [Uint8Array.of(9, 8)]);
	await guest.peer.writer.close();
	await done;
	assert.equal(helper.peer.closes(), 1);
	assert.equal(guest.peer.closes(), 1);
});

test("pipeAdb ignores text from the helper and ends when the helper side ends", async () => {
	const helper = duplex();
	const guest = duplex();
	const done = pipeAdb({ socket: helper.end, conn: guest.end });
	const sent = Promise.all([helper.peer.writer.write("not for the guest"), helper.peer.writer.write(Uint8Array.of(5))]);
	assert.deepEqual(await readN(guest.peer.reader, 1), [Uint8Array.of(5)]);
	assert.deepEqual(JSON.parse(String((await readN(helper.peer.reader, 1))[0])), { credit: 1 });
	await sent;
	await helper.peer.writer.close();
	await done;
	assert.equal(guest.peer.closes(), 1);
	assert.equal(helper.peer.closes(), 1);
});
