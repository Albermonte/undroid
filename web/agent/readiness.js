// SPDX-License-Identifier: MIT

import { AgentError } from "./core.js";

const FINAL = new Set(["idle", "locked"]);
const STOPPED = new Set(["error", "locked", "idle"]);

export function createReadiness({ now = () => performance.now(), newId = () => crypto.randomUUID().slice(0, 8) } = {}) {
	let phase = "loading";
	let bootId = null;
	let bootSecs = null;
	let lastError = null;
	let startedAt = 0;
	const listeners = new Set();

	const newBoot = () => {
		bootId = newId();
		bootSecs = null;
		startedAt = now();
	};

	const readiness = {
		get phase() {
			return phase;
		},
		get bootId() {
			return bootId;
		},
		get bootSecs() {
			return bootSecs;
		},
		get lastError() {
			return lastError;
		},
		set(next, error = undefined) {
			if (FINAL.has(phase)) return;
			if (next === "kernel") newBoot();
			if (next === "error") lastError = error ?? null;
			phase = next;
			emit();
		},
		markReady(id) {
			if (id !== bootId || (phase !== "booting" && phase !== "restarting")) return;
			phase = "ready";
			bootSecs = Math.round((now() - startedAt) / 100) / 10;
			emit();
		},
		restart() {
			if (FINAL.has(phase)) return bootId;
			newBoot();
			phase = "restarting";
			emit();
			return bootId;
		},
		isCurrent(id) {
			return id === bootId;
		},
		whenReady(timeoutMs) {
			if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
				throw new AgentError("BAD_ARGS", "the wait must be a finite number of milliseconds");
			}
			return new Promise((resolve) => {
				const finish = (value) => {
					clearTimeout(timer);
					off();
					resolve(value);
				};
				const settle = () => {
					if (phase === "ready") finish(true);
					else if (STOPPED.has(phase)) finish(false);
				};
				const timer = setTimeout(() => finish(false), timeoutMs);
				const off = readiness.onChange(settle);
				settle();
			});
		},
		untilReady() {
			return /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
				const settle = () => {
					if (phase === "ready") {
						off();
						resolve();
					} else if (STOPPED.has(phase)) {
						off();
						reject(new AgentError("NOT_READY", `Android stopped before it was ready (${phase})`));
					}
				};
				const off = readiness.onChange(settle);
				settle();
			}));
		},
		onChange(cb) {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
	};

	function emit() {
		for (const cb of [...listeners]) cb(readiness);
	}

	return readiness;
}
