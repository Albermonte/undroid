// SPDX-License-Identifier: MIT

/** A fresh script nonce: 16 random bytes in base64. */
export function newNonce() {
	return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}

/**
 * The page's Content-Security-Policy. Scripts run by nonce and what they load
 * ('strict-dynamic'); https: and 'unsafe-inline' only apply in browsers too old
 * for nonces, which ignore the rest. Workers come from the site or blob: URLs
 * (the SDK's), and APKs may be fetched from any http(s) server.
 * @param {string} nonce
 */
export function pageCsp(nonce) {
	return [
		"default-src 'self'",
		`script-src 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval' https: 'unsafe-inline'`,
		"worker-src 'self' blob:",
		"connect-src 'self' https: http: wss: blob: data: ws://127.0.0.1:* ws://localhost:*",
		"img-src 'self' data: blob:",
		"media-src 'self' blob:",
		"font-src 'self'",
		"style-src 'self' 'unsafe-inline'",
		"manifest-src 'self'",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'self'",
	].join("; ");
}
