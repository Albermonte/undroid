// SPDX-License-Identifier: MIT
const HEAD = "getNewId:table=>{";
const BODY = "var ret=GL.counter++;for(var i=table.length;i<ret;i++)table[i]=null;return ret}";
// virgl.mjs is GPL-2.0-or-later: a changed copy says so, with the date
const CHANGED = "// Changed by Undroid on 2026-12-30: getNewId reuses the numbers of deleted GL objects (scripts/gl-handles.mjs)\n";

/**
 * Makes unkernel's GL renderer (virgl.mjs) reuse the numbers of deleted
 * objects. As shipped, one counter numbers them all and never goes back, and
 * every table is filled up to it, so the fences of each frame grow the page's
 * memory for as long as Android draws. Programs and shaders keep the counter:
 * GL still holds the number of a deleted one that is in use.
 * @param {string} code
 */
export function reuseGlHandles(code) {
	const parts = code.split(HEAD + BODY);
	if (parts.length !== 2) throw new Error("virgl.mjs numbers its GL objects in another way: check scripts/gl-handles.mjs");
	return CHANGED + parts.join(`${HEAD}if(table!==GL.programs&&table!==GL.shaders){const free=table.indexOf(null,1);if(free>0)return free}${BODY}`);
}
