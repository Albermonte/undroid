// SPDX-License-Identifier: MIT

// Where the SDK keeps an OPFS data disk: kwdisk/<name>-<version>/, each file
// under a sync access handle of its kernel worker.
const ROOT = "kwdisk";
const RETRY_MS = 100;

const missing = (e) => e?.name === "NotFoundError";

async function stillOpen(dir) {
	for await (const entry of dir.values()) {
		if (entry.kind !== "file") continue;
		try {
			(await entry.createSyncAccessHandle()).close();
		} catch (e) {
			if (e?.name === "NoModificationAllowedError") return true;
			if (!missing(e)) throw e;
		}
	}
	return false;
}

/**
 * Resolves once no worker has these disks open. A page that is gone leaves
 * its kernel worker running a moment longer, with the disk's files still
 * locked, and OPFS tells nobody when they are let go, so this asks again
 * until they are. It does not give up: call it where nothing alive can hold
 * the disks (the page holds their Web Locks). Runs in a dedicated worker.
 * @param root OPFS's root directory
 * @param {string[]} disks each "<name>-<version>"
 * @param {() => void} onWait called once, when a disk is found open
 */
export async function disksClosed(root, disks, onWait, retryMs = RETRY_MS) {
	let waited = false;
	for (const disk of disks) {
		for (;;) {
			const dir = await root
				.getDirectoryHandle(ROOT)
				.then((all) => all.getDirectoryHandle(disk))
				.catch((e) => (missing(e) ? null : Promise.reject(e)));
			if (!dir || !(await stillOpen(dir))) break;
			if (!waited) onWait();
			waited = true;
			await new Promise((resolve) => setTimeout(resolve, retryMs));
		}
	}
}
