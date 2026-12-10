// SPDX-License-Identifier: MIT

import { readHeader } from "./checkpoint-file.js";

const DIR = "undroid-checkpoints";
const DB = "undroid-checkpoints";
const FILES = "files";
const EXT = ".undroid-checkpoint";
const UNTRUSTED = ".untrusted";

/** @returns {<T>(fn: () => T | PromiseLike<T>) => Promise<T>} */
function inOrder() {
	let tail = Promise.resolve();
	return (fn) => {
		const result = tail.then(fn);
		tail = result.then(
			() => {},
			() => {},
		);
		return result;
	};
}

async function describe(name, file, untrusted) {
	try {
		const { meta } = await readHeader(file);
		return { ...meta, name, bytes: file.size, untrusted };
	} catch {
		return null;
	}
}

const newestFirst = (a, b) => b.created.localeCompare(a.created);

function opfsBackend(dir) {
	const fileName = (name) => `${encodeURIComponent(name)}${EXT}`;
	const markName = (name) => `${encodeURIComponent(name)}${UNTRUSTED}`;
	const missing = (e) => (e?.name === "NotFoundError" ? false : Promise.reject(e));
	const exists = (n) => dir.getFileHandle(n).then(() => true, missing);
	const removeEntry = (n) => dir.removeEntry(n).then(() => true, missing);
	return {
		async list() {
			const names = [];
			const marks = new Set();
			for await (const key of dir.keys()) {
				if (key.endsWith(EXT)) names.push(decodeURIComponent(key.slice(0, -EXT.length)));
				else if (key.endsWith(UNTRUSTED)) marks.add(decodeURIComponent(key.slice(0, -UNTRUSTED.length)));
			}
			const rows = await Promise.all(
				names.map(async (name) => describe(name, await (await dir.getFileHandle(fileName(name))).getFile(), marks.has(name))),
			);
			return rows.filter(Boolean);
		},
		async put(name, file, { untrusted }) {
			if (untrusted) await dir.getFileHandle(markName(name), { create: true });
			const handle = await dir.getFileHandle(fileName(name), { create: true });
			const writable = await handle.createWritable();
			await file.stream().pipeTo(writable);
			if (!untrusted) await removeEntry(markName(name));
		},
		async get(name) {
			let handle;
			try {
				handle = await dir.getFileHandle(fileName(name));
			} catch {
				return null;
			}
			return { file: await handle.getFile(), untrusted: await exists(markName(name)) };
		},
		async remove(name) {
			const removed = await removeEntry(fileName(name));
			await removeEntry(markName(name));
			return removed;
		},
		has: (name) => exists(fileName(name)),
	};
}

function request(req) {
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

function idbBackend(db) {
	const store = (mode) => db.transaction(FILES, mode).objectStore(FILES);
	const done = (tx) =>
		new Promise((resolve, reject) => {
			tx.oncomplete = () => resolve(undefined);
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error);
		});
	return {
		async list() {
			const s = store("readonly");
			const [keys, values] = await Promise.all([request(s.getAllKeys()), request(s.getAll())]);
			const rows = await Promise.all(keys.map((name, i) => describe(String(name), values[i].file, !!values[i].untrusted)));
			return rows.filter(Boolean);
		},
		async put(name, file, { untrusted }) {
			const s = store("readwrite");
			s.put({ file, untrusted }, name);
			await done(s.transaction);
		},
		async get(name) {
			const value = await request(store("readonly").get(name));
			return value ? { file: value.file, untrusted: !!value.untrusted } : null;
		},
		async remove(name) {
			const s = store("readwrite");
			const count = request(s.count(name));
			s.delete(name);
			const [had] = await Promise.all([count, done(s.transaction)]);
			return had > 0;
		},
		has: async (name) => (await request(store("readonly").count(name))) > 0,
	};
}

async function openIdb(openDb, name) {
	const req = openDb(name, 1);
	req.onupgradeneeded = () => req.result.createObjectStore(FILES);
	return request(req);
}

export async function openStore(backend, { opfsRoot, openDb }, space = "") {
	const raw = backend === "opfs" ? opfsBackend(await (await opfsRoot()).getDirectoryHandle(DIR + space, { create: true })) : idbBackend(await openIdb(openDb, DB + space));
	const run = inOrder();
	return {
		list: () => run(async () => (await raw.list()).sort(newestFirst)),
		put: (name, file, o) => run(() => raw.put(name, file, o)),
		get: (name) => run(() => raw.get(name)),
		remove: (name) => run(() => raw.remove(name)),
		has: (name) => run(() => raw.has(name)),
	};
}
