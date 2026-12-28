// SPDX-License-Identifier: MIT

import { convertFrame } from "./convert.js";
import { coverRect, sensorTransform, uprightFieldRect } from "./geometry.js";
import { drawPoster } from "./poster.js";

export function createImageSource({ createCanvas }) {
	let bitmap = null;
	let canvas = null;
	let ctx = null;
	let current = null;
	let held = null;
	let dirty = false;

	function render(width, height) {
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

	function ensureFrame() {
		if (!current || (!dirty && held)) return;
		const rgba = render(current.width, current.height);
		if (!held || held.length !== current.bytes) held = new Uint8Array(current.bytes);
		convertFrame(rgba, current, held);
		dirty = false;
	}

	return {
		kind: "image",
		onState: null,
		start(format) {
			current = format;
			held = null;
			dirty = true;
			ensureFrame();
		},
		stop() {
			current = null;
			held = null;
			dirty = false;
		},
		read(out, format) {
			if (!current) return false;
			if (dirty || !held) ensureFrame();
			if (!held) return false;
			out.set(held.subarray(0, format.bytes));
			return true;
		},
		state: () => "ready",
		setImage(next) {
			if (bitmap !== next) bitmap?.close();
			bitmap = next;
			dirty = true;
		},
		hasImage: () => bitmap !== null,
	};
}
