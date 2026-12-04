// SPDX-License-Identifier: MIT

export const SCREEN_DEFAULT = "360x640";
export const PX_DEFAULT = "scaled";

export const SCREEN_PRESETS = {
	"360x640": { scaled: { width: 540, height: 960, dpi: 240 }, exact: { width: 720, height: 1280, dpi: 320 } },
	"360x800": { scaled: { width: 540, height: 1200, dpi: 240 }, exact: { width: 720, height: 1600, dpi: 320 } },
	"411x914": { scaled: { width: 540, height: 1200, dpi: 210 }, exact: { width: 1080, height: 2400, dpi: 420 } },
};

const CUSTOM = /^(\d+)x(\d+)@(\d+)$/;
const within = (n, min, max) => n >= min && n <= max;

function customSize(value) {
	const m = CUSTOM.exec(value);
	if (!m) return null;
	const [width, height, dpi] = m.slice(1).map(Number);
	const fits = within(width, 240, 1440) && within(height, 320, 3200) && within(dpi, 120, 640) && width <= height;
	return fits ? { width, height, dpi } : null;
}

function presetOf({ width, height, dpi }) {
	for (const [id, sizes] of Object.entries(SCREEN_PRESETS))
		for (const exact of [false, true]) {
			const s = sizes[exact ? "exact" : "scaled"];
			if (s.width === width && s.height === height && s.dpi === dpi) return { id, ...s, exact, custom: false };
		}
	return null;
}

/**
 * The phone's screen from the page's query: `screen=` names a preset by its
 * size in dp, or gives any portrait size as WxH@DPI (pixels, used as given);
 * `px=exact` picks a preset's real pixels and density.
 * @param {URLSearchParams} params
 * @returns {{ id: string, width: number, height: number, dpi: number, exact: boolean, custom: boolean }}
 */
export function screenChoice(params) {
	const value = params.get("screen") || SCREEN_DEFAULT;
	const custom = customSize(value);
	if (custom) return presetOf(custom) || { id: "custom", ...custom, exact: true, custom: true };
	const id = Object.hasOwn(SCREEN_PRESETS, value) ? value : SCREEN_DEFAULT;
	const exact = params.get("px") === "exact";
	return { id, ...SCREEN_PRESETS[id][exact ? "exact" : "scaled"], exact, custom: false };
}

/**
 * The query that names a choice: `screen` and `px`, null where the default
 * applies or where `px` does not.
 * @param {ReturnType<typeof screenChoice>} choice
 * @returns {{ screen: string | null, px: string | null }}
 */
export function screenQuery(choice) {
	if (choice.custom) return { screen: `${choice.width}x${choice.height}@${choice.dpi}`, px: null };
	return { screen: choice.id === SCREEN_DEFAULT ? null : choice.id, px: choice.exact ? "exact" : null };
}

/**
 * Android's answer to `cmd window size` and `cmd window density`, one line.
 * @param {{ exitCode: number, stdout?: string, stderr?: string }} result
 */
export function describeScreenProbe({ exitCode, stdout = "", stderr = "" }) {
	const lines = (text) => text.split("\n").map((l) => l.trim()).filter(Boolean);
	const said = lines(stdout);
	if (exitCode === 0 && said.length) return said.join("; ");
	return `probe failed (exit ${exitCode}, ${lines(stderr)[0] || "no output"})`;
}
