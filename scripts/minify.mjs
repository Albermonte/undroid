// SPDX-License-Identifier: MIT
import { basename } from "node:path";
import { transform } from "esbuild";

const LICENSE_LINE = /^\/\/ SPDX-License-Identifier: [^\n]+/;

/**
 * Minifies one ES module and gives its source map. The code ends with a
 * sourceMappingURL to `<file name>.map`, next to it.
 * @param {string} code
 * @param {string} name the module's path in the site, such as sdk/web.mjs
 * @returns {Promise<{ code: string, map: string }>}
 */
export async function minifyModule(code, name) {
	const file = basename(name);
	const out = await transform(code, {
		format: "esm",
		minify: true,
		keepNames: true,
		sourcemap: "external",
		sourcesContent: true,
		sourcefile: file,
		banner: LICENSE_LINE.exec(code)?.[0] ?? "",
	});
	return { code: `${out.code}//# sourceMappingURL=${file}.map\n`, map: out.map };
}
