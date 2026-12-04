// SPDX-License-Identifier: MIT

import { importDataDisk } from "../sdk/web.mjs";

self.addEventListener("message", async ({ data }) => {
	if (data?.op !== "import") return;
	try {
		const { blocks } = await importDataDisk(data.bytes, {
			name: data.name,
			version: data.version,
			size: data.size,
			waitMs: data.waitMs,
			backend: "opfs",
		});
		self.postMessage({ ok: true, blocks });
	} catch (e) {
		self.postMessage({ ok: false, message: e?.message || String(e) });
	}
});
