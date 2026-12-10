// SPDX-License-Identifier: MIT
import { screenChoice, screenQuery, screenGroups, presetLabel, SCREEN_DEFAULT } from "./screen.js";

const androidTv = document.documentElement.hasAttribute("data-android-tv");
const q = new URLSearchParams(location.search);
const choice = screenChoice(q, androidTv);
const canonical = new URL(location.href);
for (const [param, value] of Object.entries(screenQuery(choice))) {
	if (value === q.get(param)) continue;
	if (value === null) canonical.searchParams.delete(param);
	else canonical.searchParams.set(param, value);
}
if (canonical.href !== location.href) history.replaceState(history.state, "", canonical);
document.documentElement.style.setProperty("--screen-w", String(choice.width));
document.documentElement.style.setProperty("--screen-h", String(choice.height));

const pick = /** @type {HTMLSelectElement | null} */ (document.getElementById("screen-pick"));
if (pick) {
	pick.disabled = androidTv;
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
