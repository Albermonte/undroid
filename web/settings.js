// SPDX-License-Identifier: MIT

const SETTINGS = ["cpus", "mem", "net", "screen", "px"];
const keyOf = (androidTv) => (androidTv ? "tv:undroid:settings" : "undroid:settings");

/**
 * Keep the settings of a page the visitor changed by hand, for their next visit.
 * @param {URLSearchParams} params
 * @param {boolean} androidTv
 */
export function keepSettings(params, androidTv) {
	const kept = new URLSearchParams([...params].filter(([name]) => SETTINGS.includes(name)));
	try {
		localStorage.setItem(keyOf(androidTv), String(kept));
	} catch {}
}

/**
 * Add the kept settings to a page address that names none; a link that names some is used as given.
 * @param {URLSearchParams} params
 * @param {boolean} androidTv
 * @returns {boolean} whether this browser keeps any settings
 */
export function addKeptSettings(params, androidTv) {
	let kept = "";
	try {
		kept = localStorage.getItem(keyOf(androidTv)) ?? "";
	} catch {}
	if (!SETTINGS.some((name) => params.has(name)))
		for (const [name, value] of new URLSearchParams(kept)) params.set(name, value);
	return kept !== "";
}
