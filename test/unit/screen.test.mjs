import { test } from "node:test";
import assert from "node:assert/strict";
import { screenChoice, screenQuery, describeScreenProbe, SCREEN_PRESETS, presetLabel, screenGroups } from "../../web/screen.js";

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
	const want = { id: "custom", width: 1080, height: 2340, dpi: 440, exact: true, custom: true };
	assert.deepEqual(pick("screen=1080x2340@440"), want);
	assert.deepEqual(pick("screen=1080x2340@440&px=scaled"), want);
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
	assert.deepEqual(screenQuery(pick("screen=1080x2340@440&px=exact")), { screen: "1080x2340@440", px: null });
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

test("phones boot at their default pixels and density", () => {
	assert.deepEqual(pick("screen=pixel-11"), { id: "pixel-11", width: 540, height: 1212, dpi: 210, exact: false, custom: false });
	assert.deepEqual(pick("screen=pixel-11&px=exact"), { id: "pixel-11", width: 1080, height: 2424, dpi: 420, exact: true, custom: false });
	assert.deepEqual(pick("screen=pixel-11-pro-xl&px=exact"), { id: "pixel-11-pro-xl", width: 1080, height: 2404, dpi: 390, exact: true, custom: false });
	assert.deepEqual(pick("screen=galaxy-s26"), { id: "galaxy-s26", width: 540, height: 1170, dpi: 240, exact: false, custom: false });
	assert.deepEqual(pick("screen=oneplus-15"), { id: "oneplus-15", width: 540, height: 1177, dpi: 240, exact: false, custom: false });
	assert.deepEqual(pick("screen=moto-g57&px=exact"), { id: "moto-g57", width: 1080, height: 2400, dpi: 390, exact: true, custom: false });
});

test("every preset's scaled screen is 540 wide and keeps its size in dp", () => {
	for (const id of Object.keys(SCREEN_PRESETS)) {
		const s = pick(`screen=${id}`), e = pick(`screen=${id}&px=exact`);
		assert.equal(s.width, 540, id);
		assert.ok(Math.abs((s.width * 160) / s.dpi - (e.width * 160) / e.dpi) < 0.01, id);
		assert.ok(Math.abs((s.height * 160) / s.dpi - (e.height * 160) / e.dpi) < 0.5, id);
	}
});

test("labels name the size or phone, its dp size and estimates", () => {
	assert.equal(presetLabel("360x640"), "360×640 dp");
	assert.equal(presetLabel("pixel-11"), "Pixel 11 · 411×923 dp (est.)");
	assert.equal(presetLabel("pixel-11-pro-xl"), "Pixel 11 Pro XL · 443×986 dp");
	assert.equal(presetLabel("oneplus-15"), "OnePlus 15 · 360×785 dp");
});

test("screenGroups lists every preset once, in order", () => {
	assert.deepEqual(screenGroups().map((g) => g.group), ["Sizes", "Google", "Samsung", "Other"]);
	assert.deepEqual(screenGroups().flatMap((g) => g.ids), Object.keys(SCREEN_PRESETS));
	assert.deepEqual(screenGroups()[0].ids, ["360x640", "360x800", "411x914"]);
});

test("a custom size equal to several phones is the first of them", () => {
	assert.equal(pick("screen=1080x2424@420").id, "pixel-11");
	assert.equal(pick("screen=1080x2340@450").id, "galaxy-s26-plus");
});
