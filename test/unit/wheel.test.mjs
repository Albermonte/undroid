// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createTouchScreen } from "../../web/touch.js";

const page = readFileSync(new URL("../../web/android.js", import.meta.url), "utf8");
const wireInput = /^function wireInput\b[^]*?^\}/m.exec(page)[0];

function scroll(deltas, deltaMode = 0, interval = 8) {
	const sent = [];
	const canvas = new EventTarget();
	const vm = { evdev: { tabletWheel: (n) => sent.push(n) } };
	runInNewContext(wireInput + "\nwireInput(vm, canvas)", {
		vm, canvas, createTouchScreen, androidTv: false, KEY_BACK: 158,
		document: new EventTarget(), addEventListener() {},
	});
	for (const [i, deltaY] of deltas.entries()) {
		const event = Object.assign(new Event("wheel", { cancelable: true }), { deltaY, deltaMode });
		Object.defineProperty(event, "timeStamp", { value: i * interval });
		canvas.dispatchEvent(event);
		assert.ok(event.defaultPrevented);
	}
	return sent;
}

test("a horizontal swipe does not scroll Android vertically", () => {
	assert.deepEqual(scroll([0]), []);
});

test("trackpad deltas keep the remainder and respond immediately on reversal", () => {
	assert.deepEqual(scroll(Array(50).fill(2)), [-1]);
	assert.deepEqual(scroll([75, -25, 80, 70, -250]), [-1, 1, -1, 2]);
});

test("a small mouse notch scrolls immediately, including after each pause", () => {
	assert.deepEqual(scroll([4]), [-1]);
	assert.deepEqual(scroll([4, 4, 4], 0, 300), [-1, -1, -1]);
});

test("reversing a partial scroll starts a fresh count in the new direction", () => {
	assert.deepEqual(scroll([80, -4, -96, -100]), [-1, 1, 1]);
});

test("horizontal events neither start nor extend a vertical scroll", () => {
	assert.deepEqual(scroll([0, 4, 0, 4]), [-1]);
	assert.deepEqual(scroll([4, 0, 4], 0, 100), [-1, -1]);
});

test("three lines and one hundred pixels each scroll one notch", () => {
	assert.deepEqual(scroll([3, -3], 1), [-1, 1]);
	assert.deepEqual(scroll([100, -100]), [-1, 1]);
	assert.deepEqual(scroll([1, -1], 2), [-8, 8]);
});
