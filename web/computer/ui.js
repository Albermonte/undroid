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
	format: "Enter the 8-digit code from your terminal.",
	code: "That code did not match. Check the code in your terminal.",
	locked: "Too many wrong codes. Wait 30 seconds, then enter the new code from your terminal.",
};

/** @param {LinkState} s */
function describe(s) {
	switch (s.kind) {
		case "linked":
			return `Linked. Android's internet goes through ${s.internet === "computer" ? "this computer" : "this site"}.`;
		case "linking":
			return "Linking…";
		case "no-helper":
			return "Start the helper in a terminal, then retry.";
		case "permission":
			return "Chrome needs your permission to reach the helper on this computer.";
		case "denied":
			return "Chrome blocked this site from your local network. Allow it in the site settings, then retry.";
		case "busy":
			return "Another Undroid tab is linked to this computer.";
		case "forgotten":
			return "The computer forgot this browser. Enter a new code from your terminal.";
		case "lost":
			return s.relayDropped ? "The link to the computer dropped. Android has no internet until it restarts." : "The link to the computer dropped.";
		default:
			return s.relayDropped
				? "Not linked. Android has no internet until it restarts."
				: "Run this in a terminal, then enter the code.";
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
		if (!form.hidden || s.kind === "no-helper" || s.kind === "linked") {
			const command = document.createElement("code");
			command.textContent = s.kind === "linked" ? `adb connect 127.0.0.1:${s.adbPort}` : "npx @undroid-run/bridge";
			status.append(command);
		}
		retry.hidden = !["no-helper", "permission", "denied", "busy", "lost"].includes(s.kind);
		retry.textContent = s.kind === "permission" ? "Allow" : "Retry";
		const offerInternet = s.kind === "linked" && s.internet === "site";
		restart.hidden = !(offerInternet || s.relayDropped);
		restart.textContent = s.relayDropped ? "Reboot Android" : "Reboot to use this computer's internet";
		forget.hidden = ["off", "forgotten", "linking"].includes(s.kind);
	};
}
