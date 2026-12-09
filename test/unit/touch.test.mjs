import { test } from "node:test";
import assert from "node:assert/strict";
import { createTouchScreen } from "../../web/touch.js";

const MAIN = 0, MIDDLE = 1, RIGHT = 2;
const HELD_MAIN = 1, HELD_RIGHT = 2;

function setup() {
	const sent = [];
	const touch = createTouchScreen({
		moveTo: (x, y) => sent.push(["move", x, y]),
		finger: (down) => sent.push(["finger", down]),
		back: () => sent.push(["back"]),
	});
	return { touch, sent };
}

test("a press, drag and release of the main button is one finger down, moving, up", () => {
	const { touch, sent } = setup();
	assert.equal(touch.down({ id: 1, button: MAIN, x: 0.1, y: 0.2 }), true);
	touch.move({ id: 1, buttons: HELD_MAIN, x: 0.3, y: 0.4 });
	touch.up({ id: 1, x: 0.5, y: 0.6 });
	assert.deepEqual(sent, [["move", 0.1, 0.2], ["finger", true], ["move", 0.3, 0.4], ["move", 0.5, 0.6], ["finger", false]]);
});

test("a move without a held finger sends nothing", () => {
	const { touch, sent } = setup();
	touch.move({ id: 1, buttons: HELD_MAIN, x: 0.3, y: 0.4 });
	assert.deepEqual(sent, []);
});

test("a second pointer while a finger is held is ignored", () => {
	const { touch, sent } = setup();
	touch.down({ id: 1, button: MAIN, x: 0.1, y: 0.1 });
	sent.length = 0;
	assert.equal(touch.down({ id: 2, button: MAIN, x: 0.9, y: 0.9 }), false);
	touch.move({ id: 2, buttons: HELD_MAIN, x: 0.8, y: 0.8 });
	touch.up({ id: 2, x: 0.8, y: 0.8 });
	assert.deepEqual(sent, []);
	touch.up({ id: 1, x: 0.2, y: 0.2 });
	assert.deepEqual(sent, [["move", 0.2, 0.2], ["finger", false]]);
});

test("the right button is Back, without a finger", () => {
	const { touch, sent } = setup();
	assert.equal(touch.down({ id: 1, button: RIGHT, x: 0.5, y: 0.5 }), false);
	touch.move({ id: 1, buttons: HELD_MAIN, x: 0.6, y: 0.6 });
	touch.up({ id: 1, x: 0.6, y: 0.6 });
	assert.deepEqual(sent, [["back"]]);
});

test("a right press while a finger is held is not Back", () => {
	const { touch, sent } = setup();
	touch.down({ id: 1, button: MAIN, x: 0.1, y: 0.1 });
	sent.length = 0;
	assert.equal(touch.down({ id: 2, button: RIGHT, x: 0.5, y: 0.5 }), false);
	assert.deepEqual(sent, []);
});

test("the finger lifts when its main button is let go while another button stays held", () => {
	const { touch, sent } = setup();
	touch.down({ id: 1, button: MAIN, x: 0.1, y: 0.1 });
	sent.length = 0;
	touch.move({ id: 1, buttons: HELD_MAIN | HELD_RIGHT, x: 0.2, y: 0.2 });
	touch.move({ id: 1, buttons: HELD_RIGHT, x: 0.3, y: 0.3 });
	touch.move({ id: 1, buttons: HELD_RIGHT, x: 0.4, y: 0.4 });
	touch.up({ id: 1, x: 0.4, y: 0.4 });
	assert.deepEqual(sent, [["move", 0.2, 0.2], ["move", 0.3, 0.3], ["finger", false]]);
});

test("other buttons are ignored", () => {
	const { touch, sent } = setup();
	assert.equal(touch.down({ id: 1, button: MIDDLE, x: 0.5, y: 0.5 }), false);
	touch.up({ id: 1, x: 0.5, y: 0.5 });
	assert.deepEqual(sent, []);
});

test("lift releases a held finger once, where it was", () => {
	const { touch, sent } = setup();
	touch.down({ id: 1, button: MAIN, x: 0.1, y: 0.1 });
	sent.length = 0;
	touch.lift();
	touch.lift();
	touch.up({ id: 1, x: 0.4, y: 0.4 });
	assert.deepEqual(sent, [["finger", false]]);
});

test("lift for another pointer keeps the held finger", () => {
	const { touch, sent } = setup();
	touch.down({ id: 1, button: MAIN, x: 0.1, y: 0.1 });
	sent.length = 0;
	touch.lift(2);
	assert.deepEqual(sent, []);
	touch.lift(1);
	assert.deepEqual(sent, [["finger", false]]);
});

test("after a lift, a new press is a new finger", () => {
	const { touch, sent } = setup();
	touch.down({ id: 1, button: MAIN, x: 0.1, y: 0.1 });
	touch.lift();
	sent.length = 0;
	assert.equal(touch.down({ id: 2, button: MAIN, x: 0.7, y: 0.7 }), true);
	assert.deepEqual(sent, [["move", 0.7, 0.7], ["finger", true]]);
});
