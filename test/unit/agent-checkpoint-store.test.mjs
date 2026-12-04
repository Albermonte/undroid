import { test } from "node:test";
import assert from "node:assert/strict";
import { openStore } from "../../web/agent/checkpoint-store.js";

function fakeDir() {
	const entries = new Map();
	const refused = new Set();
	const notFound = () => new DOMException("not found", "NotFoundError");
	const dir = {
		entries,
		refuse: (suffix) => refused.add(suffix),
		async getDirectoryHandle() {
			return dir;
		},
		async getFileHandle(name, { create = false } = {}) {
			if ([...refused].some((suffix) => name.endsWith(suffix))) throw new DOMException("refused", "NotAllowedError");
			if (!entries.has(name)) {
				if (!create) throw notFound();
				entries.set(name, new Blob([]));
			}
			return {
				getFile: async () => new File([entries.get(name)], name),
				createWritable: async () => {
					const chunks = [];
					return new WritableStream({ write: (c) => void chunks.push(c), close: () => void entries.set(name, new Blob(chunks)) });
				},
			};
		},
		async removeEntry(name) {
			if (!entries.delete(name)) throw notFound();
		},
		async *keys() {
			yield* entries.keys();
		},
	};
	return dir;
}

const opfsStore = (dir) => openStore("opfs", { opfsRoot: async () => dir, openDb: undefined });

test("opfs: has and get fail when the browser refuses, instead of answering missing or trusted", async () => {
	const dir = fakeDir();
	const store = await opfsStore(dir);
	await store.put("one", new File(["x"], "one"), { untrusted: true });
	assert.equal((await store.get("one"))?.untrusted, true);
	dir.refuse(".untrusted");
	await assert.rejects(store.get("one"), { name: "NotAllowedError" });
	dir.refuse(".undroid-checkpoint");
	await assert.rejects(store.has("one"), { name: "NotAllowedError" });
});

test("opfs: remove says whether the checkpoint was there", async () => {
	const dir = fakeDir();
	const store = await opfsStore(dir);
	await store.put("one", new File(["x"], "one"), { untrusted: true });
	assert.equal(await store.remove("one"), true);
	assert.equal(dir.entries.size, 0);
	assert.equal(await store.remove("one"), false);
});
