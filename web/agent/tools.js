// SPDX-License-Identifier: MIT

import { AgentError } from "./core.js";
import {
	inAndroid,
	classifyExit,
	stripMarks,
	capOutput,
	checkPkg,
	sq,
	logcatCmd,
	crashesCmd,
	parseCrashes,
	parseUiDump,
	userReady,
	PRINT_INIT_PID,
} from "./guest.js";
import { tap, swipe, pressKey, KEYS, KEYEVENTS, MAX_KEY_CODE, splitText } from "./input.js";
import { restartPage, setPending, within } from "./lifecycle.js";
import { FORMAT, encodeHeader, readHeader, validName, validateCheckpoint, freeName, fileName } from "./checkpoint-file.js";

export const VERSION = "0.1.0";

const HOST_GRACE_S = 30;
const SHELL_DEFAULTS = { timeoutS: 60, maxBytes: 65536 };
const LOGCAT_MAX_BYTES = 262144;
const UI_DUMP = "/data/local/tmp/undroid-ui.xml";
const UI_DUMP_TIMEOUT_S = 90;
const UI_DUMP_MAX_BYTES = 4 << 20;
const UI_DUMP_TRIES = 3;
const UI_DUMP_RETRY_MS = 3000;
const NO_WINDOW_YET = /null root node/;
const ACTIVITY = /^[A-Za-z0-9_.$/]+$/;
const COMPONENT = /^[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+$/;
const EXPORT_LIMIT_MS = 300_000;
const BUILD_READ_S = 5;
const QUOTA_LIMIT_MS = 3000;
const FREEZE_TIMEOUT_S = 30;
const FREEZE = "/system/bin/toybox fsfreeze -f /data";
const THAW = "/system/bin/toybox fsfreeze -u /data";
const FROZEN_BY_SOMEONE_ELSE = /Device or resource busy/;
const NOT_FROZEN = /Invalid argument/;
const INIT_LOOKUP_LIMIT_MS = (FREEZE_TIMEOUT_S + HOST_GRACE_S) * 1000;
const BUILD_LIMIT_MS = (BUILD_READ_S + 2) * 1000;
const DOWNLOAD_LIMIT_MS = 600_000;
const RESTART_POLL_MS = 2000;
const RESTART_LIMIT_MS = 300_000;
const RESTART_PROBE = `echo "$(pidof system_server)|$(${userReady("cmd")} && echo ready)"`;

export const schema = (properties, required = []) => ({
	type: "object",
	properties,
	...(required.length ? { required } : {}),
});

export function runInAndroid(deps, cmd, { timeoutS = SHELL_DEFAULTS.timeoutS, maxBytes = SHELL_DEFAULTS.maxBytes } = {}) {
	return deps.queue.run(() => runNow(deps, cmd, timeoutS, maxBytes));
}

async function runNow(deps, cmd, timeoutS, maxBytes, initPid = undefined) {
	const controller = new AbortController();
	const started = deps.now();
	let timer;
	const hostDeadline = new Promise((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(new AgentError("TIMEOUT", `Android did not answer within ${timeoutS + HOST_GRACE_S} s; the command was stopped`));
		}, (timeoutS + HOST_GRACE_S) * 1000);
	});
	try {
		const running = deps.exec(inAndroid(cmd, { timeoutS, maxBytes, initPid }), { signal: controller.signal });
		running.catch(() => {});
		const r = await Promise.race([running, hostDeadline]);
		const stderr = String(r.stderr ?? "");
		const kind = classifyExit({ exitCode: r.exitCode, stderr });
		if (kind === "noinit") throw new AgentError("NOT_READY", "Android's init is not running yet");
		if (kind === "timeout") throw new AgentError("TIMEOUT", `the command ran longer than ${timeoutS} s and was stopped`);
		const out = capOutput(String(r.stdout ?? ""), maxBytes);
		const err = capOutput(stripMarks(stderr), maxBytes);
		return {
			exitCode: r.exitCode,
			signal: r.signal ?? null,
			stdout: out.text,
			stderr: err.text,
			truncated: out.truncated || err.truncated,
			ms: deps.now() - started,
		};
	} finally {
		clearTimeout(timer);
	}
}

function checkActivity(activity) {
	if (!ACTIVITY.test(activity)) throw new AgentError("BAD_ARGS", `"${activity}" is not an activity name`);
}

async function inAndroidOk(deps, cmd, opts = undefined) {
	const r = await runInAndroid(deps, cmd, opts);
	if (r.exitCode !== 0) {
		throw new AgentError("GUEST_ERROR", (r.stderr || r.stdout).trim() || `exit ${r.exitCode ?? `signal ${r.signal}`}`);
	}
	return r;
}

