// SPDX-License-Identifier: MIT

const MB = 1024 * 1024;
const JOB_WAIT_S = 25;
const EMPTY = "No checkpoints in this browser yet.";
const DEVICE = [
	["dev-restart", "restart_android"],
	["dev-reboot", "reboot"],
	["dev-reset", "factory_reset"],
];
const ROW_ACTIONS = [
	["restore", "Restore", "checkpoint_restore"],
	["download", "Download", "checkpoint_download"],
	["delete", "Delete", "checkpoint_delete"],
];

const two = (n) => String(n).padStart(2, "0");
const when = (iso) => {
	const d = new Date(iso);
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const withoutCode = (e) => String(e?.message ?? e).replace(/^[A-Z_]+: /, "");

/** @param {string} id */
const byId = (id) => document.getElementById(id);

export function mountAgentUi({ registry, jobs, readiness, store, stage, say }) {
	const nameInput = /** @type {HTMLInputElement} */ (byId("cp-name"));
	const toSelect = /** @type {HTMLSelectElement} */ (byId("cp-to"));
	const saveForm = /** @type {HTMLFormElement} */ (byId("cp-save"));
	const saveButton = /** @type {HTMLButtonElement} */ (saveForm.querySelector("button[type=submit]"));
	const uploadInput = /** @type {HTMLInputElement} */ (byId("cp-upload"));
	const uploadButton = /** @type {HTMLButtonElement} */ (byId("cp-upload-pick"));
	const list = byId("cp-list");
	const dialog = /** @type {HTMLDialogElement} */ (byId("confirm-dialog"));
	const confirmText = byId("confirm-text");
	const confirmOk = byId("confirm-ok");
	let saving = false;

	const allowed = (tool) => registry.allowed(tool) === null;
	const call = (name, args) => registry.call(name, args, { fromPage: true });

	function ask(text, action) {
		confirmText.textContent = text;
		confirmOk.textContent = action;
		dialog.returnValue = "";
		dialog.showModal();
		return new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true }));
	}

	async function finished(jobId) {
		for (;;) {
			const job = await jobs.wait(jobId, JOB_WAIT_S);
			if (job.state === "done") return job.result;
			if (job.state !== "running") throw new Error(job.error?.message ?? "the job failed");
		}
	}

	async function attempt(label, fn) {
		try {
			return await fn();
		} catch (e) {
			say(`${label}: ${withoutCode(e)}`);
			return undefined;
		}
	}

	function sync() {
		for (const [id, tool] of DEVICE) {
			const button = /** @type {HTMLButtonElement} */ (byId(id));
			button.disabled = !allowed(tool) || (tool === "restart_android" && readiness.phase !== "ready");
		}
		saveButton.disabled = saving || !allowed("checkpoint_save");
		uploadButton.disabled = !allowed("checkpoint_restore");
		for (const button of list.querySelectorAll("button[data-cp-action]")) {
			const tool = ROW_ACTIONS.find(([action]) => action === /** @type {HTMLElement} */ (button).dataset.cpAction)?.[2];
			/** @type {HTMLButtonElement} */ (button).disabled = !tool || !allowed(tool);
		}
	}

	function row(cp) {
		const li = document.createElement("li");
		const name = document.createElement("span");
		name.className = "cp-name";
		name.textContent = cp.name;
		const meta = document.createElement("span");
		meta.className = "cp-meta";
		meta.textContent = `${(cp.bytes / MB).toFixed(1)} MB · ${when(cp.created)}`;
		const actions = document.createElement("span");
		actions.className = "acts";
		for (const [action, label] of ROW_ACTIONS) {
			const button = document.createElement("button");
			button.type = "button";
			button.className = "ghost small";
			button.textContent = label;
			button.setAttribute("aria-label", `${label} ${cp.name}`);
			button.dataset.cpAction = action;
			button.dataset.cpName = cp.name;
			actions.append(button);
		}
		li.append(name, meta, actions);
		return li;
	}

	async function refresh() {
		let checkpoints = [];
		try {
			checkpoints = await store.list();
		} catch (e) {
			say(`Checkpoints: ${withoutCode(e)}`);
		}
		if (checkpoints.length) list.replaceChildren(...checkpoints.map(row));
		else {
			const empty = document.createElement("li");
			empty.className = "empty";
			empty.textContent = EMPTY;
			list.replaceChildren(empty);
		}
		sync();
	}

	async function restore(args, shown) {
		if (!(await ask(`Replace this device with "${shown}"? Its current apps and data are replaced.`, "Replace"))) return;
		await attempt("Restore", () => call("checkpoint_restore", { ...args(), confirm: "replace" }));
	}

	for (const [id, tool] of DEVICE) {
		byId(id).addEventListener("click", async () => {
			if (tool === "factory_reset") {
				const text = "Erase this device? Its apps, accounts and data are erased and the starting image is downloaded again. Checkpoints in this browser are kept.";
				if (!(await ask(text, "Erase"))) return;
				await attempt("Factory reset", () => call(tool, { confirm: "erase" }));
				return;
			}
			const label = tool === "reboot" ? "Reboot" : "Restart Android";
			const started = await attempt(label, () => call(tool, {}));
			if (started?.jobId) await attempt(label, () => finished(started.jobId));
		});
	}

	saveForm.addEventListener("submit", async (e) => {
		e.preventDefault();
		const name = nameInput.value.trim();
		const to = toSelect.value;
		saving = true;
		sync();
		say(`Saving "${name}"…`, true);
		const saved = await attempt("Save", async () => finished((await call("checkpoint_save", { name, to })).jobId));
		saving = false;
		if (saved) {
			say(to === "file" ? `Saved "${name}" as a file` : `Saved "${name}"`);
			nameInput.value = "";
		}
		await refresh();
	});

	uploadButton.addEventListener("click", () => uploadInput.click());
	uploadInput.addEventListener("change", async () => {
		const file = uploadInput.files?.[0];
		uploadInput.value = "";
		if (file) await restore(() => ({ uploadId: stage(file) }), file.name);
	});

	list.addEventListener("click", async (e) => {
		const button = /** @type {HTMLElement} */ (e.target).closest?.("button[data-cp-action]");
		if (!(button instanceof HTMLButtonElement)) return;
		const name = button.dataset.cpName;
		const action = button.dataset.cpAction;
		if (action === "restore") await restore(() => ({ name }), name);
		else if (action === "download") await attempt("Download", () => call("checkpoint_download", { name }));
		else if (action === "delete" && (await ask(`Delete the checkpoint "${name}"?`, "Delete"))) {
			await attempt("Delete", () => call("checkpoint_delete", { name }));
			await refresh();
		}
	});

	readiness.onChange(sync);
	void refresh();
	return { refresh };
}
