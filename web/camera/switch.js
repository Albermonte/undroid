// SPDX-License-Identifier: MIT

export function createCameraSwitch({ sources, initial, onChange }) {
	let picked = initial;
	let format = null;
	let last = null;
	const running = new Set();

	function status() {
		if (!format) return { source: picked, state: "idle", stream: null };
		const state = sources[picked].state();
		return {
			source: picked,
			state: state === "ready" ? "streaming" : state,
			stream: { width: format.width, height: format.height, fps: format.fps, format: format.pixelFormat },
		};
	}

	function emit() {
		const now = status();
		const key = JSON.stringify(now);
		if (key === last) return;
		last = key;
		onChange(now);
	}

	function begin(kind) {
		if (running.has(kind)) return;
		running.add(kind);
		sources[kind].start(format);
	}

	function end(kind) {
		if (!running.delete(kind)) return;
		sources[kind].stop();
	}

	function reconcile() {
		if (format && picked !== "scene") {
			if (sources[picked].state() === "ready") end("scene");
			else begin("scene");
		}
		emit();
	}

	for (const source of Object.values(sources)) source.onState = reconcile;

	function failed(kind) {
		const state = sources[kind].state();
		return state !== "ready" && state !== "asking";
	}

	function retry(kind) {
		end(kind);
		begin(kind);
		reconcile();
	}

	function pick(kind) {
		if (kind === picked) {
			if (format && failed(kind)) retry(kind);
			return;
		}
		if (format) for (const k of [...running]) end(k);
		picked = kind;
		if (format) begin(kind);
		reconcile();
	}

	function onStream(next) {
		if (!next) {
			for (const k of [...running]) end(k);
			format = null;
			emit();
			return;
		}
		for (const k of [...running]) end(k);
		format = next;
		begin(picked);
		reconcile();
	}

	function read(out, wanted) {
		const source = sources[picked].state() === "ready" ? sources[picked] : sources.scene;
		return source.read(out, wanted);
	}

	return { onStream, read, pick, current: () => picked, state: status };
}