function evdevOf(deps) {
	const evdev = deps.evdev();
	if (!evdev) throw new AgentError("NOT_READY", "the input device is not there yet");
	return evdev;
}

const PKG_PROP = { type: "string", maxLength: 255 };
const COORD = { type: "integer", minimum: 0 };

async function statusOf(deps) {
	const r = deps.readiness;
	const m = deps.machine();
	const { width, height, dpi, exact } = deps.screen;
	const link = deps.computer();
	return {
		phase: r.phase,
		bootId: r.bootId,
		bootSecs: r.bootSecs,
		lastError: r.lastError,
		screen: { width, height, dpi, exact },
		cpus: m.cpus,
		mem: m.mem,
		net: m.net,
		storage: m.storage,
		agentTools: deps.agentEnabled(),
		storageQuota: await within(deps.quota(), QUOTA_LIMIT_MS, (resolve) => resolve(null)).catch(() => null),
		camera: deps.camera(),
		computer: { link: link.kind, adbPort: link.adbPort ?? null, internet: link.internet, relayDropped: Boolean(link.relayDropped) },
	};
}

export function defineTools(registry, deps) {
	registry.define({
		name: "status",
		description:
			"The phone's state: phase (idle, loading, kernel, booting, ready, restarting, error, locked), boot id, boot time, screen size in Android pixels, CPUs, memory, network, storage backend, last error, browser storage quota, the camera source and state (camera), and the link to this computer's adb helper (computer.link, computer.adbPort for adb connect 127.0.0.1:<adbPort>, computer.internet). Works in every phase.",
		inputSchema: schema({}),
		needs: "any",
		readOnly: true,
		handler: () => statusOf(deps),
	});

	registry.define({
		name: "wait_ready",
		description:
			"Wait until Android has finished booting, for up to timeoutS seconds (max 25), then return status. Call it again while the phase is still loading, kernel, booting or restarting.",
		inputSchema: schema({ timeoutS: { type: "integer", minimum: 1, maximum: 25, default: 25 } }),
		needs: "any",
		readOnly: true,
		handler: async ({ timeoutS }) => {
			await deps.readiness.whenReady(timeoutS * 1000);
			return statusOf(deps);
		},
	});

	registry.define({
		name: "shell",
		description:
			"Run a shell command as root inside Android (like adb shell), with Android's environment. Returns exitCode, signal, stdout, stderr, truncated and ms. The command and everything it starts are stopped after timeoutS seconds (TIMEOUT); output keeps the last maxBytes bytes of each stream. A background process meant to outlive the call must leave the process group: setsid cmd >/dev/null 2>&1 &.",
		inputSchema: schema(
			{
				cmd: { type: "string", maxLength: 8192 },
				timeoutS: { type: "integer", minimum: 1, maximum: 600, default: SHELL_DEFAULTS.timeoutS },
				maxBytes: { type: "integer", minimum: 1024, maximum: 1048576, default: SHELL_DEFAULTS.maxBytes },
			},
			["cmd"],
		),
		needs: "ready",
		consequential: true,
		untrustedContent: true,
		handler: ({ cmd, timeoutS, maxBytes }) => runInAndroid(deps, cmd, { timeoutS, maxBytes }),
	});

	registry.define({
		name: "screenshot",
		description:
			"A picture of the phone's screen as a data URL. The longest edge is at most maxEdge pixels; scale is Android display pixels per image pixel, so multiply image coordinates by scale before tap.",
		inputSchema: schema({
			maxEdge: { type: "integer", minimum: 160, maximum: 2048, default: 1024 },
			format: { type: "string", enum: ["jpeg", "png"], default: "jpeg" },
			quality: { type: "number", minimum: 0.3, maximum: 1, default: 0.8 },
		}),
		needs: "kernel",
		untrustedContent: true,
		readOnly: true,
		handler: (args) => deps.capture(args),
	});

	registry.define({
		name: "tap",
		description: "Tap the screen at (x, y) in Android display pixels (status.screen gives the size).",
		inputSchema: schema({ x: COORD, y: COORD }, ["x", "y"]),
		needs: "ready",
		handler: async ({ x, y }) => {
			await tap(evdevOf(deps), deps.screen, x, y, undefined, deps.sleep);
			return { ok: true };
		},
	});

	registry.define({
		name: "long_press",
		description: "Press and hold at (x, y) in Android display pixels for ms milliseconds.",
		inputSchema: schema({ x: COORD, y: COORD, ms: { type: "integer", minimum: 300, maximum: 5000, default: 800 } }, ["x", "y"]),
		needs: "ready",
		handler: async ({ x, y, ms }) => {
			await tap(evdevOf(deps), deps.screen, x, y, ms, deps.sleep);
			return { ok: true };
		},
	});

	registry.define({
		name: "swipe",
		description: "Swipe from (x1, y1) to (x2, y2) in Android display pixels over ms milliseconds.",
		inputSchema: schema(
			{ x1: COORD, y1: COORD, x2: COORD, y2: COORD, ms: { type: "integer", minimum: 50, maximum: 5000, default: 300 } },
			["x1", "y1", "x2", "y2"],
		),
		needs: "ready",
		handler: async ({ x1, y1, x2, y2, ms }) => {
			await swipe(evdevOf(deps), deps.screen, x1, y1, x2, y2, ms, deps.sleep);
			return { ok: true };
		},
	});

	registry.define({
		name: "key",
		description: `Press a key: one of back, home, recents, enter, delete, tab, or a Linux key code (code, 1 to ${MAX_KEY_CODE}).`,
		inputSchema: {
			...schema({
				key: { type: "string", enum: Object.keys(KEYEVENTS) },
				code: { type: "integer", minimum: 1, maximum: MAX_KEY_CODE },
			}),
			oneOfRequired: [["key", "code"]],
		},
		needs: "ready",
		handler: async ({ key, code }) => {
			if (key && !(key in KEYS)) {
				await inAndroidOk(deps, `input keyevent ${KEYEVENTS[key]}`);
				return { ok: true };
			}
			pressKey(evdevOf(deps), key ? KEYS[key] : code);
			return { ok: true };
		},
	});

	registry.define({
		name: "type_text",
		description:
			"Type text into the focused field with the keyboard. Only printable ASCII and newlines can be typed; other characters are skipped and returned in notTyped.",
		inputSchema: schema({ text: { type: "string", maxLength: 2000 } }, ["text"]),
		needs: "ready",
		handler: async ({ text }) => {
			const evdev = evdevOf(deps);
			const { keys, notTyped } = splitText(text);
			for (const { code, shift } of keys) pressKey(evdev, code, shift);
			return { typed: keys.length, notTyped };
		},
	});

	registry.define({
		name: "logcat",
		description:
			"Read Android's log (logcat -d). tags is a comma-separated list of tags shown at level (others hidden); pkg keeps one running app's lines; since is a logcat time like '12-04 10:00:00.000'; clear empties the log instead.",
		inputSchema: schema({
			lines: { type: "integer", minimum: 1, maximum: 5000, default: 200 },
			buffer: { type: "string", enum: ["main", "system", "crash", "events", "all"] },
			tags: { type: "string", maxLength: 1024 },
			level: { type: "string", enum: ["V", "D", "I", "W", "E", "F"] },
			pkg: PKG_PROP,
			since: { type: "string", maxLength: 64 },
			clear: { type: "boolean", default: false },
		}),
		needs: "ready",
		untrustedContent: true,
		handler: async ({ tags, ...rest }) => {
			const tagList = tags
				?.split(",")
				.map((t) => t.trim())
				.filter(Boolean);
			const cmd = logcatCmd({ ...rest, tags: tagList });
			const r = await inAndroidOk(deps, cmd, { maxBytes: LOGCAT_MAX_BYTES });
			return { lines: r.stdout.split("\n").filter((line) => line !== ""), truncated: r.truncated };
		},
	});

	registry.define({
		name: "crashes",
		description: "Recent crashes: the crash log buffer (optionally one app's lines), ANR files and tombstones.",
		inputSchema: schema({ pkg: PKG_PROP, since: { type: "string", maxLength: 64 } }),
		needs: "ready",
		untrustedContent: true,
		readOnly: true,
		handler: async (args) => parseCrashes((await runInAndroid(deps, crashesCmd(args), { maxBytes: LOGCAT_MAX_BYTES })).stdout),
	});

	registry.define({
		name: "launch",
		description:
			"Start an app by package name (its launcher activity, or activity) and wait for it to show. Returns the component and Android's TotalTime in ms.",
		inputSchema: schema({ pkg: PKG_PROP, activity: { type: "string", maxLength: 255 } }, ["pkg"]),
		needs: "ready",
		handler: async ({ pkg, activity }) => {
			checkPkg(pkg);
			if (activity !== undefined) checkActivity(activity);
			let component = activity === undefined ? null : activity.includes("/") ? activity : `${pkg}/${activity}`;
			for (const category of ["LAUNCHER", "LEANBACK_LAUNCHER"]) {
				if (component) break;
				const resolved = await runInAndroid(deps, `cmd package resolve-activity --brief -c android.intent.category.${category} ${sq(pkg)} | tail -1`);
				if (COMPONENT.test(resolved.stdout.trim())) component = resolved.stdout.trim();
			}
			if (!component) throw new AgentError("BAD_ARGS", `${pkg} has no launcher activity`);
			const r = await inAndroidOk(deps, `am start -W -n ${sq(component)}`);
			if (/^Error/m.test(r.stdout)) throw new AgentError("GUEST_ERROR", r.stdout.trim());
			const total = /TotalTime: (\d+)/.exec(r.stdout);
			return { component, totalTimeMs: total ? Number(total[1]) : null };
		},
	});

	registry.define({
		name: "stop_app",
		description: "Force-stop an app by package name.",
		inputSchema: schema({ pkg: PKG_PROP }, ["pkg"]),
		needs: "ready",
		handler: async ({ pkg }) => {
			checkPkg(pkg);
			await inAndroidOk(deps, `am force-stop ${sq(pkg)}`);
			return { ok: true };
		},
	});

	registry.define({
		name: "uninstall",
		description: "Uninstall an app by package name.",
		inputSchema: schema({ pkg: PKG_PROP }, ["pkg"]),
		needs: "ready",
		untrustedContent: true,
		destructive: true,
		handler: async ({ pkg }) => {
			checkPkg(pkg);
			const r = await runInAndroid(deps, `cmd package uninstall ${sq(pkg)}`);
			const output = `${r.stdout}${r.stderr}`.trim();
			return { ok: r.exitCode === 0 && /Success/.test(output), output };
		},
	});

	registry.define({
		name: "open_uri",
		description: "Open a URI (a web page, a deep link) with Android's VIEW intent, optionally in the app pkg.",
		inputSchema: schema({ uri: { type: "string", maxLength: 2048 }, pkg: PKG_PROP }, ["uri"]),
		needs: "ready",
		handler: async ({ uri, pkg }) => {
			if (pkg !== undefined) checkPkg(pkg);
			const r = await inAndroidOk(deps, `am start -W -a android.intent.action.VIEW -d ${sq(uri)}${pkg ? ` ${sq(pkg)}` : ""}`);
			if (/^Error/m.test(r.stdout)) throw new AgentError("GUEST_ERROR", r.stdout.trim());
			return { component: /^Activity: (\S+)/m.exec(r.stdout)?.[1] ?? null };
		},
	});

	registry.define({
		name: "ui_tree",
		description:
			"The screen's views from uiautomator: text, resource id, content description, class, bounds [x1, y1, x2, y2] in Android pixels and clickable. interactiveOnly keeps clickable, scrollable or labelled views. Takes 10 to 40 s.",
		inputSchema: schema({
			interactiveOnly: { type: "boolean", default: true },
			maxNodes: { type: "integer", minimum: 1, maximum: 2000, default: 300 },
		}),
		needs: "ready",
		untrustedContent: true,
		readOnly: true,
		handler: async ({ interactiveOnly, maxNodes }) => {
			for (let attempt = 1; ; attempt++) {
				const r = await runInAndroid(deps, `rm -f ${UI_DUMP}; uiautomator dump ${UI_DUMP} && cat ${UI_DUMP}`, {
					timeoutS: UI_DUMP_TIMEOUT_S,
					maxBytes: UI_DUMP_MAX_BYTES,
				});
				const failed = /^ERROR:.*$/m.exec(`${r.stdout}\n${r.stderr}`);
				if (!failed && r.exitCode === 0) return parseUiDump(r.stdout, { interactiveOnly, maxNodes });
				if (attempt < UI_DUMP_TRIES && failed && NO_WINDOW_YET.test(failed[0])) {
					await deps.sleep(UI_DUMP_RETRY_MS);
					continue;
				}
				throw new AgentError("GUEST_ERROR", failed?.[0] ?? ((r.stderr || r.stdout).trim() || `exit ${r.exitCode}`));
			}
		},
	});

	registry.define({
		name: "job",
		description:
			"The state of a long-running tool call (install_apk, restart_android, checkpoint_save): running, done with its result, or failed with its error. waitS (max 25) waits for the job to end first.",
		inputSchema: schema(
			{ jobId: { type: "string", maxLength: 64 }, waitS: { type: "integer", minimum: 0, maximum: 25, default: 0 } },
			["jobId"],
		),
		needs: "any",
		untrustedContent: true,
		readOnly: true,
		handler: ({ jobId, waitS }) => deps.jobs.wait(jobId, waitS),
	});

	defineLifecycleTools(registry, deps);
	defineInstallTools(registry, deps);
	defineCameraTools(registry, deps);
	defineCheckpointTools(registry, deps);
}

