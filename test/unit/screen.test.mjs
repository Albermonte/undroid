import { test } from "node:test";
import assert from "node:assert/strict";
import { screenChoice, screenQuery, describeScreenProbe } from "../../web/screen.js";

const pick = (query) => screenChoice(new URLSearchParams(query));

test("default is today's screen", () => {
	assert.deepEqual(pick(""), { id: "360x640", width: 540, height: 960, dpi: 240, exact: false, custom: false });
});

test("presets, scaled and exact", () => {
	assert.deepEqual(pick("screen=411x914"), { id: "411x914", width: 540, height: 1200, dpi: 210, exact: false, custom: false });
	assert.deepEqual(pick("screen=411x914&px=exact"), { id: "411x914", width: 1080, height: 2400, dpi: 420, exact: true, custom: false });
	assert.deepEqual(pick("screen=360x800&px=exact"), { id: "360x800", width: 720, height: 1600, dpi: 320, exact: true, custom: false });
	assert.deepEqual(pick("px=exact"), { id: "360x640", width: 720, height: 1280, dpi: 320, exact: true, custom: false });
});

test("custom size is used as given", () => {
	const want = { id: "custom", width: 1080, height: 2340, dpi: 450, exact: true, custom: true };
	assert.deepEqual(pick("screen=1080x2340@450"), want);
	assert.deepEqual(pick("screen=1080x2340@450&px=scaled"), want);
});

test("bad values fall back to the default", () => {
	for (const q of ["screen=abc", "screen=999x999", "screen=1080x2340", "screen=2340x1080@450",
		"screen=1080x2340@50", "screen=2000x3000@450", "screen=1080x4000@450", "screen=200x400@160", "px=EXACT"])
		assert.deepEqual(pick(q), pick(""), q);
});

test("a custom size equal to a preset is that preset", () => {
	assert.deepEqual(pick("screen=540x960@240"), pick(""));
	assert.deepEqual(pick("screen=1080x2400@420"), pick("screen=411x914&px=exact"));
	assert.deepEqual(pick("screen=540x1200@240&px=exact"), pick("screen=360x800"));
});

test("screenQuery gives the URL params that name a choice, defaults left out", () => {
	assert.deepEqual(screenQuery(pick("")), { screen: null, px: null });
	assert.deepEqual(screenQuery(pick("screen=411x914&px=exact")), { screen: "411x914", px: "exact" });
	assert.deepEqual(screenQuery(pick("screen=360x800")), { screen: "360x800", px: null });
	assert.deepEqual(screenQuery(pick("screen=1080x2340@450&px=exact")), { screen: "1080x2340@450", px: null });
	assert.deepEqual(screenQuery(pick("screen=1080x2400@420")), { screen: "411x914", px: "exact" });
	assert.deepEqual(screenQuery(pick("screen=abc&px=EXACT")), { screen: null, px: null });
});

test("describeScreenProbe reports what Android says, or why it said nothing", () => {
	assert.equal(describeScreenProbe({ exitCode: 0, stdout: "Physical size: 540x1200\nPhysical density: 210\n", stderr: "" }),
		"Physical size: 540x1200; Physical density: 210");
	assert.equal(describeScreenProbe({ exitCode: 0, stdout: "\n", stderr: "" }), "probe failed (exit 0, no output)");
	assert.equal(describeScreenProbe({ exitCode: 124, stdout: "", stderr: "Terminated\n" }), "probe failed (exit 124, Terminated)");
	assert.equal(describeScreenProbe({ exitCode: 1, stdout: "Physical size: 540x1200\n", stderr: "cmd: Can't find service: window\n" }),
		"probe failed (exit 1, cmd: Can't find service: window)");
});
