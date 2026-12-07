// SPDX-License-Identifier: MIT

/** @typedef {import("./link.js").LinkState} LinkState */

/** Chrome's Local Network Access permission for this origin (loopback-network from Chrome 158). */
export async function localNetworkPermission() {
	for (const name of ["loopback-network", "local-network-access"]) {
		try {
			return /** @type {"granted" | "prompt" | "denied"} */ ((await navigator.permissions.query(/** @type {any} */ ({ name }))).state);
		} catch {}
	}
	return "unknown";
}

const ERRORS = {
	format: "Enter the 8-digit code that npx @undroid-run/bridge shows.",
	code: "That code did not match. Use the code npx @undroid-run/bridge shows now.",
	locked: "Too many wrong codes. Wait 30 seconds, then use the new code npx @undroid-run/bridge shows.",
};

/** @param {LinkState} s */
function describe(s) {
	switch (s.kind) {
		case "linked":
			return `adb connect 127.0.0.1:${s.adbPort}. Android's internet goes through ${s.internet === "computer" ? "this computer" : "this site"}.`;
		case "linking":
			return "Linking…";
		case "no-helper":
			return "The helper is not running. Start it with npx @undroid-run/bridge.";
		case "permission":
			return "Chrome needs your permission to reach the helper on this computer.";
		case "denied":
			return "Chrome blocked this site from your local network. Allow it in the site settings, then retry.";
		case "busy":
			return "Another Undroid tab is linked to this computer.";
		case "forgotten":
			return "The computer forgot this browser. Enter a new code from npx @undroid-run/bridge.";
		case "lost":
			return s.relayDropped ? "The link to the computer dropped. Android has no internet until it restarts." : "The link to the computer dropped.";
		default:
			return s.relayDropped
				? "Not linked. Android has no internet until it restarts."
				: "Not linked. Run npx @undroid-run/bridge on this computer and enter its code.";
	}
}

/**
 * The Computer row: status, pairing code, Retry, Reboot and Forget.
 * @param {{ link: ReturnType<typeof import("./link.js").createComputerLink>, root: HTMLElement, reboot: () => void, onPaired?: () => void }} opts
 * @returns {(state: LinkState) => void} render
 */
export function mountComputerUi({ link, root, reboot, onPaired = undefined }) {
	const el = (id) => /** @type {HTMLElement} */ (root.querySelector(`#${id}`));
	const status = el("computer-status");
	const form = /** @type {HTMLFormElement} */ (el("computer-pair"));
	const code = /** @type {HTMLInputElement} */ (el("computer-code"));
	const retry = /** @type {HTMLButtonElement} */ (el("computer-retry"));
	const restart = /** @type {HTMLButtonElement} */ (el("computer-reboot"));
	const forget = /** @type {HTMLButtonElement} */ (el("computer-forget"));

	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		const s = await link.pair(code.value);
		if (s.kind === "linked") {
			code.value = "";
			onPaired?.();
		}
	});
	retry.addEventListener("click", () => void link.connect());
	forget.addEventListener("click", () => void link.forget());
	restart.addEventListener("click", () => reboot());

	return (s) => {
		status.textContent = s.error && (s.kind === "off" || s.kind === "forgotten") ? ERRORS[s.error] : describe(s);
		form.hidden = !(s.kind === "off" || s.kind === "forgotten");
		retry.hidden = !["no-helper", "permission", "denied", "busy", "lost"].includes(s.kind);
		retry.textContent = s.kind === "permission" ? "Allow" : "Retry";
		const offerInternet = s.kind === "linked" && s.internet === "site";
		restart.hidden = !(offerInternet || s.relayDropped);
		restart.textContent = s.relayDropped ? "Reboot Android" : "Reboot to use this computer's internet";
		forget.hidden = ["off", "forgotten", "linking"].includes(s.kind);
	};
}