async function dataUsedBytes(deps) {
	const r = await deps.exec("df -k /android/data");
	const usedKiB = Number(String(r.stdout ?? "").trim().split("\n").pop()?.trim().split(/\s+/)[2]);
	if (r.exitCode !== 0 || !Number.isFinite(usedKiB)) throw new AgentError("GUEST_ERROR", "could not read how much of /data is used");
	return usedKiB * 1024;
}

async function runningBuild(deps) {
	return (await inAndroidOk(deps, "getprop ro.build.fingerprint")).stdout.trim();
}

async function buildOutsideQueue(deps) {
	const controller = new AbortController();
	try {
		const r = await within(deps.exec(inAndroid("getprop ro.build.fingerprint", { timeoutS: BUILD_READ_S, maxBytes: 4096 }), { signal: controller.signal }), BUILD_LIMIT_MS, (resolve) => {
			controller.abort();
			resolve({ exitCode: null });
		});
		return r.exitCode === 0 ? String(r.stdout ?? "").trim() : "";
	} catch {
		return "";
	}
}

async function androidInitPid(deps) {
	const controller = new AbortController();
	const r = await within(deps.exec(PRINT_INIT_PID, { signal: controller.signal }), INIT_LOOKUP_LIMIT_MS, (_, reject) => {
		controller.abort();
		reject(new AgentError("TIMEOUT", `Android did not answer within ${INIT_LOOKUP_LIMIT_MS / 1000} s`));
	});
	const pid = String(r.stdout ?? "").trim();
	if (!/^\d+$/.test(pid)) throw new AgentError("NOT_READY", "Android's init is not running yet");
	return pid;
}

