// SPDX-License-Identifier: MIT
// Local preview of .build/site with COOP/COEP (SharedArrayBuffer).
//   node scripts/serve-site.mjs [port, default 8787]
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serveFdroid } from "./fdroid.mjs";
import { attachWisp } from "./wisp-node.mjs";

const root = resolve(fileURLToPath(new URL("../.build/site", import.meta.url)));
const port = Number(process.argv[2] || 8787);
const types = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".json": "application/json",
	".wasm": "application/wasm",
	".svg": "image/svg+xml",
	".png": "image/png",
	".woff2": "font/woff2",
	".gz": "application/gzip",
	".webmanifest": "application/manifest+json",
	".txt": "text/plain; charset=utf-8",
	".xml": "application/xml",
	".sh": "text/plain; charset=utf-8",
};

const headers = {
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Embedder-Policy": "require-corp",
	"Cross-Origin-Resource-Policy": "same-origin",
	"X-Content-Type-Options": "nosniff",
};

const server = createServer((req, res) => {
	const url = new URL(req.url || "/", "http://127.0.0.1");
	if (url.pathname.startsWith("/fdroid/")) {
		void serveFdroid(url.pathname, req.method, res);
		return;
	}
	if (url.pathname === "/tv") {
		res.writeHead(301, { ...headers, location: `/tv/${url.search}` });
		res.end();
		return;
	}
	let path = decodeURIComponent(url.pathname);
	if (path === "/bridge") path = "/bridge.html";
	if (path.endsWith("/")) path += "index.html";
	const file = normalize(join(root, path));
	if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
		res.writeHead(404, headers);
		res.end("not found");
		return;
	}
	const st = statSync(file);
	const ext = extname(file);
	res.writeHead(200, {
		...headers,
		"content-type": types[ext] || "application/octet-stream",
		"content-length": st.size,
		// html/js must not stick: a new /data version is otherwise ignored
		...((ext === ".html" || ext === ".js" || ext === ".mjs" || ext === ".json")
			? { "Cache-Control": "no-store" }
			: {}),
	});
	createReadStream(file).pipe(res);
});
attachWisp(server);
server.listen(port, "127.0.0.1", () => {
	console.log(`http://127.0.0.1:${port}/  (${root})`);
});
