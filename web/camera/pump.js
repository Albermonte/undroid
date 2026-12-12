// SPDX-License-Identifier: MIT

export function createFramePump({ render, convert, setInterval, clearInterval }) {
	let timer = null;
	let held = null;
	let current = null;

	function renderFrame() {
		const rgba = render(current.width, current.height);
		if (!rgba) return;
		held ??= new Uint8Array(current.bytes);
		convert(rgba, current, held);
	}

	function stop() {
		if (timer !== null) clearInterval(timer);
		timer = null;
	}

	function start(format) {
		stop();
		current = format;
		held = null;
		renderFrame();
		timer = setInterval(renderFrame, 1000 / format.fps);
	}

	function read(out, format) {
		if (!held) return false;
		out.set(held.subarray(0, format.bytes));
		return true;
	}

	return { start, stop, read };
}