async function thaw(deps, initPid) {
	const stillFrozen = (why) => new AgentError("GUEST_ERROR", `could not thaw /data (${why}); Android cannot write to it until you reboot the phone`);
	let r;
	try {
		r = await runNow(deps, THAW, FREEZE_TIMEOUT_S, 4096, initPid);
	} catch (e) {
		throw stillFrozen(e?.message ?? String(e));
	}
	if (r.exitCode !== 0 && !NOT_FROZEN.test(r.stderr)) throw stillFrozen((r.stderr || r.stdout).trim() || `exit ${r.exitCode}`);
}

async function exportFrozen(deps) {
	await deps.exec("command -v fstrim > /dev/null && fstrim /android/data; true").catch(() => {});
	const initPid = await androidInitPid(deps);
	let frozenBySomeoneElse = false;
	try {
		const frozen = await runNow(deps, FREEZE, FREEZE_TIMEOUT_S, 4096, initPid);
		if (frozen.exitCode !== 0) {
			frozenBySomeoneElse = FROZEN_BY_SOMEONE_ELSE.test(frozen.stderr);
			throw new AgentError("GUEST_ERROR", `could not freeze /data: ${(frozen.stderr || frozen.stdout).trim() || `exit ${frozen.exitCode}`}`);
		}
		return await within(Promise.resolve().then(deps.exportData), EXPORT_LIMIT_MS, (_, reject) =>
			reject(new AgentError("GUEST_ERROR", "the disk export did not finish within 300 s")),
		);
	} finally {
		if (!frozenBySomeoneElse) await thaw(deps, initPid);
	}
}

