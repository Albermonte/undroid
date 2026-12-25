import { test } from "node:test";
import assert from "node:assert/strict";
import { disksClosed } from "../../web/agent/disk-closed.js";

const named = (name) => new DOMException(name, name);

/**
 * OPFS as the SDK lays a data disk out. Each file says how many more times
 * opening it finds another worker's handle (`held`), or the error it gives.
 */
function opfs(disks) {
	const directory = (files) => ({
		async *values() {
			yield { kind: "directory", name: "not-a-file" };
			for (const [name, file] of Object.entries(files)) {
				yield {
					kind: "file",
					name,
					async createSyncAccessHandle() {
						if (file.held > 0) {
							file.held--;
							throw named("NoModificationAllowedError");
						}
						if (file.error) throw named(file.error);
						file.open = (file.open ?? 0) + 1;
						return { close: () => void file.open-- };
					},
				};
			}
		},
	});
	return {
		async getDirectoryHandle(name) {
			if (name !== "kwdisk" || !disks) throw named("NotFoundError");
			return {
				async getDirectoryHandle(disk) {
					if (!disks[disk]) throw named("NotFoundError");
					return directory(disks[disk]);
				},
			};
		},
	};
}

function waits() {
	let count = 0;
	return { onWait: () => void count++, count: () => count };
}

test("no disk saved: closed, without waiting", async () => {
	const w = waits();
	await disksClosed(opfs(null), ["data-1"], w.onWait, 1);
	await disksClosed(opfs({}), ["data-1"], w.onWait, 1);
	assert.equal(w.count(), 0);
});

test("a disk no worker has open: closed, and every file it tried is let go again", async () => {
	const files = { meta: {}, e0: {}, e1: {} };
	const w = waits();
	await disksClosed(opfs({ "data-1": files }), ["data-1"], w.onWait, 1);
	assert.equal(w.count(), 0);
	assert.deepEqual(files, { meta: { open: 0 }, e0: { open: 0 }, e1: { open: 0 } });
});

test("a worker still has a file open: waits until it lets go, and says so once", async () => {
	const files = { meta: {}, e0: { held: 3 } };
	const earlier = { meta: { held: 2 } };
	const w = waits();
	await disksClosed(opfs({ "data-2": files, "data-1": earlier }), ["data-2", "data-1"], w.onWait, 1);
	assert.equal(w.count(), 1);
	assert.deepEqual(files, { meta: { open: 0 }, e0: { held: 0, open: 0 } });
	assert.deepEqual(earlier, { meta: { held: 0, open: 0 } });
});

test("a file removed meanwhile is not a held one", async () => {
	const w = waits();
	await disksClosed(opfs({ "data-1": { meta: { error: "NotFoundError" } } }), ["data-1"], w.onWait, 1);
	assert.equal(w.count(), 0);
});

test("an error that is not a held file is not waited on", async () => {
	const w = waits();
	await assert.rejects(disksClosed(opfs({ "data-1": { meta: { error: "NotAllowedError" } } }), ["data-1"], w.onWait, 1), { name: "NotAllowedError" });
	assert.equal(w.count(), 0);
});
