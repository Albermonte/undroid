// SPDX-License-Identifier: MIT

export const SCREEN_DEFAULT = "360x640";
export const PX_DEFAULT = "scaled";

const size = (width, height, dpi) => ({ width, height, dpi });

/**
 * Screens by id: each one's default pixels and Android density as shipped
 * (`exact`). `estimate`: the density is inferred from related phones.
 * @type {{ [id: string]: { name: string, group: "Sizes" | "Google" | "Samsung" | "Other", exact: { width: number, height: number, dpi: number }, estimate?: true } }}
 */
export const SCREEN_PRESETS = {
	"360x640": { name: "360×640 dp", group: "Sizes", exact: size(720, 1280, 320) },
	"360x800": { name: "360×800 dp", group: "Sizes", exact: size(720, 1600, 320) },
	"411x914": { name: "411×914 dp", group: "Sizes", exact: size(1080, 2400, 420) },
	"pixel-11": { name: "Pixel 11", group: "Google", exact: size(1080, 2424, 420), estimate: true },
	"pixel-11-pro": { name: "Pixel 11 Pro", group: "Google", exact: size(1080, 2410, 420) },
	"pixel-11-pro-xl": { name: "Pixel 11 Pro XL", group: "Google", exact: size(1080, 2404, 390) },
	"pixel-10": { name: "Pixel 10", group: "Google", exact: size(1080, 2424, 420) },
	"pixel-10a": { name: "Pixel 10a", group: "Google", exact: size(1080, 2424, 420) },
	"galaxy-s26": { name: "Galaxy S26", group: "Samsung", exact: size(1080, 2340, 480), estimate: true },
	"galaxy-s26-plus": { name: "Galaxy S26+", group: "Samsung", exact: size(1080, 2340, 450), estimate: true },
	"galaxy-s26-ultra": { name: "Galaxy S26 Ultra", group: "Samsung", exact: size(1080, 2340, 450) },
	"galaxy-a57": { name: "Galaxy A57", group: "Samsung", exact: size(1080, 2340, 450), estimate: true },
	"galaxy-a37": { name: "Galaxy A37", group: "Samsung", exact: size(1080, 2340, 450), estimate: true },
	"galaxy-a17": { name: "Galaxy A17", group: "Samsung", exact: size(1080, 2340, 450), estimate: true },
	"redmi-note-15": { name: "Redmi Note 15 5G", group: "Other", exact: size(1080, 2392, 450) },
	"oneplus-15": { name: "OnePlus 15", group: "Other", exact: size(1080, 2354, 480) },
	"moto-g57": { name: "moto g57", group: "Other", exact: size(1080, 2400, 390) },
};

const SCALED_WIDTH = 540;
const scaledOf = ({ width, height, dpi }) =>
	size(SCALED_WIDTH, Math.round((height * SCALED_WIDTH) / width), Math.round((dpi * SCALED_WIDTH) / width));
const sizeOf = (id, exact) => (exact ? SCREEN_PRESETS[id].exact : scaledOf(SCREEN_PRESETS[id].exact));
const dp = (px, dpi) => Math.round((px * 160) / dpi);

/** @param {string} id */
export function presetLabel(id) {
	const { name, group, exact, estimate } = SCREEN_PRESETS[id];
	if (group === "Sizes") return name;
	return `${name} · ${dp(exact.width, exact.dpi)}×${dp(exact.height, exact.dpi)} dp${estimate ? " (est.)" : ""}`;
}

/** @returns {{ group: string, ids: string[] }[]} */
export function screenGroups() {
	const groups = new Map();
	for (const [id, { group }] of Object.entries(SCREEN_PRESETS)) groups.set(group, [...(groups.get(group) || []), id]);
	return [...groups].map(([group, ids]) => ({ group, ids }));
}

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
	for (const id of Object.keys(SCREEN_PRESETS))
		for (const exact of [false, true]) {
			const s = sizeOf(id, exact);
			if (s.width === width && s.height === height && s.dpi === dpi) return { id, ...s, exact, custom: false };
		}
	return null;
}

/**
 * The phone's screen from the page's query: `screen=` names a preset by its
 * id, or gives any portrait size as WxH@DPI (pixels, used as given);
 * `px=exact` picks a preset's real pixels and density.
 * @param {URLSearchParams} params
 * @param {boolean} androidTv
 * @returns {{ id: string, width: number, height: number, dpi: number, exact: boolean, custom: boolean }}
 */
export function screenChoice(params, androidTv = false) {
	if (androidTv) return { id: "custom", ...size(1280, 720, 160), exact: true, custom: true };
	const value = params.get("screen") || SCREEN_DEFAULT;
	const custom = customSize(value);
	if (custom) return presetOf(custom) || { id: "custom", ...custom, exact: true, custom: true };
	const id = Object.hasOwn(SCREEN_PRESETS, value) ? value : SCREEN_DEFAULT;
	const exact = params.get("px") === "exact";
	return { id, ...sizeOf(id, exact), exact, custom: false };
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
