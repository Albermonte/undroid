// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reuseGlHandles } from "../../scripts/gl-handles.mjs";

const virgl = readFileSync(new URL("../../node_modules/unkernel/dist/virgl.mjs", import.meta.url), "utf8");

/** The renderer's own numbering, with its tables. */
function handles(code) {
	const getNewId = /getNewId:(table=>\{.*?return ret\})/.exec(code)[1];
	const GL = { counter: 1, syncs: [], buffers: [], programs: [], shaders: [] };
	const next = new Function("GL", `return ${getNewId}`)(GL);
	const create = (table) => {
		const id = next(table);
		assert.ok(!table[id], `${id} is still in use`);
		table[id] = { id };
		return id;
	};
	return { GL, create };
}

test("fences of a long session do not grow the tables", () => {
	const { GL, create } = handles(reuseGlHandles(virgl));
	const kept = [create(GL.buffers), create(GL.syncs)];
	for (let frame = 0; frame < 10_000; frame++) {
		const fences = [create(GL.syncs), create(GL.syncs)];
		for (const id of fences) GL.syncs[id] = null;
		if (frame % 100 === 0) GL.buffers[create(GL.buffers)] = null;
	}
	assert.ok(GL.syncs.length < 10, `${GL.syncs.length} fence slots`);
	assert.ok(GL.buffers.length < 10, `${GL.buffers.length} buffer slots`);
	assert.ok(GL.buffers[kept[0]] && GL.syncs[kept[1]]);
});

test("a deleted program's number is not used again", () => {
	const { GL, create } = handles(reuseGlHandles(virgl));
	for (const table of [GL.programs, GL.shaders]) {
		const id = create(table);
		table[id] = null;
		assert.ok(create(table) > id);
	}
});

test("a renderer that numbers its objects in another way stops the build", () => {
	const changedBody = virgl.replace("var ret=GL.counter++;", "var ret=++GL.counter;");
	assert.notEqual(changedBody, virgl);
	for (const code of ["getNewId:(table)=>1", changedBody]) {
		assert.throws(() => reuseGlHandles(code), /check scripts\/gl-handles\.mjs/);
	}
});
