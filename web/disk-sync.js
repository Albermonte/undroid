// SPDX-License-Identifier: MIT

/** @typedef {{ addEventListener(type: string, listener: () => void): void }} Events */

const HIDDEN_SYNC_TIMEOUT_MS = 60_000;

/**
 * Write the guest's disks when the page is hidden or left. The request waits a
 * minute before it gives up: unkernel's sync request is one interrupt bit, and
 * a request that times out clears it for every other request still waiting,
 * such as a reboot's.
 * @param {(opts: { timeout: number }) => Promise<boolean>} sync
 * @param {Events & { readonly visibilityState: string }} doc
 * @param {Events} win
 */
export function syncWhenHidden(sync, doc, win) {
	const write = () => void sync({ timeout: HIDDEN_SYNC_TIMEOUT_MS });
	doc.addEventListener("visibilitychange", () => {
		if (doc.visibilityState === "hidden") write();
	});
	win.addEventListener("pagehide", write);
}
