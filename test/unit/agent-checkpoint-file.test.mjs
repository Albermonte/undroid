import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeKwsparse } from "unkernel";
import { AgentError } from "../../web/agent/core.js";
import {
	MAGIC,
	FORMAT,
	validName,
	encodeHeader,
	readHeader,
	freeName,
	checkImage,
	validateCheckpoint,
	fileName,
} from "../../web/agent/checkpoint-file.js";

const GIB4 = 4 * 1024 ** 3;
const isBadArgs = (pattern = /./) => (e) => e instanceof AgentError && e.code === "BAD_ARGS" && pattern.test(e.message);

async function gzip(bytes) {
	return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}

const filled = (n, byte) => new Uint8Array(n).fill(byte);

function dataSuperblock(blockSize = 4096) {
	const block = new Uint8Array(blockSize);
	block.set([0x53, 0xef], 1080);
	block.set(new TextEncoder().encode("data"), 1144);
	return block;
}

function rawImage({ size = GIB4, blockSize = 4096, blocks = undefined } = {}) {
	return encodeKwsparse({ size, blockSize, blocks: blocks ?? [[0, dataSuperblock(blockSize)], [5, filled(blockSize, 2)], [9, filled(blockSize, 3)]] });
}

function meta(over = {}) {
	return {
		format: FORMAT,
		name: "logged in",
		created: "2026-12-04T10:00:00.000Z",
		dataName: "redroid16-data",
		dataVersion: "preboot-3",
		size: GIB4,
		build: "redroid/redroid_arm64/redroid_arm64:16/BP2A/1:userdebug/test-keys",
		imageBytes: 0,
		...over,
	};
}

async function checkpointFile(over = {}, image = undefined) {
	const gz = image ?? (await gzip(rawImage()));
	const m = meta({ imageBytes: gz.length, ...over });
	const header = encodeHeader(m);
	return { blob: new Blob([header, gz]), meta: m, headerBytes: header.length };
}

function rawHeader(json) {
	const body = new TextEncoder().encode(json);
	const out = new Uint8Array(MAGIC.length + 4 + body.length);
	out.set(new TextEncoder().encode(MAGIC));
	new DataView(out.buffer).setUint32(MAGIC.length, body.length, true);
	out.set(body, MAGIC.length + 4);
	return out;
}

test("header round-trips", async () => {
	const { blob, meta: m, headerBytes } = await checkpointFile();
	const read = await readHeader(blob);
	assert.deepEqual(read.meta, m);
	assert.equal(read.imageOffset, headerBytes);
	assert.equal(headerBytes, MAGIC.length + 4 + new TextEncoder().encode(JSON.stringify(m)).length);
});

test("a file without the magic, with a huge length, bad JSON, a missing field, or cut short is refused with BAD_ARGS", async () => {
	const { blob } = await checkpointFile();
	const valid = new Uint8Array(await blob.arrayBuffer());
	const noMagic = valid.slice();
	noMagic[0] = 0x58;
	const huge = valid.slice();
	new DataView(huge.buffer).setUint32(MAGIC.length, 65537, true);
	const missing = { ...meta() };
	delete missing.build;
	for (const { label, bytes, pattern } of [
		{ label: "no magic", bytes: noMagic, pattern: /not an Undroid checkpoint/ },
		{ label: "huge length", bytes: huge, pattern: /not an Undroid checkpoint/ },
		{ label: "bad JSON", bytes: rawHeader("{"), pattern: /not an Undroid checkpoint/ },
		{ label: "missing field", bytes: rawHeader(JSON.stringify(missing)), pattern: /not an Undroid checkpoint/ },
		{ label: "cut short", bytes: valid.slice(0, -1), pattern: /cut short or has extra bytes/ },
	]) {
		await assert.rejects(readHeader(new Blob([bytes])), isBadArgs(pattern), label);
	}
	await assert.rejects(readHeader(new Blob([rawHeader(JSON.stringify({ ...meta(), extra: 1 }))])), isBadArgs(/not an Undroid checkpoint/));
	await assert.rejects(readHeader(new Blob([rawHeader(JSON.stringify(meta({ format: 2 })))])), isBadArgs(/not an Undroid checkpoint/));
	await assert.rejects(readHeader(new Blob([rawHeader(JSON.stringify(meta({ created: "yesterday" })))])), isBadArgs(/not an Undroid checkpoint/));
	await assert.rejects(readHeader(new Blob([rawHeader(JSON.stringify(meta({ size: "4" })))])), isBadArgs(/not an Undroid checkpoint/));
});

