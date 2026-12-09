import { test } from "node:test";
import assert from "node:assert/strict";
import { createKeyboard, KEY_CAPSLOCK } from "../../web/keyboard.js";

const KEY_A = 30;
const TAP = [[KEY_CAPSLOCK, true], [KEY_CAPSLOCK, false]];

function android() {
	const input = {
		open: true,
		sent: /** @type {[number, boolean][]} */ ([]),
		key(code, down) {
			if (down && !input.open) return false;
			input.sent.push([code, down]);
			return true;
		},
	};
	return input;
}

test("a key with Caps Lock off is that key alone", () => {
	const kb = createKeyboard(), input = android();
	kb.send(input, KEY_A, true, false);
	kb.send(input, KEY_A, false, false);
	assert.deepEqual(input.sent, [[KEY_A, true], [KEY_A, false]]);
});

test("Chrome on macOS: Caps Lock's lone keydown and keyup each toggle Android once", () => {
	const kb = createKeyboard(), input = android();
	kb.send(input, KEY_CAPSLOCK, true, true);
	assert.deepEqual(input.sent.splice(0), TAP);
	kb.send(input, KEY_A, true, true);
	kb.send(input, KEY_A, false, true);
	assert.deepEqual(input.sent.splice(0), [[KEY_A, true], [KEY_A, false]]);
	kb.send(input, KEY_CAPSLOCK, false, false);
	assert.deepEqual(input.sent.splice(0), TAP);
	kb.send(input, KEY_A, true, false);
	assert.deepEqual(input.sent, [[KEY_A, true]]);
});

test("a press and release of Caps Lock toggles Android once, whichever event shows the new state", () => {
	for (const [onDown, onUp] of [[true, true], [false, true]]) {
		const kb = createKeyboard(), input = android();
		kb.send(input, KEY_CAPSLOCK, true, onDown);
		kb.send(input, KEY_CAPSLOCK, false, onUp);
		assert.deepEqual(input.sent, TAP);
	}
});

test("a lock turned on outside the page reaches Android before the next key", () => {
	const kb = createKeyboard(), input = android();
	kb.send(input, KEY_A, true, true);
	assert.deepEqual(input.sent, [...TAP, [KEY_A, true]]);
});

test("a lock change dropped while Android has its keyboard closed is sent once Android opens it", () => {
	const kb = createKeyboard(), input = android();
	input.open = false;
	kb.send(input, KEY_CAPSLOCK, true, true);
	kb.send(input, KEY_A, true, true);
	assert.deepEqual(input.sent, []);
	input.open = true;
	kb.send(input, KEY_A, true, true);
	assert.deepEqual(input.sent, [...TAP, [KEY_A, true]]);
});

test("once Android closes its keyboard (it restarts), its lock is taken as off", () => {
	const kb = createKeyboard(), input = android();
	kb.send(input, KEY_CAPSLOCK, true, true);
	kb.onInput({ keyboard: false });
	kb.onInput({ keyboard: true });
	input.sent.length = 0;
	kb.send(input, KEY_A, true, true);
	assert.deepEqual(input.sent, [...TAP, [KEY_A, true]]);
});

test("Android's keyboard opening alone keeps the lock as it was", () => {
	const kb = createKeyboard(), input = android();
	kb.send(input, KEY_CAPSLOCK, true, true);
	kb.onInput({ keyboard: true });
	input.sent.length = 0;
	kb.send(input, KEY_A, true, true);
	assert.deepEqual(input.sent, [[KEY_A, true]]);
});
