// SPDX-License-Identifier: MIT

const FIELD_ASPECT = 16 / 9;

export function uprightToSensor({ u, v }, width, height) {
	return { x: v, y: height - 1 - u };
}

export function sensorTransform(width, height) {
	return [0, -1, 1, 0, 0, height];
}

export function fieldCrop(width, height) {
	const shown = Math.min(1, width / height / FIELD_ASPECT);
	return { x: (1 - shown) / 2, y: 0, w: shown, h: 1 };
}

export function uprightFieldRect(width, height) {
	const crop = fieldCrop(width, height);
	const w = height / crop.h;
	const h = width / crop.w;
	return { x: (crop.y + crop.h - 1) * w, y: 0 - crop.x * h, w, h };
}

export function coverRect(srcW, srcH, dstW, dstH) {
	const scale = Math.max(dstW / srcW, dstH / srcH);
	const sw = dstW / scale;
	const sh = dstH / scale;
	return { sx: (srcW - sw) / 2, sy: (srcH - sh) / 2, sw, sh };
}
