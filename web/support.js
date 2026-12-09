// SPDX-License-Identifier: MIT

export const BROWSERS = "Chrome or Edge 137+, Firefox 153+ or Safari 27+";

const IN_APP_BROWSER = /; wv\)|Instagram|FBAN|FBAV|TwitterAndroid|Twitter for|Line\/|Snapchat|LinkedInApp|musical_ly|BytedanceWebview/;

/** What the page says when the browser gives it no shared memory between threads. */
export function isolationFailure(userAgent) {
	if (IN_APP_BROWSER.test(userAgent)) {
		return {
			title: "Open this page in your browser",
			text: `This app's built-in browser can't run Android here: it does not give the page shared memory between threads. Open the page in ${BROWSERS}, from the app's menu or by copying the link.`,
		};
	}
	return {
		title: "This browser can't run it",
		text: `Android needs shared memory between threads (cross-origin isolation), which this browser or page does not allow. Try ${BROWSERS}.`,
	};
}

/**
 * What the page says when checkSupport() finds the kernel cannot run here,
 * or null when it can.
 * @param {{ ok: boolean, wasm: boolean, bigint: boolean, jspi: boolean, problems: string[] }} support
 */
export function supportFailure({ ok, wasm, bigint, jspi, problems }) {
	if (ok) return null;
	const lacks = [!wasm && "WebAssembly", !bigint && "BigInt", wasm && !jspi && "WebAssembly stack switching (JSPI)"].filter(Boolean);
	return {
		title: "This browser can't run it",
		text: `Android here runs on a Linux kernel compiled to WebAssembly, and this browser lacks ${lacks.join(" and ") || problems.join("; ")}. Try ${BROWSERS}.`,
	};
}

/** Asks the browser to keep the site's storage (/data) when space runs low. */
export async function keepStorage(storage) {
	if (typeof storage?.persist !== "function") return "unavailable";
	try {
		if (await storage.persisted?.()) return "persisted";
		return (await storage.persist()) ? "granted" : "denied";
	} catch {
		return "unavailable";
	}
}

/**
 * The name of the WebGL 2 renderer behind `canvas`, "" without WebGL 2. It
 * uses nothing from outside itself, so a worker can run its source.
 * @param {{ getContext(type: "webgl2"): any } | null} canvas
 */
export function webgl2Renderer(canvas) {
	const gl = canvas?.getContext("webgl2");
	if (!gl) return "";
	let name = String(gl.getParameter(gl.RENDERER) || "");
	// Chrome and Safari mask RENDERER; Firefox warns on the extension
	if (name === "WebKit WebGL") {
		const info = gl.getExtension("WEBGL_debug_renderer_info");
		if (info) name = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || name);
	}
	gl.getExtension("WEBGL_lose_context")?.loseContext();
	return name || "WebGL 2";
}
