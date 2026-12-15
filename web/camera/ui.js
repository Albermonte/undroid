// SPDX-License-Identifier: MIT

/** @typedef {{ source: "scene" | "webcam" | "image", state: string, stream: { width: number, height: number, fps: number } | null }} CameraStatus */

/** @param {CameraStatus} s */
function describe(s) {
	switch (s.state) {
		case "streaming":
			return s.stream ? `In use · ${s.stream.width}×${s.stream.height} · ${s.stream.fps} fps` : "In use";
		case "asking":
			return "Waiting for webcam permission";
		case "denied":
			return "Webcam blocked: allow it in the site settings (Scene is shown)";
		case "unavailable":
			return "No webcam found (Scene is shown)";
		default:
			return "Not in use";
	}
}

/**
 * @param {{
 *   root: ParentNode,
 *   cameraSwitch: { pick: (source: string) => void, state: () => CameraStatus },
 *   cameraImage: { set: (bitmap: any) => void, has: () => boolean },
 *   decodeImage: (file: File) => Promise<any>,
 * }} deps
 * @returns {(status: CameraStatus) => void}
 */
export function mountCameraUi({ root, cameraSwitch, cameraImage, decodeImage }) {
	const buttons = /** @type {HTMLButtonElement[]} */ ([...root.querySelectorAll("button[data-camera]")]);
	const pickButton = /** @type {HTMLButtonElement | null} */ (root.querySelector("#camera-pick"));
	const input = /** @type {HTMLInputElement | null} */ (root.querySelector("#camera-file"));
	const statusEl = root.querySelector("#camera-status");

	/** @param {CameraStatus} status */
	function render(status) {
		for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.camera === status.source));
		if (pickButton) pickButton.hidden = status.source !== "image";
		if (statusEl) statusEl.textContent = describe(status);
	}

	for (const b of buttons) {
		b.addEventListener("click", () => {
			const source = /** @type {string} */ (b.dataset.camera);
			if (source === "image" && !cameraImage.has()) input?.click();
			else cameraSwitch.pick(source);
		});
	}
	pickButton?.addEventListener("click", () => input?.click());
	input?.addEventListener("change", async () => {
		const file = input.files?.[0];
		input.value = "";
		if (!file) return;
		try {
			cameraImage.set(await decodeImage(file));
		} catch {
			if (statusEl) statusEl.textContent = `Could not read "${file.name}" as an image`;
			return;
		}
		cameraSwitch.pick("image");
		render(cameraSwitch.state());
	});

	return render;
}
