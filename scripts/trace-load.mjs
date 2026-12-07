// SPDX-License-Identifier: MIT
// Main-thread long tasks during a page load, from a Chromium trace.
//   node scripts/trace-load.mjs <url> [--runs N] [--cpu RATE] [--reduced-motion] [--chrome] [--block SUBSTRING]... [--style CSS] [--init JS]
import { chromium } from "@playwright/test";
import { parseArgs } from "node:util";

const usage = "usage: node scripts/trace-load.mjs <url> [--runs N] [--cpu RATE] [--reduced-motion] [--chrome] [--block SUBSTRING]... [--style CSS] [--init JS]";
const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		runs: { type: "string", default: "3" },
		cpu: { type: "string", default: "1" },
		"reduced-motion": { type: "boolean", default: false },
		chrome: { type: "boolean", default: false },
		block: { type: "string", multiple: true, default: [] },
		style: { type: "string", default: "" },
		init: { type: "string", default: "" },
	},
});
const url = positionals[0];
if (!url) {
	console.error(usage);
	process.exit(2);
}
const runs = Number(values.runs);
const cpu = Number(values.cpu);
const categories = [
	"devtools.timeline",
	"disabled-by-default-devtools.timeline",
	"toplevel",
	"v8.execute",
	"v8",
	"loading",
	"blink.user_timing",
	"disabled-by-default-v8.compile",
	"disabled-by-default-v8.gc",
	"v8.wasm",
];
const LONG_US = 50_000;
const taskEvents = new Set(["RunTask", "ThreadControllerImpl::RunTask"]);
const scriptEvents = new Set(["FunctionCall", "EvaluateScript", "v8.evaluateModule"]);
const ms = (us) => Math.round(us / 1000);

function completeEvents(events) {
	const out = [];
	const open = new Map();
	for (const e of events) {
		if (e.ph === "X") out.push(e);
		else if (e.ph === "B") {
			const key = `${e.pid}:${e.tid}`;
			if (!open.has(key)) open.set(key, []);
			open.get(key).push(e);
		} else if (e.ph === "E") {
			const begin = open.get(`${e.pid}:${e.tid}`)?.pop();
			if (begin) out.push({ ...begin, ph: "X", dur: e.ts - begin.ts, args: { ...begin.args, ...e.args } });
		}
	}
	return out;
}

function scriptUrl(e) {
	const a = e.args ?? {};
	return a.data?.url || a.data?.scriptName || a.fileName || a.data?.fileName || "";
}

function breakdown(task, threadEvents) {
	const end = task.ts + task.dur;
	const inside = threadEvents
		.filter((e) => e !== task && e.ts >= task.ts && e.ts < end)
		.sort((a, b) => a.ts - b.ts || b.dur - a.dur);
	const root = { name: "(task)", end, self: task.dur };
	const nodes = [root];
	const stack = [root];
	const urls = new Map();
	for (const e of inside) {
		while (stack.length > 1 && stack.at(-1).end <= e.ts) stack.pop();
		stack.at(-1).self -= e.dur;
		const node = { name: e.name, end: e.ts + e.dur, self: e.dur };
		nodes.push(node);
		stack.push(node);
		const src = (scriptEvents.has(e.name) || e.name.startsWith("v8.compile")) && scriptUrl(e);
		if (src) urls.set(src, Math.max(urls.get(src) ?? 0, e.dur));
	}
	const byName = new Map();
	for (const n of nodes) byName.set(n.name, (byName.get(n.name) ?? 0) + Math.max(0, n.self));
	const top = [...byName].sort((a, b) => b[1] - a[1]).slice(0, 4);
	const scripts = [...urls].sort((a, b) => b[1] - a[1]).slice(0, 3);
	return { top, scripts };
}

function analyze(trace) {
	const all = Array.isArray(trace) ? trace : trace.traceEvents;
	const events = completeEvents(all);
	const nav = all
		.filter((e) => e.name === "navigationStart" && e.args?.data?.isLoadingMainFrame && /^https?:/.test(e.args.data.documentLoaderURL ?? ""))
		.sort((a, b) => a.ts - b.ts)[0];
	if (!nav) throw new Error("no main-frame navigationStart in the trace");
	const fcpEvent = all
		.filter((e) => e.name === "firstContentfulPaint" && e.pid === nav.pid && e.ts >= nav.ts)
		.sort((a, b) => a.ts - b.ts)[0];
	const fcp = fcpEvent ? fcpEvent.ts - nav.ts : NaN;
	const thread = events.filter((e) => e.pid === nav.pid && e.tid === nav.tid && e.ts >= nav.ts);
	const tasks = [];
	for (const e of thread.filter((t) => taskEvents.has(t.name) && t.dur >= LONG_US).sort((a, b) => a.ts - b.ts || b.dur - a.dur)) {
		const last = tasks.at(-1);
		if (!last || e.ts >= last.ts + last.dur) tasks.push(e);
	}
	const long = tasks.map((t) => ({ start: t.ts - nav.ts, dur: t.dur, ...breakdown(t, thread) }));
	const tbt = long.filter((t) => t.start >= fcp).reduce((sum, t) => sum + t.dur - LONG_US, 0);
	return { fcp, tbt, long };
}

async function traceOnce() {
	const browser = await chromium.launch({
		...(values.chrome ? { channel: "chrome" } : {}),
		args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"],
	});
	try {
		const context = await browser.newContext({
			viewport: { width: 1350, height: 940 },
			deviceScaleFactor: 1,
			reducedMotion: values["reduced-motion"] ? "reduce" : "no-preference",
		});
		const page = await context.newPage();
		if (cpu > 1) {
			const cdp = await context.newCDPSession(page);
			await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
		}
		if (values.init) await page.addInitScript(values.init);
		for (const part of values.block) await page.route((u) => u.href.includes(part), (route) => route.abort());
		if (values.style)
			await page.route(url, async (route) => {
				const response = await route.fetch();
				const body = (await response.text()).replace("</head>", `<style>${values.style}</style></head>`);
				await route.fulfill({ response, body });
			});
		await browser.startTracing(page, { categories });
		await page.goto(url, { waitUntil: "load", timeout: 120_000 });
		await page.waitForTimeout(6000);
		const buffer = await browser.stopTracing();
		const stage = {
			text: ((await page.locator("#boot-stage").textContent()) ?? "").trim(),
			error: await page.locator("#error").isVisible(),
		};
		return { ...analyze(JSON.parse(buffer.toString("utf8"))), stage };
	} finally {
		await browser.close();
	}
}

const median = (xs) => {
	const s = [...xs].sort((a, b) => a - b);
	return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

const results = [];
for (let i = 1; i <= runs; i++) {
	const r = await traceOnce();
	results.push(r);
	console.log(`run ${i}: approxTBT=${ms(r.tbt)} longTasks=${r.long.length} fcp=${ms(r.fcp)} stage="${r.stage.text}"${r.stage.error ? " ERROR-SCREEN" : ""}`);
	for (const t of r.long) {
		const top = t.top.map(([name, us]) => `${name} ${ms(us)}`).join(", ");
		const scripts = t.scripts.map(([src, us]) => `${src.replace(/^https?:\/\/[^/]+/, "")} ${ms(us)}`).join(", ");
		console.log(`  t=${ms(t.start)}ms dur=${ms(t.dur)}ms  ${top}${scripts ? `  js: ${scripts}` : ""}`);
	}
}
console.log(
	`median: approxTBT=${ms(median(results.map((r) => r.tbt)))} longTasks=${median(results.map((r) => r.long.length))} fcp=${ms(median(results.map((r) => r.fcp)))}`,
);
