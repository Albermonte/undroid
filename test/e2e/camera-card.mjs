// SPDX-License-Identifier: MIT
import { writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const QUADRANTS = [
	[
		[255, 0, 0],
		[0, 255, 0],
	],
	[
		[0, 0, 255],
		[255, 255, 255],
	],
];
const MARKER_SIDE = 0.06;
const MARKER_CENTRE = { u: 0.5, v: 0.35 };

function chunk(type, data) {
	const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
	const out = Buffer.alloc(body.length + 8);
	out.writeUInt32BE(data.length, 0);
	body.copy(out, 4);
	out.writeUInt32BE(crc32(body), body.length + 4);
	return out;
}

export function testCardPng(width, height) {
	const side = Math.round(width * MARKER_SIDE);
	const left = Math.round(width * MARKER_CENTRE.u - side / 2);
	const top = Math.round(height * MARKER_CENTRE.v - side / 2);
	const stride = width * 4 + 1;
	const raw = Buffer.alloc(stride * height);
	for (let y = 0; y < height; y++) {
		raw[y * stride] = 0;
		for (let x = 0; x < width; x++) {
			const marked = x >= left && x < left + side && y >= top && y < top + side;
			const [r, g, b] = marked ? [0, 0, 0] : QUADRANTS[+(y >= height / 2)][+(x >= width / 2)];
			raw.set([r, g, b, 255], y * stride + 1 + x * 4);
		}
	}
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header.set([8, 6, 0, 0, 0], 8);
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

const WEBCAM = { width: 640, height: 480, fps: 30, frames: 30 };

function yuv([r, g, b]) {
	const y = 16 + 0.257 * r + 0.504 * g + 0.098 * b;
	const u = 128 - 0.148 * r - 0.291 * g + 0.439 * b;
	const v = 128 + 0.439 * r - 0.368 * g - 0.071 * b;
	return [y, u, v].map((n) => Math.round(n));
}

export function fakeWebcamY4m(path) {
	const { width, height, fps, frames } = WEBCAM;
	const chroma = (width / 2) * (height / 2);
	const parts = [Buffer.from(`YUV4MPEG2 W${width} H${height} F${fps}:1 Ip A1:1 C420jpeg\n`)];
	const colours = [yuv([255, 0, 255]), yuv([0, 255, 255])];
	for (let i = 0; i < frames; i++) {
		const [y, u, v] = colours[+(i >= frames / 2)];
		parts.push(Buffer.from("FRAME\n"), Buffer.alloc(width * height, y), Buffer.alloc(chroma, u), Buffer.alloc(chroma, v));
	}
	writeFileSync(path, Buffer.concat(parts));
}

export function webcamLaunchArgs(y4mPath) {
	return [
		"--enable-unsafe-swiftshader",
		"--use-angle=swiftshader",
		"--ignore-gpu-blocklist",
		"--use-fake-device-for-media-stream",
		"--use-fake-ui-for-media-stream",
		...(y4mPath ? [`--use-file-for-fake-video-capture=${y4mPath}`] : []),
	];
}
