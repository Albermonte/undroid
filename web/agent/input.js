// SPDX-License-Identifier: MIT

import { AgentError } from "./core.js";

export const BTN_LEFT = 0x110;
const KEY_LEFTSHIFT = 42;
const SWIPE_STEP_MS = 16;

export const KEYS = Object.freeze({ back: 158, home: 172, enter: 28, delete: 14, tab: 15 });
export const MAX_KEY_CODE = 244;
export const KEYEVENTS = Object.freeze({ back: 4, home: 3, recents: 187, enter: 66, delete: 67, tab: 61 });

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function toTablet(x, y, { width, height }) {
	if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) {
		throw new AgentError("BAD_ARGS", `(${x}, ${y}) is not a pixel of the ${width}x${height} screen`);
	}
	return [(x + 0.5) / width, (y + 0.5) / height];
}

const ROWS = [
	{ first: 2, plain: "1234567890-=", shifted: "!@#$%^&*()_+" },
	{ first: 16, plain: "qwertyuiop[]", shifted: "QWERTYUIOP{}" },
	{ first: 30, plain: "asdfghjkl;'`", shifted: 'ASDFGHJKL:"~' },
	{ first: 43, plain: "\\zxcvbnm,./", shifted: "|ZXCVBNM<>?" },
];

const ASCII = new Map([
	[" ", { code: 57, shift: false }],
	["\n", { code: 28, shift: false }],
]);
for (const { first, plain, shifted } of ROWS) {
	[...plain].forEach((ch, i) => ASCII.set(ch, { code: first + i, shift: false }));
	[...shifted].forEach((ch, i) => ASCII.set(ch, { code: first + i, shift: true }));
}

export function asciiKey(ch) {
	return ASCII.get(ch) ?? null;
}

export function splitText(text) {
	const keys = [];
	const notTyped = [];
	let run = "";
	for (const ch of text) {
		const key = asciiKey(ch);
		if (key) {
			if (run) notTyped.push(run);
			run = "";
			keys.push(key);
		} else {
			run += ch;
		}
	}
	if (run) notTyped.push(run);
	return { keys, notTyped };
}

export async function tap(evdev, screen, x, y, holdMs = 60, sleep = defaultSleep) {
	const [tx, ty] = toTablet(x, y, screen);
	evdev.moveTo(tx, ty);
	evdev.tabletButton(BTN_LEFT, true);
	await sleep(holdMs);
	evdev.tabletButton(BTN_LEFT, false);
}

export async function swipe(evdev, screen, x1, y1, x2, y2, ms, sleep = defaultSleep) {
	const [ax, ay] = toTablet(x1, y1, screen);
	const [bx, by] = toTablet(x2, y2, screen);
	const steps = Math.max(1, Math.round(ms / SWIPE_STEP_MS));
	evdev.moveTo(ax, ay);
	evdev.tabletButton(BTN_LEFT, true);
	for (let i = 1; i <= steps; i++) {
		await sleep(ms / steps);
		const f = i / steps;
		evdev.moveTo(ax * (1 - f) + bx * f, ay * (1 - f) + by * f);
	}
	evdev.tabletButton(BTN_LEFT, false);
}

export function pressKey(evdev, code, shift = false, alreadyHeld = false) {
	// evdev ignores duplicate downs. Retrigger a held key and leave its release to the physical keyup.
	if (alreadyHeld) evdev.key(code, false);
	if (shift) evdev.key(KEY_LEFTSHIFT, true);
	evdev.key(code, true);
	if (!alreadyHeld) evdev.key(code, false);
	if (shift) evdev.key(KEY_LEFTSHIFT, false);
}
