// SPDX-License-Identifier: MIT
// The guest scripts (docker/*.sh with #!/bin/sh) run under Alpine's busybox
// ash, so they are checked as busybox.
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const IMAGE = "koalaman/shellcheck:v0.10.0";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const walk = (dir) => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) =>
	e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".sh") ? [join(dir, e.name)] : []);
const files = ["docker", "scripts"].flatMap(walk).sort();
const isGuest = (f) => /^docker\/[^/]+\.sh$/.test(f) && readFileSync(join(root, f), "utf8").startsWith("#!/bin/sh\n");
const guest = files.filter(isGuest);
const host = files.filter((f) => !isGuest(f));

const local = spawnSync("shellcheck", ["-s", "busybox", "-"], { input: "" }).status === 0;
const shellcheck = (args) => local
	? spawnSync("shellcheck", args, { cwd: root, stdio: "inherit" })
	: spawnSync("docker", ["run", "--rm", "-v", `${root}:/mnt:ro`, "-w", "/mnt", IMAGE, ...args], { stdio: "inherit" });

let failed = false;
for (const [shell, list] of [["busybox", guest], [null, host]]) {
	const r = shellcheck(["-S", "warning", "-f", "gcc", ...(shell ? ["-s", shell] : []), ...list]);
	if (r.error) throw r.error;
	if (r.status !== 0) failed = true;
}
console.log(`shellcheck: ${files.length} scripts (${guest.length} as busybox), ${failed ? "problems found" : "clean"}${local ? "" : ` (${IMAGE})`}`);
process.exit(failed ? 1 : 0);
