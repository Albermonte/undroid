// SPDX-License-Identifier: MIT
import { screenChoice, screenQuery, screenGroups, presetLabel, SCREEN_DEFAULT } from "./screen.js";

const androidTv = document.documentElement.hasAttribute("data-android-tv");
const q = new URLSearchParams(location.search);
const choice = screenChoice(q, androidTv);
const canonical = new URL(location.href);
for (const [param, value] of Object.entries(androidTv ? { screen: null, px: null } : screenQuery(choice))) {
	if (value === q.get(param)) continue;
	if (value === null) canonical.searchParams.delete(param);
	else canonical.searchParams.set(param, value);
}
if (canonical.href !== location.href) history.replaceState(history.state, "", canonical);
document.documentElement.style.setProperty("--screen-w", String(choice.width));
document.documentElement.style.setProperty("--screen-h", String(choice.height));

const devices = document.querySelector(".devices");
const current = devices.querySelector(androidTv ? 'a[href="/tv/"]' : 'a[href="/"]');
current.setAttribute("aria-current", "page");
current.removeAttribute("href");
const pick = /** @type {HTMLSelectElement | null} */ (document.getElementById("screen-pick"));
if (androidTv) {
	const top = document.querySelector(".top");
	document.getElementById("viewer").prepend(top);
	top.querySelector(".theme").before(devices);
	const screen = document.getElementById("screen-box");
	screen.setAttribute("aria-label", "Android TV screen");
	const fullscreen = document.getElementById("fullscreen");
	fullscreen.hidden = !document.fullscreenEnabled;
	document.getElementById("exit-fullscreen").addEventListener("click", () => document.exitFullscreen());
	fullscreen.addEventListener("click", async () => {
		try {
			await document.getElementById("phone").requestFullscreen();
			screen.focus({ preventScroll: true });
		} catch {
			fullscreen.title = "Full screen unavailable. Try again.";
		}
	});
} else if (pick) {
	if (choice.custom) pick.append(new Option("Custom", "custom"));
	for (const { group, ids } of screenGroups()) {
		const optgroup = document.createElement("optgroup");
		optgroup.label = group;
		for (const id of ids) optgroup.append(new Option(presetLabel(id), id));
		pick.append(optgroup);
	}
	pick.value = choice.custom ? "custom" : choice.id;
	pick.title = `${choice.width}×${choice.height} at ${choice.dpi} dpi`;
	pick.addEventListener("change", () => {
		const u = new URL(location.href);
		if (pick.value === SCREEN_DEFAULT) u.searchParams.delete("screen");
		else u.searchParams.set("screen", pick.value);
		location.assign(u);
	});
}