function restoreWarning(deps, meta, build) {
	const notes = [];
	if (meta.dataVersion !== deps.data.version) notes.push(`it was saved from data version ${meta.dataVersion}, this page uses ${deps.data.version}`);
	if (build && meta.build !== build) notes.push(`it was saved on the build ${meta.build}, this phone runs ${build}`);
	return notes.length ? `${notes.join("; ")}. Android updates /data when it boots, as after a system update.` : null;
}

function defineCheckpointTools(registry, deps) {
	const reserved = new Set();
	const NAME_PROP = { type: "string", maxLength: 64 };
	const checkName = (name) => {
		if (!validName(name)) throw new AgentError("BAD_ARGS", "a checkpoint name is 1 to 64 letters, digits, spaces, dots, dashes or underscores, starting with a letter or digit");
	};
	const backendOf = () => {
		const backend = deps.machine().storage;
		if (!backend) throw new AgentError("NOT_READY", "the phone's data disk is not open yet");
		return backend;
	};
	async function freeStoreName(wanted) {
		const taken = new Set(reserved);
		for (;;) {
			const name = freeName(wanted, taken);
			if (!(await deps.store.has(name))) return name;
			taken.add(name);
		}
	}

	registry.define({
		name: "checkpoint_save",
		description:
			'Save a copy of /data (apps, accounts, settings) as a checkpoint: to "browser" (default, listed by checkpoint_list) or "file" (downloaded, nothing kept in the browser). Android keeps running. Returns a jobId.',
		inputSchema: schema({ name: NAME_PROP, to: { type: "string", enum: ["browser", "file"], default: "browser" } }, ["name"]),
		needs: "ready",
		job: true,
		check: ({ name }) => {
			checkName(name);
			if (reserved.has(name)) throw new AgentError("BAD_ARGS", `a checkpoint "${name}" exists or is being saved`);
		},
		handler: async ({ name, to }, { progress }) => {
			reserved.add(name);
			try {
				if (to === "browser") {
					if (await deps.store.has(name)) throw new AgentError("BAD_ARGS", `a checkpoint "${name}" exists`);
					const quota = await deps.quota().catch(() => null);
					const used = await dataUsedBytes(deps);
					if (quota && quota.quota - quota.usage < 2 * used) {
						throw new AgentError("GUEST_ERROR", `this browser has ${quota.quota - quota.usage} bytes free, and the checkpoint needs up to ${2 * used}; save it as a file instead`);
					}
				}
				const build = await runningBuild(deps);
				progress({ step: "exporting" });
				const exported = await deps.queue.run(() => exportFrozen(deps));
				progress({ step: "compressing" });
				const gz = await deps.gzip(exported.parts);
				const created = deps.date();
				const meta = {
					format: FORMAT,
					name,
					created: created.toISOString(),
					dataName: deps.data.name,
					dataVersion: deps.data.version,
					size: exported.size,
					build,
					imageBytes: gz.size,
				};
				const file = new Blob([encodeHeader(meta), gz]);
				if (to === "browser") await deps.store.put(name, file, { untrusted: false });
				else deps.download(file, fileName(name, created));
				return { name, bytes: file.size, to };
			} finally {
				reserved.delete(name);
			}
		},
	});

	registry.define({
		name: "checkpoint_list",
		description: "The checkpoints stored in this browser (name, size, date, Android build, untrusted when restored from a file), newest first, and the browser's storage quota.",
		inputSchema: schema({}),
		needs: "any",
		untrustedContent: true,
		readOnly: true,
		handler: async () => ({ checkpoints: await deps.store.list(), quota: await deps.quota().catch(() => null) }),
	});

	const stored = async (name) => {
		const r = await deps.store.get(name);
		if (!r) throw new AgentError("BAD_ARGS", `no checkpoint "${name}" in this browser; call checkpoint_list`);
		return r;
	};

	registry.define({
		name: "checkpoint_download",
		description: "Download a checkpoint stored in this browser as an .undroid-checkpoint file.",
		inputSchema: schema({ name: NAME_PROP }, ["name"]),
		needs: "unlocked",
		handler: async ({ name }) => {
			const { file } = await stored(name);
			const { meta } = await readHeader(file);
			const downloaded = fileName(name, new Date(meta.created));
			deps.download(file, downloaded);
			return { fileName: downloaded };
		},
	});

	registry.define({
		name: "checkpoint_delete",
		description: "Delete a checkpoint stored in this browser.",
		inputSchema: schema({ name: NAME_PROP }, ["name"]),
		needs: "unlocked",
		destructive: true,
		handler: async ({ name }) => {
			if (!(await deps.store.remove(name))) throw new AgentError("BAD_ARGS", `no checkpoint "${name}" in this browser; call checkpoint_list`);
			return { ok: true };
		},
	});

	registry.define({
		name: "checkpoint_restore",
		description:
			'Replace the phone\'s /data with a checkpoint stored in this browser (name) or an uploaded .undroid-checkpoint file (uploadId), then reload and boot. Needs confirm: "replace". A restored upload is kept in the list, marked untrusted.',
		inputSchema: {
			...schema({ name: NAME_PROP, uploadId: { type: "string", maxLength: 32 }, confirm: { type: "string", maxLength: 16 } }),
			oneOfRequired: [["name", "uploadId"]],
		},
		needs: "unlocked",
		ownsGate: true,
		destructive: true,
		check: ({ confirm, uploadId }) => {
			if (confirm !== "replace") throw new AgentError("NEEDS_CONFIRM", 'checkpoint_restore replaces the phone\'s apps and data; pass confirm: "replace"');
			if (uploadId !== undefined && !deps.uploads.has(uploadId)) throw new AgentError("BAD_ARGS", `no upload "${uploadId}"; call uploads`);
		},
		handler: async ({ name, uploadId }) => {
			const backend = backendOf();
			let meta;
			let chosen = name;
			let untrusted = false;
			let prepareStore;
			let consume = () => {};
			if (uploadId !== undefined) {
				const upload = deps.uploads.get(uploadId);
				if (!upload) throw new AgentError("BAD_ARGS", `no upload "${uploadId}"; call uploads`);
				({ meta } = await validateCheckpoint(upload, deps.data));
				untrusted = true;
				prepareStore = async () => {
					chosen = await freeStoreName(meta.name);
					reserved.add(chosen);
					try {
						await deps.store.put(chosen, upload, { untrusted: true });
					} finally {
						reserved.delete(chosen);
					}
				};
				consume = () => deps.uploads.delete(uploadId);
			} else {
				const first = await stored(name);
				({ meta } = await readHeader(first.file));
				prepareStore = async () => {
					untrusted = (await stored(name)).untrusted;
				};
			}
			let warning;
			const prepare = async () => {
				await prepareStore();
				warning = restoreWarning(deps, meta, deps.readiness.phase === "ready" ? await buildOutsideQueue(deps) : "");
			};
			const r = await restartPage({
				gate: deps.gate,
				sync: deps.sync,
				reload: deps.reload,
				defer: deps.defer,
				needSync: false,
				prepare,
				mark: () => {
					setPending(deps.local, { kind: "restore", backend, name: chosen, untrusted });
					consume();
				},
			});
			return { ...r, name: chosen, ...(warning ? { warning } : {}) };
		},
	});
}

