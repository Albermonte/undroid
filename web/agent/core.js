// SPDX-License-Identifier: MIT

export const CODES = Object.freeze([
	"NOT_READY",
	"LOCKED",
	"BUSY",
	"TIMEOUT",
	"BAD_ARGS",
	"GUEST_ERROR",
	"DISABLED",
	"NEEDS_CONFIRM",
]);

export class AgentError extends Error {
	constructor(code, message) {
		super(`${code}: ${message}`);
		this.name = "AgentError";
		this.code = code;
	}
}

const knownCode = (e) => {
	try {
		const code = e?.code;
		return CODES.includes(code) ? code : "GUEST_ERROR";
	} catch {
		return "GUEST_ERROR";
	}
};
const asAgentError = (e) => (e instanceof AgentError ? e : new AgentError("GUEST_ERROR", e?.message ?? String(e)));
const badArgs = (message) => new AgentError("BAD_ARGS", message);
const restarting = () => new AgentError("BUSY", "the phone is restarting");

const TYPES = {
	string: ["a string", (v) => typeof v === "string"],
	integer: ["an integer", (v) => Number.isInteger(v)],
	number: ["a number", (v) => typeof v === "number" && Number.isFinite(v)],
	boolean: ["true or false", (v) => typeof v === "boolean"],
};

function checkValue(key, rule, value) {
	const [phrase, matches] = TYPES[rule.type];
	if (!matches(value)) throw badArgs(`"${key}" must be ${phrase}`);
	if (rule.enum && !rule.enum.includes(value)) throw badArgs(`"${key}" must be one of: ${rule.enum.join(", ")}`);
	if (rule.minimum !== undefined && value < rule.minimum) throw badArgs(`"${key}" must be at least ${rule.minimum}`);
	if (rule.maximum !== undefined && value > rule.maximum) throw badArgs(`"${key}" must be at most ${rule.maximum}`);
	if (rule.maxLength !== undefined && value.length > rule.maxLength) {
		throw badArgs(`"${key}" must be at most ${rule.maxLength} characters`);
	}
}

export function validateArgs(schema, args = {}) {
	if (args === null || typeof args !== "object" || Array.isArray(args)) throw badArgs("arguments must be an object");
	const properties = schema.properties ?? {};
	const out = {};
	for (const [key, value] of Object.entries(args)) {
		if (value === undefined) continue;
		if (!Object.hasOwn(properties, key)) throw badArgs(`unknown property "${key}"`);
		checkValue(key, properties[key], value);
		out[key] = value;
	}
	for (const group of schema.oneOfRequired ?? []) {
		if (group.filter((key) => key in out).length !== 1) {
			throw badArgs(`give exactly one of: ${group.map((key) => `"${key}"`).join(", ")}`);
		}
	}
	for (const [key, rule] of Object.entries(properties)) {
		if (!(key in out) && "default" in rule) out[key] = rule.default;
	}
	for (const key of schema.required ?? []) {
		if (!(key in out)) throw badArgs(`"${key}" is required`);
	}
	return out;
}

export function createQueue() {
	let tail = Promise.resolve();
	let length = 0;
	return {
		run(fn) {
			length++;
			const result = tail.then(() => fn());
			const finished = () => {
				length--;
			};
			tail = result.then(finished, finished);
			return result;
		},
		get length() {
			return length;
		},
	};
}

const MAX_WAIT_S = 25;

function settle(fn) {
	try {
		return Promise.resolve(fn());
	} catch (e) {
		return Promise.reject(e);
	}
}

export function createJobs() {
	const jobs = new Map();
	let counter = 0;

	const view = (job) => ({
		jobId: job.jobId,
		name: job.name,
		state: job.state,
		...(job.progress !== undefined && { progress: job.progress }),
		...(job.state === "done" && { result: job.result }),
		...(job.error && { error: job.error }),
	});

	return {
		start(name, fn) {
			const job = { jobId: `j${++counter}`, name, state: "running", progress: undefined, result: undefined, error: undefined };
			jobs.set(job.jobId, job);
			job.settled = settle(() =>
				fn((p) => {
					job.progress = p;
				}),
			).then(
				(result) => {
					job.state = "done";
					job.result = result;
				},
				(e) => {
					const err = asAgentError(e);
					job.state = "failed";
					job.error = { code: err.code, message: err.message };
				},
			);
			return { jobId: job.jobId };
		},
		async wait(jobId, waitS = 0) {
			const job = jobs.get(jobId);
			if (!job) throw badArgs(`no job "${jobId}"`);
			const ms = Math.min(Math.max(waitS, 0), MAX_WAIT_S) * 1000;
			if (job.state === "running" && ms > 0) {
				let timer;
				await Promise.race([job.settled, new Promise((r) => (timer = setTimeout(r, ms)))]);
				clearTimeout(timer);
			}
			return view(job);
		},
	};
}

