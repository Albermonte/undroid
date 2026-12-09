// SPDX-License-Identifier: MIT

export const ENABLED_KEY = "undroid:agent-tools";

export function agentToolsEnabled(storage, phoneMode) {
	if (phoneMode) return false;
	try {
		return storage?.getItem(ENABLED_KEY) !== "off";
	} catch {
		return true;
	}
}

const LOGGED_ARGS = 200;

export function callSummary(name, args) {
	const shown = typeof args?.text === "string" ? { ...args, text: `(${args.text.length} characters)` } : args;
	return `${name} ${JSON.stringify(shown).slice(0, LOGGED_ARGS)}`;
}

export function exposeWindow(target, registry, version) {
	const api = {};
	for (const { name } of registry.list()) api[name] = (args) => registry.call(name, args);
	Object.assign(api, {
		version,
		help: () => registry.list(),
		call: (name, args) => registry.call(name, args),
		job: (args) => registry.call("job", args),
	});
	target.undroid = api;
}

const failure = (e) => ({ error: { code: e?.code ?? "GUEST_ERROR", message: e?.message ?? String(e) } });

function webMcpContext(doc, nav) {
	try {
		const modelContext = doc?.modelContext ?? nav?.modelContext;
		return typeof modelContext?.registerTool === "function" ? modelContext : null;
	} catch {
		return null;
	}
}

export function webMcpAvailable(doc, nav) {
	return webMcpContext(doc, nav) !== null;
}

export async function registerWebMcp(doc, nav, registry, signal) {
	const modelContext = webMcpContext(doc, nav);
	if (!modelContext) return 0;
	let registered = 0;
	for (const tool of registry.list()) {
		if (signal.aborted) break;
		try {
			await modelContext.registerTool(
				{
					name: tool.name,
					description: tool.description,
					inputSchema: tool.inputSchema,
					annotations: {
						readOnlyHint: !!tool.readOnly,
						consequentialHint: !!(tool.destructive || tool.consequential),
						untrustedContentHint: !!tool.untrustedContent,
					},
					execute: async (args) => JSON.stringify(await registry.call(tool.name, args, { via: "webmcp" }).catch(failure)),
				},
				{ signal },
			);
			registered++;
		} catch {}
	}
	return registered;
}
