// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCameraSwitch } from "../../web/camera/switch.js";
import { createFramePump } from "../../web/camera/pump.js";

const FORMAT = { pixelFormat: "NV12", width: 4, height: 2, fps: 30, bytes: 12 };

function fakeSource(kind, calls) {
	let state = "ready";
	const source = {
		kind,
		onState: null,
		start: (format) => calls.push(`${kind}.start ${format.width}x${format.height}`),
		stop: () => calls.push(`${kind}.stop`),
		read: (out) => {
			calls.push(`${kind}.read`);
			out.fill(kind.charCodeAt(0));
			return true;
		},
		state: () => state,
		setState(next) {
			state = next;
			source.onState?.(next);
		},
	};
	return source;
}

function fakeTimers() {
	const timers = new Map();
	let next = 1;
	return {
		setInterval: (fn, ms) => {
			timers.set(next, { fn, ms });
			return next++;
		},
		clearInterval: (id) => timers.delete(id),
		tick: () => [...timers.values()].forEach((t) => t.fn()),
		count: () => timers.size,
	};
}

function pumpSource(kind, timers, renders) {
	let state = "ready";
	const pump = createFramePump({
		render: () => {
			renders.push(kind);
			return new Uint8ClampedArray(FORMAT.width * FORMAT.height * 4).fill(kind === "scene" ? 10 : 200);
		},
		convert: (rgba, format, out) => out.fill(rgba[0]),
		setInterval: timers.setInterval,
		clearInterval: timers.clearInterval,
	});
	const source = {
		kind,
		onState: null,
		start: pump.start,
		stop: pump.stop,
		read: pump.read,
		state: () => state,
		setState(next) {
			state = next;
			source.onState?.(next);
		},
	};
	return source;
}

const fakes = (initial = "image") => {
	const calls = [];
	const changes = [];
	const sources = { scene: fakeSource("scene", calls), webcam: fakeSource("webcam", calls), image: fakeSource("image", calls) };
	const cam = createCameraSwitch({ sources, initial, onChange: (s) => changes.push(s) });
	return { cam, sources, calls, changes };
};

test("onStream starts only the picked source and onStream(null) stops it", () => {
	const { cam, calls } = fakes("image");
	cam.onStream(FORMAT);
	assert.deepEqual(calls, ["image.start 4x2"]);
	cam.onStream(null);
	assert.deepEqual(calls, ["image.start 4x2", "image.stop"]);
});

test("pick while streaming stops the old source, then starts the new one", () => {
	const { cam, calls } = fakes("scene");
	cam.onStream(FORMAT);
	calls.length = 0;
	cam.pick("image");
	assert.deepEqual(calls, ["scene.stop", "image.start 4x2"]);
	assert.equal(cam.current(), "image");
});

test("pick while idle only changes the choice", () => {
	const { cam, calls, changes } = fakes("scene");
	cam.pick("webcam");
	assert.deepEqual(calls, []);
	assert.deepEqual(changes.at(-1), { source: "webcam", state: "idle", stream: null });
});

test("read goes to the picked source", () => {
	const { cam } = fakes("image");
	cam.onStream(FORMAT);
	const out = new Uint8Array(12);
	assert.equal(cam.read(out, FORMAT), true);
	assert.equal(out[0], "i".charCodeAt(0));
});

test("state tells streaming from idle, and compressed is not offered", () => {
	const { cam, changes } = fakes("image");
	assert.deepEqual(cam.state(), { source: "image", state: "idle", stream: null });
	cam.onStream(FORMAT);
	assert.deepEqual(cam.state(), { source: "image", state: "streaming", stream: { width: 4, height: 2, fps: 30, format: "NV12" } });
	cam.onStream(null);
	assert.equal(cam.state().state, "idle");
	assert.equal(cam.compressed, undefined);
	assert.deepEqual(changes.map((s) => s.state), ["streaming", "idle"]);
});

test("a picked source that is not ready from the start runs the scene beside it", () => {
	const calls = [];
	const sources = { scene: fakeSource("scene", calls), webcam: fakeSource("webcam", calls), image: fakeSource("image", calls) };
	sources.webcam.setState("asking");
	const cam = createCameraSwitch({ sources, initial: "webcam", onChange() {} });
	cam.onStream(FORMAT);
	assert.deepEqual(calls, ["webcam.start 4x2", "scene.start 4x2"]);
	assert.equal(cam.state().state, "asking");
	const out = new Uint8Array(12);
	cam.read(out, FORMAT);
	assert.equal(out[0], "s".charCodeAt(0));
});

test("the picked source leaving and returning to ready starts and stops the scene", () => {
	const { cam, sources, calls, changes } = fakes("webcam");
	cam.onStream(FORMAT);
	calls.length = 0;
	sources.webcam.setState("denied");
	assert.deepEqual(calls, ["scene.start 4x2"]);
	assert.equal(changes.at(-1).state, "denied");
	sources.webcam.setState("denied");
	assert.deepEqual(calls, ["scene.start 4x2"]);
	sources.webcam.setState("ready");
	assert.deepEqual(calls, ["scene.start 4x2", "scene.stop"]);
	assert.equal(changes.at(-1).state, "streaming");
});

