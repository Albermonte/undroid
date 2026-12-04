import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentError } from "../../web/agent/core.js";
import { toTablet, KEYS, KEYEVENTS, MAX_KEY_CODE, asciiKey, splitText, tap, swipe, pressKey } from "../../web/agent/input.js";

const isBadArgs = (e) => e instanceof AgentError && e.code === "BAD_ARGS";
const SCREEN = { width: 540, height: 960 };

function fakeEvdev() {
	const calls = [];
	return {
		calls,
		moveTo: (x, y) => calls.push(["moveTo", x, y]),
		tabletButton: (b, down) => calls.push(["tabletButton", b, down]),
		key: (code, down) => calls.push(["key", code, down]),
	};
}
const noSleep = async () => {};

test("toTablet maps pixel centres and rejects outside points", () => {
	assert.deepEqual(toTablet(0, 0, SCREEN), [0.5 / 540, 0.5 / 960]);
	assert.deepEqual(toTablet(539, 959, SCREEN), [539.5 / 540, 959.5 / 960]);
	for (const [x, y] of [[540, 0], [1.5, 2], [-1, 0], [0, 960]]) {
		assert.throws(() => toTablet(x, y, SCREEN), isBadArgs, `${x},${y}`);
	}
});

test("key tables name Android's keys", () => {
	assert.deepEqual(KEYS, { back: 158, home: 172, enter: 28, delete: 14, tab: 15 });
	assert.equal(MAX_KEY_CODE, 244);
	assert.deepEqual(KEYEVENTS, { back: 4, home: 3, recents: 187, enter: 66, delete: 67, tab: 61 });
});

test("asciiKey covers letters, shifted symbols and newline", () => {
	assert.deepEqual(asciiKey("a"), { code: 30, shift: false });
	assert.deepEqual(asciiKey("A"), { code: 30, shift: true });
	assert.deepEqual(asciiKey("!"), { code: 2, shift: true });
	assert.deepEqual(asciiKey("0"), { code: 11, shift: false });
	assert.deepEqual(asciiKey(" "), { code: 57, shift: false });
	assert.deepEqual(asciiKey("?"), { code: 53, shift: true });
	assert.deepEqual(asciiKey("\n"), { code: 28, shift: false });
	assert.equal(asciiKey("é"), null);
	assert.equal(asciiKey("\t"), null);
	for (let c = 32; c < 127; c++) assert.ok(asciiKey(String.fromCharCode(c)), `char ${c}`);
});

test("splitText reports non-ASCII runs as not typed", () => {
	const { keys, notTyped } = splitText("héllo wörld");
	assert.equal(keys.length, 9);
	assert.deepEqual(notTyped, ["é", "ö"]);
	assert.deepEqual(splitText("a😀😀b").notTyped, ["😀😀"]);
});

test("tap and swipe drive a fake evdev in order", async () => {
	const ev = fakeEvdev();
	const waits = [];
	await tap(ev, SCREEN, 0, 0, 60, async (ms) => waits.push(ms));
	assert.deepEqual(ev.calls, [
		["moveTo", 0.5 / 540, 0.5 / 960],
		["tabletButton", 0x110, true],
		["tabletButton", 0x110, false],
	]);
	assert.deepEqual(waits, [60]);

	const sw = fakeEvdev();
	await swipe(sw, SCREEN, 0, 0, 539, 959, 48, noSleep);
	const moves = sw.calls.filter((c) => c[0] === "moveTo");
	assert.ok(moves.length >= 3);
	assert.deepEqual(moves[0], ["moveTo", 0.5 / 540, 0.5 / 960]);
	assert.deepEqual(moves.at(-1), ["moveTo", 539.5 / 540, 959.5 / 960]);
	assert.deepEqual(sw.calls[1], ["tabletButton", 0x110, true]);
	assert.deepEqual(sw.calls.at(-1), ["tabletButton", 0x110, false]);
	await assert.rejects(swipe(fakeEvdev(), SCREEN, 0, 0, 540, 0, 48, noSleep), isBadArgs);
});

test("pressKey wraps a shifted key in shift", () => {
	const ev = fakeEvdev();
	pressKey(ev, 30, true);
	pressKey(ev, KEYS.back);
	assert.deepEqual(ev.calls, [
		["key", 42, true],
		["key", 30, true],
		["key", 30, false],
		["key", 42, false],
		["key", 158, true],
		["key", 158, false],
	]);
});
