// SPDX-License-Identifier: MIT

function drawWindow(ctx, element, width, height) {
	const base = element.getBoundingClientRect();
	if (!base.width || !base.height) return false;
	const sx = width / base.width;
	const sy = height / base.height;
	let drew = false;
	for (const canvas of element.querySelectorAll("canvas")) {
		const r = canvas.getBoundingClientRect();
		if (!r.width || !r.height || !canvas.width || !canvas.height) continue;
		ctx.drawImage(canvas, (r.left - base.left) * sx, (r.top - base.top) * sy, r.width * sx, r.height * sy);
		drew = true;
	}
	return drew;
}

function dataUrl(blob) {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}

export async function capture({ kmsCanvas, wl, screen }, { maxEdge, format, quality }) {
	const { width, height } = screen;
	const full = new OffscreenCanvas(width, height);
	const ctx = full.getContext("2d");
	const fromWayland = wl.active && wl.activeWin && drawWindow(ctx, wl.activeWin.element, width, height);
	if (!fromWayland) ctx.drawImage(kmsCanvas, 0, 0, width, height);
	const k = Math.min(1, maxEdge / Math.max(width, height));
	const w = Math.round(width * k);
	const h = Math.round(height * k);
	let out = full;
	if (w !== width || h !== height) {
		out = new OffscreenCanvas(w, h);
		const scaled = out.getContext("2d");
		scaled.imageSmoothingQuality = "high";
		scaled.drawImage(full, 0, 0, w, h);
	}
	const blob = await out.convertToBlob({ type: `image/${format}`, quality });
	return { image: await dataUrl(blob), width: w, height: h, scale: Math.round((width / w) * 1000) / 1000 };
}
