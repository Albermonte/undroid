// SPDX-License-Identifier: MIT

export const TV_PATH = "/tv/";

/** @param {string} html web/index.html */
export function tvPage(html) {
	return html
		.replace("<html ", "<html data-android-tv ")
		.replace(/<title>[^<]*<\/title>/, "<title>Undroid TV — Android 16 for TV in your browser</title>")
		.replace(/<meta name="description" content="[^"]*">/, '<meta name="description" content="Run Android TV based on Android 16 in your browser, locally with WebAssembly. Explore the TV interface and install compatible ARM64 apps.">')
		.replace("<h1>Android in your browser</h1>", "<h1>Android TV in your browser</h1>")
		.replace(/<p class="lede">[^<]*<\/p>/, '<p class="lede">Android TV based on LineageOS 23.2 (Android 16), running locally in this tab on a Linux kernel compiled to WebAssembly. It uses a separate browser profile for apps and data.</p>')
		.replace(/<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="Undroid TV — Android 16 for TV in your browser">')
		.replace(/<meta property="og:description" content="[^"]*">/, '<meta property="og:description" content="Run Android TV based on Android 16 locally in your browser with WebAssembly.">')
		.replace(/<meta name="twitter:title" content="[^"]*">/, '<meta name="twitter:title" content="Undroid TV — Android 16 for TV in your browser">')
		.replace(/<meta name="twitter:description" content="[^"]*">/, '<meta name="twitter:description" content="Run Android TV locally in your browser with WebAssembly.">')
		.replace(/<link rel="manifest"[^>]*>\n/, "")
		.replaceAll('{{ORIGIN}}/"', `{{ORIGIN}}${TV_PATH}"`);
}
