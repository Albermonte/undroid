// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTrackGrabber, createWebcamSource } from "../../web/camera/webcam.js";
import { createCameraSwitch } from "../../web/camera/switch.js";
import { createFramePump } from "../../web/camera/pump.js";

const FORMAT = { pixelFormat: "NV12", width: 4, height: 2, fps: 30, bytes: 12 };
const copyFirst = (rgba, format, out) => out.fill(rgba[0]);
const RGBA = (value) => new Uint8ClampedArray(FORMAT.width * FORMAT.height * 4).fill(value);

function fakeTrack() {
	const listeners = [];
	return {
		live: true,
		stop() {
			this.live = false;
		},
		addEventListener: (type, fn) => type === "ended" && listeners.push(fn),
		end() {
			this.live = false;
			listeners.forEach((fn) => fn());
		},
	};
}

function deferred() {
	let resolve;
	let reject;
	const promise = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function fakeTimers() {
	const timers = new Map();
	let next = 1;
	return {
		setInterval: (fn) => {
			timers.set(next, fn);
			return next++;
		},
		clearInterval: (id) => timers.delete(id),
		tick: () => [...timers.values()].forEach((fn) => fn()),
	};
}

function setup({ frame = true } = {}) {
	const timers = fakeTimers();
	const requests = [];
	const released = [];
	const gate = { frame };
	const source = createWebcamSource({
		mediaDevices: {
			getUserMedia(constraints) {
				const d = deferred();
				requests.push({ constraints, ...d });
				return d.promise;
			},
		},
		grab: () => (gate.frame ? RGBA(200) : null),
		convert: copyFirst,
		release: (track) => {
			released.push(track);
		},
		setInterval: timers.setInterval,
		clearInterval: timers.clearInterval,
	});
	const states = [];
	source.onState = (s) => states.push(s);
	const streamOf = (...tracks) => ({ getTracks: () => tracks });
	return { source, timers, requests, released, gate, states, streamOf };
}

function switched(gate) {
	const timers = fakeTimers();
	const requests = [];
	const webcam = createWebcamSource({
		mediaDevices: {
			getUserMedia() {
				const d = deferred();
				requests.push(d);
				return d.promise;
			},
		},
		grab: () => (gate.frame ? RGBA(200) : null),
		convert: copyFirst,
		release: () => {},
		setInterval: timers.setInterval,
		clearInterval: timers.clearInterval,
	});
	const scenePump = createFramePump({
		render: () => RGBA(10),
		convert: (rgba, format, out) => out.fill(rgba[0]),
		setInterval: timers.setInterval,
		clearInterval: timers.clearInterval,
	});
	const scene = { kind: "scene", onState: null, start: scenePump.start, stop: scenePump.stop, read: scenePump.read, state: () => "ready" };
	const cam = createCameraSwitch({ sources: { scene, webcam, image: scene }, initial: "webcam", onChange: () => {} });
	return { cam, webcam, requests, timers };
}

const flush = () => new Promise((r) => setImmediate(r));

test("tracks start only on start, with the requested size", () => {
	const { source, requests } = setup();
	assert.equal(requests.length, 0);
	assert.equal(source.state(), "idle");
	source.start(FORMAT);
	assert.equal(requests.length, 1);
	assert.deepEqual(requests[0].constraints, { video: { width: { ideal: 4 }, height: { ideal: 2 } }, audio: false });
	assert.equal(source.state(), "asking");
});

test("ready only after the first frame, then stop stops every track", async () => {
	const { source, requests, streamOf, states, gate, timers } = setup({ frame: false });
	source.start(FORMAT);
	const a = fakeTrack();
	const b = fakeTrack();
	requests[0].resolve(streamOf(a, b));
	await flush();
	assert.equal(source.state(), "asking");
	gate.frame = true;
	timers.tick();
	assert.equal(source.state(), "ready");
	assert.deepEqual(states, ["asking", "ready"]);
	source.stop();
	assert.deepEqual([a.live, b.live], [false, false]);
	assert.equal(source.state(), "idle");
});

test("a rejected getUserMedia maps to denied or unavailable", async () => {
	for (const [name, expected] of [
		["NotAllowedError", "denied"],
		["NotFoundError", "unavailable"],
		["OverconstrainedError", "unavailable"],
	]) {
		const { source, requests, states } = setup();
		source.start(FORMAT);
		requests[0].reject(Object.assign(new Error(name), { name }));
		await flush();
		assert.equal(source.state(), expected, name);
		assert.deepEqual(states, ["asking", expected]);
	}
});

test("before the first frame the switch keeps showing the scene", async () => {
	const gate = { frame: false };
	const { cam, webcam, requests, timers } = switched(gate);
	cam.onStream(FORMAT);
	requests[0].resolve({ getTracks: () => [fakeTrack()] });
	await flush();
	assert.equal(webcam.state(), "asking");
	const out = new Uint8Array(FORMAT.bytes);
	assert.equal(cam.read(out, FORMAT), true);
	assert.equal(out[0], 10);
	gate.frame = true;
	timers.tick();
	assert.equal(webcam.state(), "ready");
	assert.equal(cam.state().state, "streaming");
	assert.equal(cam.read(out, FORMAT), true);
	assert.equal(out[0], 200);
});

test("a track that ends mid-stream gives unavailable and the switch reads the scene", async () => {
	const { cam, webcam, requests } = switched({ frame: true });
	cam.onStream(FORMAT);
	const track = fakeTrack();
	requests[0].resolve({ getTracks: () => [track] });
	await flush();
	const out = new Uint8Array(FORMAT.bytes);
	cam.read(out, FORMAT);
	assert.equal(out[0], 200);
	track.end();
	assert.equal(webcam.state(), "unavailable");
	assert.equal(cam.state().state, "unavailable");
	cam.read(out, FORMAT);
	assert.equal(out[0], 10);
});

test("picking a blocked webcam again asks again and streams once allowed", async () => {
	const { cam, webcam, requests } = switched({ frame: true });
	cam.onStream(FORMAT);
	requests[0].reject(Object.assign(new Error("NotAllowedError"), { name: "NotAllowedError" }));
	await flush();
	assert.equal(cam.state().state, "denied");
	cam.pick("webcam");
	assert.equal(requests.length, 2);
	assert.equal(cam.state().state, "asking");
	requests[1].resolve({ getTracks: () => [fakeTrack()] });
	await flush();
	assert.equal(webcam.state(), "ready");
	assert.equal(cam.state().state, "streaming");
	const out = new Uint8Array(FORMAT.bytes);
	cam.read(out, FORMAT);
	assert.equal(out[0], 200);
});

test("stop while getUserMedia is pending stops late tracks and never goes ready", async () => {
	const { source, requests, streamOf, timers } = setup();
	source.start(FORMAT);
	source.stop();
	const a = fakeTrack();
	const b = fakeTrack();
	requests[0].resolve(streamOf(a, b));
	await flush();
	timers.tick();
	assert.deepEqual([a.live, b.live], [false, false]);
	assert.equal(source.state(), "idle");
});

test("start, stop, start with the first call resolving last keeps only the second stream", async () => {
	const { source, requests, streamOf } = setup();
	source.start(FORMAT);
	source.stop();
	source.start(FORMAT);
	const second = fakeTrack();
	const first = fakeTrack();
	requests[1].resolve(streamOf(second));
	await flush();
	requests[0].resolve(streamOf(first));
	await flush();
	assert.equal(second.live, true);
	assert.equal(first.live, false);
	assert.equal(source.state(), "ready");
});

test("stop releases the grabber", async () => {
	const { source, requests, streamOf, released } = setup();
	source.start(FORMAT);
	const track = fakeTrack();
	requests[0].resolve(streamOf(track));
	await flush();
	source.stop();
	assert.deepEqual(released, [track]);
});

test("track grabber skips redraw and getImageData when video.currentTime has not advanced", () => {
	const prevStream = globalThis.MediaStream;
	globalThis.MediaStream = /** @type {any} */ (class {
		constructor(tracks) {
			this.tracks = tracks;
		}
	});
	try {
		let draws = 0;
		let reads = 0;
		let contexts = 0;
		const video = { readyState: 2, videoWidth: 8, videoHeight: 4, currentTime: 0.5, muted: false, playsInline: false, srcObject: null, play: async () => {}, pause() {} };
		const ctx = {
			fillStyle: "",
			setTransform() {},
			fillRect() {},
			drawImage() {
				draws++;
			},
			getImageData: (x, y, w, h) => {
				reads++;
				return { data: new Uint8ClampedArray(w * h * 4) };
			},
		};
		const canvas = {
			width: 4,
			height: 2,
			getContext() {
				contexts++;
				return ctx;
			},
		};
		const grabber = createTrackGrabber({ createVideo: () => video, createCanvas: () => canvas });
		const track = fakeTrack();
		assert.ok(grabber.grab(track, 4, 2));
		assert.equal(grabber.grab(track, 4, 2), null);
		assert.equal(draws, 1);
		assert.equal(reads, 1);
		video.currentTime = 0.6;
		assert.ok(grabber.grab(track, 4, 2));
		assert.equal(draws, 2);
		assert.equal(reads, 2);
		assert.equal(contexts, 1);
		grabber.release();
	} finally {
		globalThis.MediaStream = prevStream;
	}
});
