// SPDX-License-Identifier: MIT

export const TV_PATH = "/tv/";

/** @param {string} html web/index.html */
export function tvPage(html) {
	return html
		.replace("<html ", "<html data-android-tv ")
		.replace(/<title>[^<]*<\/title>/, "<title>Undroid TV — Android 16 for TV in your browser</title>")
		.replace(/<link rel="manifest"[^>]*>\n/, "")
		.replaceAll('{{ORIGIN}}/"', `{{ORIGIN}}${TV_PATH}"`);
}
