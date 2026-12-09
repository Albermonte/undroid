// SPDX-License-Identifier: MIT

const BLOCK = 512;
const padded = (n) => Math.ceil(n / BLOCK) * BLOCK;

/**
 * Fetch ./scripts/<name> for each name and pack them into one tar archive,
 * for the guest to unpack into /mnt/host. Rejects on the first file the
 * server does not answer with 2xx.
 * @param {string[]} names
 * @param {(url: string) => Promise<Response>} get
 */
export async function fetchGuestFiles(names, get = (url) => fetch(url)) {
	const files = await Promise.all(names.map(async (name) => {
		const url = `./scripts/${name}`;
		const res = await get(url);
		if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
		return { name, data: new Uint8Array(await res.arrayBuffer()) };
	}));
	return tar(files);
}

/** @param {{ name: string, data: Uint8Array }[]} files */
function tar(files) {
	const size = files.reduce((n, f) => n + BLOCK + padded(f.data.length), 2 * BLOCK);
	const out = new Uint8Array(size);
	let at = 0;
	for (const { name, data } of files) {
		out.set(ustarHeader(name, data.length), at);
		out.set(data, at + BLOCK);
		at += BLOCK + padded(data.length);
	}
	return out;
}

function ustarHeader(name, length) {
	const h = new Uint8Array(BLOCK);
	const put = (offset, width, text) => new TextEncoder().encodeInto(text, h.subarray(offset, offset + width));
	const octal = (n, digits) => n.toString(8).padStart(digits, "0");
	put(0, 100, name);
	put(100, 8, octal(0o755, 7));
	put(108, 8, octal(0, 7));
	put(116, 8, octal(0, 7));
	put(124, 12, octal(length, 11));
	put(136, 12, octal(0, 11));
	put(148, 8, " ".repeat(8));
	put(156, 1, "0");
	put(257, 8, "ustar\u000000");
	put(148, 8, `${octal(h.reduce((sum, b) => sum + b, 0), 6)}\u0000 `);
	return h;
}
