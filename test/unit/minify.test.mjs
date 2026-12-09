import { test } from "node:test";
import assert from "node:assert/strict";
import { minifyModule } from "../../scripts/minify.mjs";

const WORKER = "/*unkernel-worker:web*/function e(e){if(!(e.byteOffset&3))return!1;return!0}";
const input = `// SPDX-License-Identifier: MIT
// What this module does, at length, for the people who read it.
import { helper } from "./helper.js";

function inlineWorkerUrl(source) {
	return URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
}

export class LongDescriptiveName {
	startTheWorker() {
		return new Worker(inlineWorkerUrl(${JSON.stringify(WORKER)}));
	}

	describeEverything(someArgument, anotherArgument) {
		const combinedDescription = helper(someArgument) + " and " + helper(anotherArgument);
		return combinedDescription.trim();
	}
}
`;

test("the output is smaller and points at its map by file name", async () => {
	const { code } = await minifyModule(input, "sdk/_chunks/core.mjs");
	assert.ok(code.length < input.length, `${code.length} >= ${input.length}`);
	assert.ok(code.endsWith("\n//# sourceMappingURL=core.mjs.map\n"), code.slice(-60));
});

test("the map holds the original source", async () => {
	const { map } = await minifyModule(input, "sdk/_chunks/core.mjs");
	const parsed = JSON.parse(map);
	assert.deepEqual(parsed.sources, ["core.mjs"]);
	assert.equal(parsed.sourcesContent[0], input);
});

test("worker code kept as a string is unchanged", async () => {
	const { code } = await minifyModule(input, "a.mjs");
	assert.ok(code.includes(WORKER));
});

test("the license line and class names survive", async () => {
	const { code } = await minifyModule(input, "a.mjs");
	assert.ok(code.startsWith("// SPDX-License-Identifier: MIT\n"), code.slice(0, 60));
	assert.ok(code.includes('"LongDescriptiveName"'), "keepNames keeps the class name");
});
