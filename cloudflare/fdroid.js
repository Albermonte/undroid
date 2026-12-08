// SPDX-License-Identifier: MIT

// F-Droid mirrors don't consistently send CORS headers. Only serve APK filenames
// from the official repository, without forwarding visitor headers or cookies.
export async function fetchFdroidApk(path, method) {
	if (method !== "GET" && method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
	const match = /^\/fdroid\/([\w.]+_[0-9]+(?:_[0-9a-f]{7,64})?\.apk)$/.exec(path);
	if (!match) return new Response(null, { status: 404 });
	try {
		const response = await fetch("https://f-droid.org/repo/" + match[1], { method, redirect: "manual" });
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