function downloadName(url) {
	const last = url.pathname.split("/").filter(Boolean).pop() ?? "";
	try {
		return decodeURIComponent(last) || "download.apk";
	} catch {
		return last || "download.apk";
	}
}

function httpUrl(text) {
	let url;
	try {
		url = new URL(text);
	} catch {
		throw new AgentError("BAD_ARGS", "url is not a URL");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new AgentError("BAD_ARGS", "url must be http: or https:");
	return url;
}

function download(deps, url) {
	const controller = new AbortController();
	return within(fetchFile(deps, url, controller.signal), DOWNLOAD_LIMIT_MS, (_, reject) => {
		controller.abort();
		reject(new AgentError("GUEST_ERROR", `the download of ${url.href} did not finish within ${DOWNLOAD_LIMIT_MS / 1000} s`));
	});
}

async function fetchFile(deps, url, signal) {
	let res;
	try {
		res = await deps.fetch(url.href, { credentials: "omit", mode: "cors", signal });
	} catch (e) {
		throw new AgentError(
			"GUEST_ERROR",
			`could not download ${url.href}: ${e?.message || e}. The server most likely does not allow CORS requests from this page`,
		);
	}
	if (!res.ok) throw new AgentError("GUEST_ERROR", `could not download ${url.href}: HTTP ${res.status}`);
	return new File([await res.blob()], downloadName(url));
}

function defineInstallTools(registry, deps) {
	registry.define({
		name: "uploads",
		description: "Files staged on the page's #agent-upload input, with the uploadId to pass to install_apk or checkpoint_restore.",
		inputSchema: schema({}),
		needs: "any",
		untrustedContent: true,
		readOnly: true,
		handler: () => [...deps.uploads].map(([uploadId, file]) => ({ uploadId, name: file.name, size: file.size })),
	});

	registry.define({
		name: "install_apk",
		description:
			"Install an arm64 app (.apk, .apkm, .xapk or .apks) from a staged upload (uploadId) or a URL (fetched without cookies; its server must allow CORS). Returns a jobId; the job's result has the installed package.",
		inputSchema: {
			...schema({ uploadId: { type: "string", maxLength: 32 }, url: { type: "string", maxLength: 2048 } }),
			oneOfRequired: [["uploadId", "url"]],
		},
		needs: "ready",
		consequential: true,
		job: true,
		check: ({ uploadId, url }) => {
			if (url !== undefined) httpUrl(url);
			if (uploadId !== undefined && !deps.uploads.has(uploadId)) throw new AgentError("BAD_ARGS", `no upload "${uploadId}"; call uploads`);
		},
		handler: async ({ uploadId, url }) => {
			let file;
			if (uploadId !== undefined) {
				file = deps.uploads.get(uploadId);
				deps.uploads.delete(uploadId);
				if (!file) throw new AgentError("BAD_ARGS", `no upload "${uploadId}"; call uploads`);
			} else {
				file = await download(deps, httpUrl(url));
			}
			const r = await deps.installer.installQueued(file);
			if (!r.ok) throw new AgentError("GUEST_ERROR", r.output);
			return { ok: true, pkg: r.pkg, output: r.output };
		},
	});
}

const CAMERA_SOURCES = ["scene", "webcam", "image"];

function stagedImage(deps, uploadId) {
	const file = deps.uploads.get(uploadId);
	if (!file) throw new AgentError("BAD_ARGS", `no upload "${uploadId}"; call uploads`);
	if (!file.type.startsWith("image/")) throw new AgentError("BAD_ARGS", `upload "${uploadId}" is not an image`);
	return file;
}

function defineCameraTools(registry, deps) {
	registry.define({
		name: "camera_source",
		description:
			"Choose what Android's camera shows: scene (a virtual room), webcam (the browser's camera; the browser may ask for permission) or image (a staged image/* upload, passed as uploadId, or the last one). Returns the camera status: source, state (idle, streaming, asking, denied, unavailable) and the stream's size.",
		inputSchema: schema(
			{ source: { type: "string", enum: CAMERA_SOURCES }, uploadId: { type: "string", maxLength: 32 } },
			["source"],
		),
		needs: "any",
		check: ({ source, uploadId }) => {
			if (uploadId !== undefined) stagedImage(deps, uploadId);
			else if (source === "image" && !deps.cameraImage.has()) {
				throw new AgentError("BAD_ARGS", "no image yet; stage one on #agent-upload and pass its uploadId");
			}
		},
		handler: async ({ source, uploadId }) => {
			if (uploadId !== undefined) {
				const file = stagedImage(deps, uploadId);
				let bitmap;
				try {
					bitmap = await deps.decodeImage(file);
				} catch (e) {
					throw new AgentError("BAD_ARGS", `could not read "${file.name}" as an image: ${e?.message || e}`);
				}
				deps.cameraImage.set(bitmap);
				deps.uploads.delete(uploadId);
			}
			deps.cameraSwitch.pick(source);
			return deps.cameraSwitch.state();
		},
	});
}

async function probeRestart(deps) {
	try {
		const r = await runNow(deps, RESTART_PROBE, 20, 4096);
		const [pid = "", user = ""] = r.stdout.trim().split("|");
		return { pid: pid.trim(), ready: user.trim() === "ready" };
	} catch {
		return { pid: "", ready: false };
	}
}

const NO_GUEST_SHELL = new Set(["NOT_READY", "ECONNABORTED"]);

function defineLifecycleTools(registry, deps) {
	let restarting = false;

	const pageRestart = (o) =>
		restartPage({ gate: deps.gate, sync: deps.sync, reload: deps.reload, defer: deps.defer, ...o });

	const syncGuest = async () => {
		try {
			return (await deps.exec("sync")).exitCode === 0;
		} catch (e) {
			if (NO_GUEST_SHELL.has(e?.code)) return true;
			throw e;
		}
	};

	registry.define({
		name: "restart_android",
		description:
			"Restart Android's framework (zygote and system_server) without rebooting the kernel. Returns a jobId; the job ends when Android is ready again, with a new boot id. Wait with job.",
		inputSchema: schema({}),
		needs: "kernel",
		consequential: true,
		job: true,
		check: () => {
			if (restarting || deps.readiness.phase === "restarting") throw new AgentError("BUSY", "Android is already restarting");
			if (deps.readiness.phase !== "ready") throw new AgentError("NOT_READY", "Android has not finished booting yet");
		},
		handler: async (_, { progress }) => {
			restarting = true;
			try {
				const before = (await inAndroidOk(deps, "pidof system_server")).stdout.trim();
				await inAndroidOk(deps, "setprop ctl.restart zygote");
				const id = deps.readiness.restart();
				deps.ui.restarting("Restarting Android…");
				const started = deps.now();
				for (;;) {
					progress({ phase: "restarting", seconds: Math.round((deps.now() - started) / 1000) });
					await deps.sleep(RESTART_POLL_MS);
					const p = await probeRestart(deps);
					if (p.pid && p.pid !== before && p.ready) break;
					if (deps.now() - started >= RESTART_LIMIT_MS) {
						const message = "Android did not come back within 300 s after a restart";
						deps.readiness.set("error", message);
						deps.ui.say(message, true);
						throw new AgentError("TIMEOUT", message);
					}
				}
				deps.readiness.markReady(id);
				deps.ui.ready();
				return statusOf(deps);
			} finally {
				restarting = false;
			}
		},
	});

	registry.define({
		name: "reboot",
		description:
			"Write the disks and reload the page, which boots Android again with its data kept. Resolves before the reload; call status once the page is back.",
		inputSchema: schema({}),
		needs: "unlocked",
		consequential: true,
		ownsGate: true,
		handler: () => pageRestart({ needSync: true, syncGuest }),
	});

	registry.define({
		name: "factory_reset",
		description:
			'Erase the phone\'s apps, accounts and data, then reload and boot from a fresh copy. Checkpoints stored in this browser are kept. Needs confirm: "erase".',
		inputSchema: schema({ confirm: { type: "string", maxLength: 16 } }),
		needs: "unlocked",
		ownsGate: true,
		destructive: true,
		check: ({ confirm }) => {
			if (confirm !== "erase") throw new AgentError("NEEDS_CONFIRM", 'factory_reset erases the phone; pass confirm: "erase"');
		},
		handler: () => {
			const backend = deps.machine().storage;
			if (!backend) throw new AgentError("NOT_READY", "the phone's data disk is not open yet");
			return pageRestart({ needSync: false, mark: () => setPending(deps.local, { kind: "reset", backend }) });
		},
	});
}
