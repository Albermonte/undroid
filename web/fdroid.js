// SPDX-License-Identifier: MIT

export async function downloadApk(app, path = "/fdroid/" + encodeURIComponent(app.file), source = "F-Droid") {
	const response = await fetch(path);
	if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}).`);
	const data = await response.arrayBuffer();
	const digest = await crypto.subtle.digest("SHA-256", data);
	const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
	if (data.byteLength !== app.size || sha256 !== app.sha256) {
		throw new Error(`The APK did not match ${source}'s checksum.`);
	}
	return new File([data], app.file, { type: "application/vnd.android.package-archive" });
}

export function mountFdroid(install) {
	const dialog = /** @type {HTMLDialogElement} */ (document.querySelector("#fdroid-dialog"));
	const query = /** @type {HTMLInputElement} */ (dialog.querySelector("input"));
	const list = dialog.querySelector("ul");
	const status = dialog.querySelector("[role=status]");
	let apps, loading, downloading = false;
	function render() {
		if (!apps) return;
		const term = query.value.trim().toLowerCase();
		const found = term ? apps.filter((app) => (app.name + " " + app.id + " " + app.summary).toLowerCase().includes(term)) : apps;
		const rows = found.slice(0, 30).map((app) => {
			const row = document.createElement("li");
			const name = document.createElement("strong");
			name.textContent = app.name;
			const desc = document.createElement("small");
			desc.textContent = app.summary || app.id;
			const button = document.createElement("button");
			button.className = "ghost";
			button.type = "button";
			button.textContent = "Install";
			button.setAttribute("aria-label", "Install " + app.name);
			button.disabled = downloading;
			button.onclick = async () => {
				if (downloading) return;
				downloading = true;
				for (const item of list.querySelectorAll("button")) item.disabled = true;
				status.textContent = `Downloading ${app.name}…`;
				try {
					const file = await downloadApk(app);
					dialog.close();
					await install(file);
				} catch (error) {
					status.textContent = error.message || "Download failed.";
				} finally {
					downloading = false;
					for (const item of list.querySelectorAll("button")) item.disabled = false;
				}
			};
			row.append(name, desc, button);
			return row;
		});
		list.replaceChildren(...rows);
		if (!downloading) status.textContent = !found.length ? "No matching apps." : found.length > rows.length ? `Showing 30 of ${found.length}. Refine your search for more.` : "";
	}
	async function open() {
		dialog.showModal();
		query.focus();
		if (!apps) {
			status.textContent = "Loading apps…";
			try {
				loading ??= fetch("/fdroid-catalog.json").then((response) => {
					if (!response.ok) throw new Error();
					return response.json();
				});
				apps = await loading;
			} catch {
				loading = null;
				status.textContent = "Couldn't load the catalog. Close and reopen it to retry.";
				return;
			}
		}
		render();
	}
	for (const button of document.querySelectorAll("[data-open-fdroid]")) button.addEventListener("click", open);
	query.addEventListener("input", render);
}
