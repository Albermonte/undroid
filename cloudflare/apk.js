// SPDX-License-Identifier: MIT

// F-Droid mirrors don't consistently send CORS headers. Stream only official APKs
// without forwarding visitor headers or cookies.
const stremio = "/stremio-1.10.4.apk";
export const isApkPath = (path) => path.startsWith("/fdroid/") || path === stremio;

export async function fetchApk(path, method) {
	if (method !== "GET" && method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
	const match = /^\/fdroid\/([\w.]+_[0-9]+(?:_[0-9a-f]{7,64})?\.apk)$/.exec(path);
	if (!match && path !== stremio) return new Response(null, { status: 404 });
	const url = match ? "https://f-droid.org/repo/" + match[1]
		: "https://dl.strem.io/android/v1.10.4-androidTV/com.stremio.one-1.10.4-33145732-arm64-v8a.apk";
	try {
		const response = await fetch(url, { method, redirect: "manual" });
		if (!response.ok) {
			await response.body?.cancel();
			return new Response(null, { status: response.status === 404 ? 404 : 502 });
		}
		return new Response(response.body, { headers: {
			"Content-Type": "application/vnd.android.package-archive",
			"Content-Disposition": "attachment",
			"Cache-Control": "public, max-age=86400",
			"X-Content-Type-Options": "nosniff",
		} });
	} catch {
		return new Response(null, { status: 502 });
	}
}