export function createGate({ maxWaitMs = 15000, onWait = undefined } = {}) {
	const running = new Set();
	let closed = false;
	return {
		admit(fn) {
			if (closed) return Promise.reject(restarting());
			const work = settle(fn);
			running.add(work);
			const finished = () => running.delete(work);
			work.then(finished, finished);
			return work;
		},
		async close() {
			if (closed) throw restarting();
			closed = true;
			if (running.size === 0) return { drained: true, running: 0 };
			onWait?.(running.size);
			let timer;
			const drained = await Promise.race([
				Promise.allSettled([...running]).then(() => true),
				new Promise((r) => (timer = setTimeout(() => r(false), maxWaitMs))),
			]);
			clearTimeout(timer);
			return { drained, running: drained ? 0 : running.size };
		},
		open() {
			closed = false;
		},
		get closed() {
			return closed;
		},
		get running() {
			return running.size;
		},
	};
}

const RUNS_IN = {
	unlocked: ["kernel", "booting", "ready", "restarting", "error"],
	kernel: ["kernel", "booting", "ready", "restarting"],
	ready: ["ready"],
};

function publicSchema(schema) {
	const out = { ...schema };
	delete out.oneOfRequired;
	return out;
}

export function createRegistry({ jobs, gate, isEnabled, phase, holdsLock, onCall = undefined, onReject = undefined }) {
	const tools = new Map();
	let owner = null;

	function phaseCode(needs) {
		if (needs === "any") return null;
		const now = phase();
		if (now === "locked") return "LOCKED";
		if (needs === "unlocked" && !holdsLock()) return "NOT_READY";
		return RUNS_IN[needs].includes(now) ? null : "NOT_READY";
	}

	function phaseError(code, name) {
		if (code === "LOCKED") return new AgentError(code, "another tab runs this phone; use that tab or close it");
		return new AgentError(code, `"${name}" cannot run while the phone is ${phase()}; call status or wait_ready`);
	}

	function admit(name, args, fromPage) {
		const tool = tools.get(name);
		if (!tool) throw badArgs(`unknown tool "${name}"`);
		if (!fromPage && !isEnabled()) throw new AgentError("DISABLED", "agent tools are turned off on this page");
		const valid = validateArgs(tool.inputSchema, args);
		const code = phaseCode(tool.needs);
		if (code) throw phaseError(code, name);
		tool.check?.(valid);
		const admitted = tool.needs !== "any" && !tool.ownsGate;
		if (admitted && gate.closed) throw restarting();
		if (tool.ownsGate && (gate.closed || owner)) throw restarting();
		return { tool, valid, admitted };
	}

	async function call(name, args = {}, { fromPage = false, via = fromPage ? "page" : "window" } = {}) {
		let admission;
		try {
			admission = admit(name, args, fromPage);
		} catch (e) {
			onReject?.({ name: tools.has(name) ? name : null, via, code: knownCode(e) });
			throw e;
		}
		const { tool, valid, admitted } = admission;
		const ended = onCall?.({ name, args: valid });
		if (tool.ownsGate) owner = name;

		const invoke = async (progress) => {
			let outcome = { via };
			try {
				const result = await tool.handler(valid, { progress });
				outcome = { via, result };
				return result;
			} catch (e) {
				const error = asAgentError(e);
				outcome = { via, error };
				throw error;
			} finally {
				if (tool.ownsGate) owner = null;
				if (typeof ended === "function") ended(outcome);
			}
		};
		const run = (progress) => (admitted ? gate.admit(() => invoke(progress)) : invoke(progress));
		if (tool.job) return jobs.start(name, run);
		return run(() => {});
	}

	return {
		define(tool) {
			tools.set(tool.name, tool);
		},
		list() {
			return [...tools.values()].map((t) => ({
				name: t.name,
				description: t.description,
				inputSchema: publicSchema(t.inputSchema),
				needs: t.needs,
				destructive: !!t.destructive,
				readOnly: !!t.readOnly,
				consequential: !!t.consequential,
				untrustedContent: !!t.untrustedContent,
			}));
		},
		allowed(name) {
			const tool = tools.get(name);
			return tool ? phaseCode(tool.needs) : "BAD_ARGS";
		},
		call,
	};
}
