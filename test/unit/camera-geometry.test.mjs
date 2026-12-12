// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { coverRect, fieldCrop, sensorTransform, uprightFieldRect, uprightToSensor } from "../../web/camera/geometry.js";
import { QR_MATRIX } from "../../web/camera/poster.js";

const near = (actual, want, eps = 0.01) => {
	for (const k of Object.keys(want)) assert.ok(Math.abs(actual[k] - want[k]) <= eps, `${k}: ${actual[k]} vs ${want[k]}`);
};

test("sensorTransform turns the upright canvas 90 degrees into the sensor", () => {
	assert.deepEqual(sensorTransform(640, 480), [0, -1, 1, 0, 0, 480]);
});

test("uprightToSensor puts the upright top-left in the sensor's bottom-left", () => {
	assert.deepEqual(uprightToSensor({ u: 0, v: 0 }, 640, 480), { x: 0, y: 479 });
});

test("fieldCrop shows all of a 16:9 field and the centre of a 4:3 one", () => {
	for (const [w, h] of [[640, 480], [320, 240]]) assert.deepEqual(fieldCrop(w, h), { x: 0.125, y: 0, w: 0.75, h: 1 });
	for (const [w, h] of [[1280, 720], [640, 360]]) assert.deepEqual(fieldCrop(w, h), { x: 0, y: 0, w: 1, h: 1 });
});

test("uprightFieldRect places the whole 9:16 field so the frame shows fieldCrop", () => {
	assert.deepEqual(uprightFieldRect(1280, 720), { x: 0, y: 0, w: 720, h: 1280 });
	near(uprightFieldRect(640, 480), { x: 0, y: -106.667, w: 480, h: 853.333 });
});

test("coverRect crops the source around its centre", () => {
	assert.deepEqual(coverRect(1920, 1080, 480, 640), { sx: 555, sy: 0, sw: 810, sh: 1080 });
	assert.deepEqual(coverRect(1000, 2000, 500, 500), { sx: 0, sy: 500, sw: 1000, sh: 1000 });
});

test("the poster's QR code is a 25x25 matrix of modules with three finder patterns", () => {
	assert.equal(QR_MATRIX.length, 25);
	for (const row of QR_MATRIX) assert.match(row, /^[01]{25}$/);
	const finder = ["1111111", "1000001", "1011101", "1011101", "1011101", "1000001", "1111111"];
	for (const [r, c] of [[0, 0], [0, 18], [18, 0]]) {
		assert.deepEqual(finder.map((_, i) => QR_MATRIX[r + i].slice(c, c + 7)), finder);
	}
});
