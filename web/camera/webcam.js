// SPDX-License-Identifier: MIT

import { coverRect, sensorTransform, uprightFieldRect } from "./geometry.js";
import { createFramePump } from "./pump.js";

export function createTrackGrabber({ createVideo, createCanvas }) {
	let video = null;
	let held = null;
	let canvas = null;
	let ctx = null;
	let lastTime = -1;
	let lastW = 0;
	let lastH = 0;
	let lastVideoW = 0;
	let lastVideoH = 0;

	function release() {
		if (!video) return;
		video.pause();
		video.srcObject = null;
		video = null;
		held = null;
		lastTime = -1;
	}

	function attach(track) {
		video = createVideo();
		video.muted = true;
		video.playsInline = true;
		video.srcObject = new (/** @type {any} */ (globalThis).MediaStream)([track]);
		video.play().catch(() => {});
		held = track;
		lastTime = -1;
	}

	function grab(track, width, height) {
		if (held !== track) {
			release();
			attach(track);
		}
		if (video.readyState < 2 || !video.videoWidth) return null;
		const time = video.currentTime;
		if (
			typeof time === "number" &&
			time > 0 &&
			time === lastTime &&
			width === lastW &&
			height === lastH &&
			video.videoWidth === lastVideoW &&
			video.videoHeight === lastVideoH
		) {
			return null;
		}
		lastTime = typeof time === "number" ? time : -1;
		lastW = width;
		lastH = height;
		lastVideoW = video.videoWidth;
		lastVideoH = video.videoHeight;
		if (!canvas) {
			canvas = createCanvas(width, height);
			ctx = canvas.getContext("2d", { willReadFrequently: true });
		}
		if (canvas.width !== width) canvas.width = width;
		if (canvas.height !== height) canvas.height = height;
		const field = uprightFieldRect(width, height);
		ctx.setTransform(...sensorTransform(width, height));
		ctx.fillStyle = "#000000";
		ctx.fillRect(field.x, field.y, field.w, field.h);
		const { sx, sy, sw, sh } = coverRect(video.videoWidth, video.videoHeight, field.w, field.h);
		ctx.drawImage(video, sx, sy, sw, sh, field.x, field.y, field.w, field.h);
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		return ctx.getImageData(0, 0, width, height).data;
	}

	return { grab, release };
}

export function createWebcamSource({ mediaDevices, grab, convert, release, setInterval, clearInterval }) {
	let token = 0;
	let state = "idle";
	let tracks = [];

	function setState(next) {
		if (state === next) return;
		state = next;
		source.onState?.(next);
	}

	function teardown() {
		pump.stop();
		for (const track of tracks) track.stop();
		if (tracks.length) release(tracks[0]);
		tracks = [];
	}

	function render(width, height) {
		const rgba = grab(tracks[0], width, height);
		if (rgba && state === "asking") setState("ready");
		return rgba;
	}

	const pump = createFramePump({ render, convert, setInterval, clearInterval });

	function start(format) {
		teardown();
		const mine = ++token;
		setState("asking");
		mediaDevices
			.getUserMedia({ video: { width: { ideal: format.width }, height: { ideal: format.height } }, audio: false })
			.then(
				(stream) => {
					const granted = stream.getTracks();
					if (mine !== token) {
						for (const track of granted) track.stop();
						return;
					}
					tracks = granted;
					for (const track of granted) {
						track.addEventListener("ended", () => {
							if (mine !== token) return;
							teardown();
							setState("unavailable");
						});
					}
					pump.start(format);
				},
				(error) => {
					if (mine !== token) return;
					setState(error?.name === "NotAllowedError" ? "denied" : "unavailable");
				},
			);
	}

	function stop() {
		token++;
		teardown();
		state = "idle";
	}

	const source = {
		kind: "webcam",
		onState: null,
		start,
		stop,
		read: pump.read,
		state: () => state,
	};
	return source;
}
