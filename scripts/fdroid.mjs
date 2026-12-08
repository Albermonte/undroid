// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { fetchFdroidApk } from "../cloudflare/fdroid.js";

const cache = fileURLToPath(new URL("../.build/fdroid-catalog.json", import.meta.url));
const repo = "https://f-droid.org/repo";
const localized = (values) => values?.["en-US"] || values?.["en-GB"] || Object.values(values || {})[0] || "";

export function catalogApps(packages) {
	const apps = [];
	for (const [id, { metadata, versions }] of Object.entries(packages)) {
		const stable = Object.values(versions).filter(({ file, manifest, releaseChannels, antiFeatures }) =>
			!releaseChannels?.length && !antiFeatures?.KnownVuln && (manifest.usesSdk?.minSdkVersion ?? 1) <= 36 &&
			(manifest.usesSdk?.maxSdkVersion ?? 36) >= 36 &&
			(manifest.usesSdk?.targetSdkVersion ?? manifest.usesSdk?.minSdkVersion ?? 1) >= 24 &&
			(!manifest.nativecode?.length || manifest.nativecode.includes("arm64-v8a")) &&
			(!metadata.preferredSigner || manifest.signer?.sha256?.includes(metadata.preferredSigner)) &&
			/^\/[\w.]+_[0-9]+(?:_[0-9a-f]{7,64})?\.apk$/.test(file.name) && /^[a-f0-9]{64}$/.test(file.sha256));
		const best = stable.sort((a, b) => b.manifest.versionCode - a.manifest.versionCode)[0];
		if (best) apps.push({ id, name: localized(metadata.name) || id, summary: localized(metadata.summary),
			file: best.file.name.slice(1), sha256: best.file.sha256, size: best.file.size });
	}
	return apps.sort((a, b) => a.name.localeCompare(b.name, "en"));
}

async function download(path) {
	const response = await fetch(repo + path, { signal: AbortSignal.timeout(90000) });
	if (!response.ok) throw new Error(`F-Droid returned HTTP ${response.status}`);
	return response;
}

async function refreshCatalog() {
	const cached = await stat(cache).catch(() => null);
	if (cached && cached.mtimeMs >= (await stat(import.meta.filename)).mtimeMs && Date.now() - cached.mtimeMs < 86400000) return cache;
	try {
		const { index } = /** @type {{index: {sha256: string}}} */ (await (await download("/entry.json")).json());
		const data = Buffer.from(await (await download("/index-v2.json")).arrayBuffer());
		if (createHash("sha256").update(data).digest("hex") !== index.sha256) throw new Error("F-Droid index checksum mismatch");
		const apps = catalogApps(JSON.parse(data.toString()).packages);
		if (!apps.length) throw new Error("Empty F-Droid catalog");
		await mkdir(new URL("../.build/", import.meta.url), { recursive: true });
		const temp = cache + "." + randomUUID();
		await writeFile(temp, JSON.stringify(apps));
		await rename(temp, cache);
	} catch (error) {
		if (!cached) throw error;
		console.warn("Using cached F-Droid catalog:", error.message);
	}
	return cache;
}

let loading;
export function fdroidCatalog() {
	loading ??= refreshCatalog().finally(() => { loading = undefined; });
	return loading;
}

export async function serveFdroid(path, method, res) {
	try {
		if (path === "/fdroid-catalog.json") {
			const data = await readFile(await fdroidCatalog());
			res.writeHead(200, { "content-type": "application/json" });
			res.end(method === "HEAD" ? undefined : data);
			return;
		}
		const response = await fetchFdroidApk(path, method);
		res.writeHead(response.status, Object.fromEntries(response.headers));
		if (response.body) await pipeline(Readable.fromWeb(response.body), res);
		else res.end();
	} catch {
		if (!res.headersSent) res.writeHead(502);
		res.end();
	}
}
