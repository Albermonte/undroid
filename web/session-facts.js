// SPDX-License-Identifier: MIT

const GPU_FAMILIES = [
	{ family: "software", pattern: /swiftshader|llvmpipe|softpipe|basic render|software/i },
	{ family: "apple", pattern: /apple/i },
	{ family: "nvidia", pattern: /nvidia|geforce|quadro/i },
	{ family: "amd", pattern: /\bamd\b|radeon/i },
	{ family: "intel", pattern: /intel/i },
	{ family: "qualcomm", pattern: /qualcomm|adreno/i },
	{ family: "arm", pattern: /\bmali\b|mali-/i },
	{ family: "powervr", pattern: /powervr|imagination/i },
];
const MASKED_RENDERER = /^webkit webgl$/i;

export function gpuClass(renderer) {
	if (!renderer || MASKED_RENDERER.test(renderer)) return "unknown";
	return GPU_FAMILIES.find(({ pattern }) => pattern.test(renderer))?.family ?? "other";
}

export function webglRenderer(gl) {
	if (!gl) return "";
	const plain = String(gl.getParameter(gl.RENDERER) ?? "");
	if (!MASKED_RENDERER.test(plain)) return plain;
	const debug = gl.getExtension("WEBGL_debug_renderer_info");
	return debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) ?? plain) : plain;
}

export function probeGpuClass(gl) {
	try {
		return gpuClass(webglRenderer(gl));
	} catch {
		return "unknown";
	} finally {
		try {
			gl?.getExtension("WEBGL_lose_context")?.loseContext();
		} catch {}
	}
}

