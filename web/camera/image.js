// SPDX-License-Identifier: MIT

import { convertFrame } from "./convert.js";
import { coverRect, sensorTransform, uprightFieldRect } from "./geometry.js";
import { createFramePump } from "./pump.js";
import { drawPoster } from "./poster.js";

export function createImageSource({ createCanvas }) {
	let bitmap = null;
	let canvas = null;

	function render(width, height) {
		canvas ??= createCanvas(width, height);
		if (canvas.width !== width) canvas.width = width;
		if (canvas.height !== height) canvas.height = height;
		const ctx = canvas.getContext("2d", { willReadFrequently: true });
		const field = uprightFieldRect(width, height);
		ctx.setTransform(...sensorTransform(width, height));
		ctx.fillStyle = "#000000";
		ctx.fillRect(field.x, field.y, field.w, field.h);
		if (bitmap) {
			const { sx, sy, sw, sh } = coverRect(bitmap.width, bitmap.height, field.w, field.h);
			ctx.drawImage(bitmap, sx, sy, sw, sh, field.x, field.y, field.w, field.h);
		} else {
			ctx.save();
			ctx.translate(field.x, field.y);
			drawPoster(ctx, field.w, field.h);
			ctx.restore();
		}
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		return ctx.getImageData(0, 0, width, height).data;
	}

	const pump = createFramePump({
		render,
		convert: convertFrame,
		setInterval: (fn, ms) => setInterval(fn, ms),
		clearInterval: (id) => clearInterval(id),
	});

	return {
		kind: "image",
		onState: null,
		start: pump.start,
		stop: pump.stop,
		read: pump.read,
		state: () => "ready",
		setImage(next) {
			if (bitmap !== next) bitmap?.close();
			bitmap = next;
		},
		hasImage: () => bitmap !== null,
	};
}
