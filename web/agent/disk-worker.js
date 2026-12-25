// SPDX-License-Identifier: MIT

import { disksClosed } from "./disk-closed.js";

self.addEventListener("message", async ({ data }) => {
	try {
		if (data?.op === "import") {
			// the SDK is loaded here, so that every boot's "closed" does not pay for it
			const { importDataDisk } = await import("../sdk/web.mjs");
			const { blocks } = await importDataDisk(data.bytes, {
				name: data.name,
				version: data.version,
				size: data.size,
				waitMs: data.waitMs,
				backend: "opfs",
			});
			self.postMessage({ ok: true, blocks });
		} else if (data?.op === "closed") {
			await disksClosed(await navigator.storage.getDirectory(), data.disks, () => self.postMessage({ waiting: true }));
			self.postMessage({ ok: true });
		}
	} catch (e) {
		self.postMessage({ ok: false, message: e?.message || String(e) });
	}
});
