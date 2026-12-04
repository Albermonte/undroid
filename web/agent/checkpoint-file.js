// SPDX-License-Identifier: MIT

import { AgentError } from "./core.js";

export const MAGIC = "UNDROID-CHECKPOINT\n";
export const FORMAT = 1;

const MAGIC_BYTES = new TextEncoder().encode(MAGIC);
const PREFIX = MAGIC_BYTES.length + 4;
const MAX_HEADER = 65536;
const FIELDS = ["build", "created", "dataName", "dataVersion", "format", "imageBytes", "name", "size"];
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const PRINTABLE = /^[\x20-\x7e]{1,256}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const KWSPARSE_MAGIC = new TextEncoder().encode("KWSPARS1");
const KWSPARSE_HEADER = 24;
const BLOCK_SIZE = 4096;

const notOurs = (why) => new AgentError("BAD_ARGS", `not an Undroid checkpoint: ${why}`);
const EXT4_MAGIC_AT = 1080;
const EXT4_LABEL_AT = 1144;
const EXT4_LABEL_BYTES = 16;
const DATA_LABEL = new TextEncoder().encode("data");
const damaged = (why) => new AgentError("BAD_ARGS", `the disk image is damaged: ${why}`);

export function validName(name) {
	return typeof name === "string" && NAME.test(name);
}

export function encodeHeader(meta) {
	const body = new TextEncoder().encode(JSON.stringify(meta));
	const out = new Uint8Array(PREFIX + body.length);
	out.set(MAGIC_BYTES);
	new DataView(out.buffer).setUint32(MAGIC_BYTES.length, body.length, true);
	out.set(body, PREFIX);
	return out;
}

function checkMeta(m) {
	if (!m || typeof m !== "object" || Array.isArray(m)) throw notOurs("its header is not an object");
	const keys = Object.keys(m).sort();
	if (keys.join() !== FIELDS.join()) throw notOurs("its header has missing or unknown fields");
	if (m.format !== FORMAT) throw notOurs(`format ${String(m.format).slice(0, 16)} is not ${FORMAT}`);
	if (!validName(m.name)) throw notOurs("its name is not a checkpoint name");
	if (typeof m.created !== "string" || !ISO_DATE.test(m.created) || Number.isNaN(Date.parse(m.created))) {
		throw notOurs("its date is not an ISO date");
	}
	for (const field of ["dataName", "dataVersion", "build"]) {
		if (typeof m[field] !== "string" || !PRINTABLE.test(m[field])) throw notOurs(`its ${field} is not 1 to 256 printable characters`);
	}
	if (!Number.isSafeInteger(m.size) || m.size <= 0) throw notOurs("its disk size is not a number of bytes");
	if (!Number.isSafeInteger(m.imageBytes) || m.imageBytes < 0) throw notOurs("its image length is not a number of bytes");
	return {
		format: m.format,
		name: m.name,
		created: m.created,
		dataName: m.dataName,
		dataVersion: m.dataVersion,
		size: m.size,
		build: m.build,
		imageBytes: m.imageBytes,
	};
}

export async function readHeader(blob) {
	const prefix = new Uint8Array(await blob.slice(0, PREFIX).arrayBuffer());
	if (prefix.length < PREFIX || !MAGIC_BYTES.every((b, i) => prefix[i] === b)) throw notOurs("it does not start with the checkpoint header");
	const length = new DataView(prefix.buffer).getUint32(MAGIC_BYTES.length, true);
	if (length > MAX_HEADER) throw notOurs("its header is too long");
	const body = new Uint8Array(await blob.slice(PREFIX, PREFIX + length).arrayBuffer());
	if (body.length !== length) throw notOurs("its header is cut short");
	let parsed;
	try {
		parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
	} catch {
		throw notOurs("its header is not JSON");
	}
	const meta = checkMeta(parsed);
	const imageOffset = PREFIX + length;
	if (blob.size !== imageOffset + meta.imageBytes) throw new AgentError("BAD_ARGS", "the checkpoint file is cut short or has extra bytes");
	return { meta, imageOffset };
}

export function freeName(name, taken) {
	if (!taken.has(name)) return name;
	for (let n = 2; ; n++) {
		const suffix = `-${n}`;
		const candidate = `${name.slice(0, 64 - suffix.length)}${suffix}`;
		if (!taken.has(candidate)) return candidate;
	}
}

