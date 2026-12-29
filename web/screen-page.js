// SPDX-License-Identifier: MIT
import { screenChoice, screenQuery, screenGroups, presetLabel, SCREEN_DEFAULT, PX_DEFAULT } from "./screen.js";
import { addKeptSettings, keepSettings } from "./settings.js";

const androidTv = document.documentElement.hasAttribute("data-android-tv");
const canonical = new URL(location.href);
const q = canonical.searchParams;
const kept = addKeptSettings(q, androidTv);
const choice = screenChoice(q, androidTv);
for (const [param, value] of Object.entries(androidTv ? { screen: null, px: null } : screenQuery(choice))) {
	if (value === q.get(param)) continue;
	if (value !== null) canonical.searchParams.set(param, value);
	// A default in a link stays while settings are kept, or a reload would bring those back.
	else if (kept) canonical.searchParams.set(param, param === "px" ? PX_DEFAULT : SCREEN_DEFAULT);
	else canonical.searchParams.delete(param);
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
		keepSettings(u.searchParams, androidTv);
		location.assign(u);
	});
}