export function within(ms, work, fallback) {
	let timer;
	const late = new Promise((resolve) => (timer = setTimeout(resolve, ms, fallback)));
	return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export async function sendWithin({ work, ms, fallback, send, onLeave }) {
	let sent = false;
	const once = (value, leaving) => {
		if (sent) return;
		sent = true;
		send(value, leaving);
	};
	const stop = onLeave(() => once(fallback, true));
	try {
		once(await within(ms, work, fallback), false);
	} finally {
		stop();
	}
}

export function callOutcome({ result = undefined, error = undefined }) {
	if (error) return { outcome: "failed", code: error.code ?? null };
	return { outcome: result?.ok === false ? "failed" : "ok", code: null };
}

const BOOT_STEPS = ["page", "images", "storage", "kernel", "booting", "ready"];
const seconds = (ms) => Math.round(ms / 100) / 10;

export function createPhaseClock(now) {
	const at = new Map([["page", 0]]);
	const between = (from, to) => (at.has(from) && at.has(to) ? seconds(at.get(to) - at.get(from)) : null);
	return {
		mark(step) {
			if (BOOT_STEPS.includes(step) && !at.has(step)) at.set(step, now());
		},
		durations() {
			const out = {};
			for (let i = 1; i < BOOT_STEPS.length; i++) out[`${BOOT_STEPS[i - 1]}_to_${BOOT_STEPS[i]}_s`] = between(BOOT_STEPS[i - 1], BOOT_STEPS[i]);
			return { ...out, page_to_ready_s: between("page", "ready") };
		},
	};
}

const RELAY_CONNECTED = /^\[net\] wisp connected: .* \(handshake (\d+) ms/;
const RELAY_CLOSED = /^\[net\] wisp connection closed/;
const RELAY_UNAVAILABLE = /^\[net\] wisp servers? .* unavailable/;

export function createRelayWatch() {
	const state = { relay_connected: false, relay_handshake_ms: null, relay_disconnects: 0, relay_unavailable: false };
	return {
		line(text) {
			const connected = RELAY_CONNECTED.exec(text);
			if (connected) {
				state.relay_connected = true;
				state.relay_unavailable = false;
				state.relay_handshake_ms ??= Number(connected[1]);
				return "connected";
			}
			if (RELAY_CLOSED.test(text)) {
				state.relay_connected = false;
				state.relay_disconnects++;
				return "closed";
			}
			if (RELAY_UNAVAILABLE.test(text)) {
				state.relay_connected = false;
				state.relay_unavailable = true;
				return "unavailable";
			}
			return null;
		},
		state: () => ({ ...state }),
	};
}

const mib = (bytes) => Math.round((bytes || 0) / 104857.6) / 10;

export function healthProps(stats, wayland) {
	const jit = stats?.jit;
	const block = stats?.block;
	return {
		jit_compiled: jit?.compiled ?? null,
		jit_refused: jit?.refused ?? null,
		jit_gc_nudges: jit?.gcNudges ?? null,
		jit_compile_ms: jit ? Math.round(jit.compileMs || 0) : null,
		disk_read_mb: block ? mib(block.bytesRead) : null,
		disk_write_mb: block ? mib(block.bytesWritten) : null,
		wayland_commits: wayland?.commits ?? null,
	};
}

export function createToolTally() {
	let rows = new Map();
	return {
		record({ tool, via, outcome, code = null, ms = null }) {
			const key = JSON.stringify([tool, via, outcome, code]);
			const row = rows.get(key) ?? { tool, via, outcome, error_code: code, calls: 0, timed: 0, totalMs: 0, maxMs: 0 };
			row.calls++;
			if (ms !== null) {
				row.timed++;
				row.totalMs += ms;
				row.maxMs = Math.max(row.maxMs, ms);
			}
			rows.set(key, row);
		},
		flush() {
			const out = [...rows.values()].map(({ timed, totalMs, maxMs, ...row }) => ({
				...row,
				avg_duration_s: timed ? seconds(totalMs / timed) : null,
				max_duration_s: timed ? seconds(maxMs) : null,
			}));
			rows = new Map();
			return out;
		},
	};
}

const PIECE_CACHE_PREFIX = "img-pieces-";

export async function cachedPieces(getCaches) {
	try {
		const storage = getCaches();
		if (!storage) return null;
		const pieces = new Map();
		for (const name of await storage.keys()) {
			if (!name.startsWith(PIECE_CACHE_PREFIX)) continue;
			pieces.set(name, new Set((await (await storage.open(name)).keys()).map((request) => request.url)));
		}
		return pieces;
	} catch {
		return null;
	}
}

export function beforeCutoff(work) {
	let late = false;
	return {
		result: work.then((value) => (late ? null : value)),
		cutoff() {
			late = true;
		},
	};
}

const UNKNOWN_CACHE = { image_mb_cached_at_start: null, image_mb_added_to_cache: null, cold_cache: null };

export function imageCacheProps(before, after, bootImages) {
	if (!before || !after) return UNKNOWN_CACHE;
	const copies = new Map(bootImages.map((base) => [base, new Set()]));
	let reused = 0;
	let added = 0;
	for (const [name, urls] of after) {
		for (const url of urls) {
			const base = bootImages.find((b) => url.startsWith(b));
			if (!base) continue;
			copies.get(base).add(`${name} ${url.slice(base.length).split("/")[0]}`);
			if (before.get(name)?.has(url)) reused++;
			else added++;
		}
	}
	if ([...copies.values()].some((c) => c.size > 1)) return UNKNOWN_CACHE;
	return { image_mb_cached_at_start: reused, image_mb_added_to_cache: added, cold_cache: reused === 0 };
}

export function createTracker({ client, context }) {
	const safely = (send) => {
		try {
			const posthog = client();
			if (posthog) send(posthog);
		} catch {}
	};
	return {
		capture(event, properties = {}, options = undefined) {
			safely((posthog) => posthog.capture(event, { ...context(), ...properties }, options));
		},
		register(properties) {
			safely((posthog) => posthog.register(properties));
		},
		log(level, body, attributes = {}) {
			safely((posthog) => posthog.logger?.[level]?.(body, { ...context(), ...attributes }));
		},
	};
}