function readImageHeader(head, want) {
	if (!KWSPARSE_MAGIC.every((b, i) => head[i] === b)) throw damaged("it is not a kwsparse image");
	const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
	const size = Number(dv.getBigUint64(8, true));
	const blockSize = dv.getUint32(16, true);
	const count = dv.getUint32(20, true);
	if (blockSize !== BLOCK_SIZE) throw new AgentError("BAD_ARGS", `the disk image's block size is ${blockSize}, not ${BLOCK_SIZE}`);
	if (size !== want.size) throw new AgentError("BAD_ARGS", `the disk image's size is ${size} bytes, the phone's disk is ${want.size}`);
	return { size, blockSize, count };
}

function holdsDataFilesystem(block) {
	const label = block.subarray(EXT4_LABEL_AT, EXT4_LABEL_AT + EXT4_LABEL_BYTES);
	return block[EXT4_MAGIC_AT] === 0x53 && block[EXT4_MAGIC_AT + 1] === 0xef && DATA_LABEL.every((b, i) => label[i] === b) && label[DATA_LABEL.length] === 0;
}

export async function checkImage(stream, want) {
	const reader = stream.pipeThrough(new DecompressionStream("gzip")).getReader();
	const head = new Uint8Array(KWSPARSE_HEADER);
	const entry = new Uint8Array(8);
	const entryView = new DataView(entry.buffer);
	let headFill = 0;
	let geometry = { size: 0, blockSize: BLOCK_SIZE, count: 0 };
	let entryFill = 0;
	let entries = 0;
	let previous = -1;
	let dataBytes = 0;
	let firstBlock = -1;
	const superblock = new Uint8Array(EXT4_LABEL_AT + EXT4_LABEL_BYTES);
	let superblockFill = 0;
	try {
		for (;;) {
			let chunk;
			try {
				const r = await reader.read();
				if (r.done) break;
				chunk = r.value;
			} catch {
				throw damaged("its gzip stream is broken");
			}
			let at = 0;
			if (headFill < KWSPARSE_HEADER) {
				at = Math.min(KWSPARSE_HEADER - headFill, chunk.length);
				head.set(chunk.subarray(0, at), headFill);
				headFill += at;
				if (headFill < KWSPARSE_HEADER) continue;
				geometry = readImageHeader(head, want);
			}
			while (at < chunk.length && entries < geometry.count) {
				const take = Math.min(8 - entryFill, chunk.length - at);
				entry.set(chunk.subarray(at, at + take), entryFill);
				entryFill += take;
				at += take;
				if (entryFill < 8) continue;
				const block = Number(entryView.getBigUint64(0, true));
				if (!(block > previous) || (block + 1) * geometry.blockSize > geometry.size) throw damaged("its block list is out of order");
				if (entries === 0) firstBlock = block;
				previous = block;
				entries++;
				entryFill = 0;
			}
			const rest = chunk.subarray(at);
			const take = Math.min(superblock.length - superblockFill, rest.length);
			superblock.set(rest.subarray(0, take), superblockFill);
			superblockFill += take;
			dataBytes += rest.length;
			if (dataBytes > geometry.count * geometry.blockSize) throw damaged("it has more bytes than its blocks");
		}
	} catch (e) {
		reader.cancel().catch(() => {});
		throw e;
	}
	if (headFill < KWSPARSE_HEADER || entries < geometry.count || dataBytes !== geometry.count * geometry.blockSize) {
		throw damaged("it is cut short");
	}
	if (firstBlock !== 0 || !holdsDataFilesystem(superblock)) throw new AgentError("BAD_ARGS", "the disk image holds no Android data filesystem");
	return { blocks: geometry.count };
}

export async function validateCheckpoint(blob, data) {
	const { meta, imageOffset } = await readHeader(blob);
	if (meta.dataName !== data.name) throw new AgentError("BAD_ARGS", `this checkpoint is of the disk "${meta.dataName}", not "${data.name}"`);
	if (meta.size !== data.size) throw new AgentError("BAD_ARGS", `this checkpoint is of a ${meta.size}-byte disk, the phone's is ${data.size}`);
	await checkImage(blob.slice(imageOffset).stream(), data);
	return { meta, imageOffset };
}

export function fileName(name, date) {
	return `undroid-${name.replaceAll(" ", "-")}-${date.toISOString().slice(0, 10)}.undroid-checkpoint`;
}