test("a header with markup in its name or an overlong build is refused", async () => {
	for (const over of [{ name: "<img src=x onerror=alert(1)>" }, { build: "b".repeat(300) }, { dataVersion: "a\nb" }]) {
		const { blob } = await checkpointFile(over);
		await assert.rejects(readHeader(blob), isBadArgs(/not an Undroid checkpoint/), JSON.stringify(over).slice(0, 40));
	}
});

test("names allow letters, digits, space, dot, dash, underscore, 1 to 64 chars", () => {
	for (const ok of ["a", "Logged in 2", "v1.2_test-3", "x".repeat(64)]) assert.equal(validName(ok), true, ok);
	for (const bad of ["", " lead", "-dash", ".dot", "x".repeat(65), "a/b", "a<b", "ñ", "a\nb"]) assert.equal(validName(bad), false, bad);
});

test("freeName adds -2, -3 and stays a valid name", () => {
	assert.equal(freeName("one", new Set()), "one");
	assert.equal(freeName("one", new Set(["one"])), "one-2");
	assert.equal(freeName("one", new Set(["one", "one-2"])), "one-3");
	const long = "x".repeat(64);
	const free = freeName(long, new Set([long]));
	assert.equal(free.length, 64);
	assert.ok(free.endsWith("-2"));
	assert.equal(validName(free), true);
});

test("checkImage accepts a real image and counts its blocks", async () => {
	const gz = await gzip(rawImage());
	assert.deepEqual(await checkImage(new Blob([gz]).stream(), { size: GIB4 }), { blocks: 3 });
});

test("checkImage refuses an image that holds no ext4 data filesystem", async () => {
	const labelled = (label) => {
		const block = dataSuperblock();
		block.fill(0, 1144, 1160);
		block.set(new TextEncoder().encode(label), 1144);
		return block;
	};
	const cases = {
		"no blocks": [],
		"block 0 missing": [[5, dataSuperblock()]],
		"no ext4 magic": [[0, filled(4096, 1)]],
		"another label": [[0, labelled("date")]],
		"a longer label": [[0, labelled("database")]],
	};
	for (const [name, blocks] of Object.entries(cases)) {
		const gz = await gzip(rawImage({ blocks }));
		await assert.rejects(checkImage(new Blob([gz]).stream(), { size: GIB4 }), isBadArgs(/no Android data filesystem/), name);
	}
});

test("checkImage refuses a truncated body, a corrupted gzip, the wrong block size and the wrong disk size", async () => {
	const raw = rawImage();
	const truncated = await gzip(raw.slice(0, -1));
	const corrupted = await gzip(raw);
	for (let i = 20; i < 60; i++) corrupted[i] ^= 0xff;
	const bigBlocks = await gzip(rawImage({ blockSize: 8192 }));
	const otherSize = await gzip(rawImage({ size: 2 * 1024 ** 3 }));
	for (const { label, gz, pattern } of [
		{ label: "truncated", gz: truncated, pattern: /damaged/ },
		{ label: "corrupted", gz: corrupted, pattern: /damaged/ },
		{ label: "block size", gz: bigBlocks, pattern: /block size/ },
		{ label: "disk size", gz: otherSize, pattern: /size/ },
	]) {
		await assert.rejects(checkImage(new Blob([gz]).stream(), { size: GIB4 }), isBadArgs(pattern), label);
	}
	const unsorted = raw.slice();
	const dv = new DataView(unsorted.buffer);
	dv.setBigUint64(24, 9n, true);
	dv.setBigUint64(40, 0n, true);
	await assert.rejects(checkImage(new Blob([await gzip(unsorted)]).stream(), { size: GIB4 }), isBadArgs(/damaged/));
	const noMagic = raw.slice();
	noMagic[0] = 0;
	await assert.rejects(checkImage(new Blob([await gzip(noMagic)]).stream(), { size: GIB4 }), isBadArgs(/damaged/));
});

test("validateCheckpoint refuses a checkpoint of another disk", async () => {
	const { blob, meta: m, headerBytes } = await checkpointFile();
	assert.deepEqual(await validateCheckpoint(blob, { name: "redroid16-data", size: GIB4 }), { meta: m, imageOffset: headerBytes });
	await assert.rejects(validateCheckpoint(blob, { name: "other-data", size: GIB4 }), isBadArgs());
	const other = await checkpointFile({ size: 2 * 1024 ** 3 });
	await assert.rejects(validateCheckpoint(other.blob, { name: "redroid16-data", size: GIB4 }), isBadArgs());
});

test("fileName uses the date and replaces spaces", () => {
	assert.equal(fileName("logged in", new Date("2026-12-04T10:00:00Z")), "undroid-logged-in-2026-12-04.undroid-checkpoint");
});