function retryingWebcam(outcomes, calls) {
	const source = fakeSource("webcam", calls);
	let starts = 0;
	source.start = (format) => {
		calls.push(`webcam.start ${format.width}x${format.height}`);
		source.setState(outcomes[starts++]);
	};
	source.starts = () => starts;
	return source;
}

for (const failure of ["denied", "unavailable"]) {
	test(`picking the webcam again when it is ${failure} asks for it again`, () => {
		const calls = [];
		const changes = [];
		const webcam = retryingWebcam([failure, "ready"], calls);
		const sources = { scene: fakeSource("scene", calls), webcam, image: fakeSource("image", calls) };
		const cam = createCameraSwitch({ sources, initial: "webcam", onChange: (s) => changes.push(s) });
		cam.onStream(FORMAT);
		assert.equal(cam.state().state, failure);
		assert.equal(webcam.starts(), 1);
		calls.length = 0;
		cam.pick("webcam");
		assert.equal(webcam.starts(), 2);
		assert.deepEqual(calls, ["webcam.stop", "webcam.start 4x2", "scene.stop"]);
		assert.equal(changes.at(-1).state, "streaming");
		const out = new Uint8Array(12);
		cam.read(out, FORMAT);
		assert.equal(out[0], "w".charCodeAt(0));
	});
}

test("picking a webcam that is ready or asking again changes nothing", () => {
	for (const state of ["ready", "asking"]) {
		const { cam, sources, calls, changes } = fakes("webcam");
		sources.webcam.setState(state);
		cam.onStream(FORMAT);
		calls.length = 0;
		const seen = changes.length;
		cam.pick("webcam");
		assert.deepEqual(calls, [], state);
		assert.equal(changes.length, seen, state);
	}
});

test("picking a denied webcam again while no app streams only waits for the stream", () => {
	const { cam, sources, calls } = fakes("webcam");
	sources.webcam.setState("denied");
	cam.pick("webcam");
	assert.deepEqual(calls, []);
});

test("a state change of a source that is not picked changes nothing", () => {
	const { cam, sources, calls, changes } = fakes("image");
	cam.onStream(FORMAT);
	calls.length = 0;
	const seen = changes.length;
	sources.webcam.setState("denied");
	assert.deepEqual(calls, []);
	assert.equal(changes.length, seen);
});

test("scene picked: its own state never starts a second scene", () => {
	const { cam, sources, calls } = fakes("scene");
	cam.onStream(FORMAT);
	calls.length = 0;
	sources.scene.setState("unavailable");
	assert.deepEqual(calls, []);
});

test("with pump-backed sources a source that turns denied still gives frames on the next read", () => {
	const timers = fakeTimers();
	const renders = [];
	const sources = { scene: pumpSource("scene", timers, renders), webcam: pumpSource("webcam", timers, renders), image: pumpSource("image", timers, renders) };
	const changes = [];
	const cam = createCameraSwitch({ sources, initial: "webcam", onChange: (s) => changes.push(s) });
	cam.onStream(FORMAT);
	const out = new Uint8Array(12);
	assert.equal(cam.read(out, FORMAT), true);
	assert.equal(out[0], 200);
	sources.webcam.setState("denied");
	assert.equal(cam.read(out, FORMAT), true);
	assert.equal(out[0], 10);
	assert.equal(changes.at(-1).state, "denied");
	cam.onStream(null);
	assert.equal(timers.count(), 0);
});

test("with pump-backed sources an asking source gives scene bytes from the first read", () => {
	const timers = fakeTimers();
	const sources = { scene: pumpSource("scene", timers, []), webcam: pumpSource("webcam", timers, []), image: pumpSource("image", timers, []) };
	sources.webcam.setState("asking");
	const cam = createCameraSwitch({ sources, initial: "webcam", onChange() {} });
	cam.onStream(FORMAT);
	const out = new Uint8Array(12);
	assert.equal(cam.read(out, FORMAT), true);
	assert.equal(out[0], 10);
});

test("read never renders", () => {
	const timers = fakeTimers();
	const renders = [];
	const sources = { scene: pumpSource("scene", timers, renders), webcam: pumpSource("webcam", timers, renders), image: pumpSource("image", timers, renders) };
	const cam = createCameraSwitch({ sources, initial: "image", onChange() {} });
	cam.onStream(FORMAT);
	const before = renders.length;
	const out = new Uint8Array(12);
	for (let i = 0; i < 5; i++) cam.read(out, FORMAT);
	assert.equal(renders.length, before);
	timers.tick();
	assert.equal(renders.length, before + 1);
});

test("the pump renders at once, then every frame period, and reports a source that never rendered", () => {
	const timers = fakeTimers();
	let frames = 0;
	const pump = createFramePump({
		render: () => (frames++ === 0 ? null : new Uint8ClampedArray(32).fill(7)),
		convert: (rgba, format, out) => out.fill(rgba[0]),
		setInterval: timers.setInterval,
		clearInterval: timers.clearInterval,
	});
	const out = new Uint8Array(12);
	pump.start(FORMAT);
	assert.equal(pump.read(out, FORMAT), false);
	timers.tick();
	assert.equal(pump.read(out, FORMAT), true);
	assert.equal(out[0], 7);
	pump.stop();
	assert.equal(timers.count(), 0);
});
