// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cache = fileURLToPath(new URL("../.build/tv-apks/", import.meta.url));
const apps = {
	"com.brouken.player_2174.apk": "89e459ee69f2350f5006fb514d7a7e7f2f9b4e590c3b03b1f4e66c0ffc16d1a2",
	"app.flicky_1070.apk": "dee77e9fd0109ef86626bb8297b38c6d81ec906af38c3c26d99e2e9f32665843",
	"com.alexcantini.blockstv_12.apk": "22ae61db40b0ed6fe7687f9933349570af0bed50466fe0fffdd46baeba2759ee",
};
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

async function getApk(file, digest, work) {
	const cached = join(cache, file);
	if (existsSync(cached) && sha256(await readFile(cached)) === digest) return;
	const signal = AbortSignal.timeout(90000);
	let response = await fetch("https://f-droid.org/repo/" + file, { signal });
	if (response.status === 404) {
		await response.body?.cancel();
		response = await fetch("https://f-droid.org/archive/" + file, { signal });
	}
	if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
	const data = new Uint8Array(await response.arrayBuffer());
	if (sha256(data) !== digest) throw new Error(`${file}: unexpected F-Droid checksum`);
	await writeFile(join(work, file), data);
	await rename(join(work, file), cached);
}

function addApps(work) {
	// Use the base image date so rebuilds keep the same disk cache keys.
	const commands = ["set_current_time 20260315000000"];
	for (const file of Object.keys(apps)) {
		const dir = "/system/product/app/" + file.split("_")[0];
		commands.push(`mkdir ${dir}`, `write ${file} ${dir}/base.apk`, `dump ${dir}/base.apk check-${file}`);
	}
	const args = ["-w", "-f", "-", "tv-system.img"];
	const input = commands.join("\n") + "\n";
	const debugfs = ["/usr/sbin/debugfs", "/opt/homebrew/opt/e2fsprogs/sbin/debugfs", "/usr/local/opt/e2fsprogs/sbin/debugfs"].find(existsSync);
	if (debugfs) execFileSync(debugfs, args, { cwd: work, input });
	else execFileSync("docker", ["run", "--rm", "-i", "-v", `${work}:/img`, "-w", "/img",
		process.env.UNDROID_KERNEL_IMAGE || "undroid-kernel-build", "debugfs", ...args], { input });
}

// Keep the release image byte-identical for fetch-images and publish-images.
export async function tvSystemWithApps(source) {
	await mkdir(cache, { recursive: true });
	const base = await stat(source);
	const key = sha256(JSON.stringify([source, base.size, base.mtimeMs, apps]));
	const image = join(cache, `tv-system-${key}.img`);
	if (existsSync(image)) return image;
	const work = await mkdtemp(join(cache, "build-"));
	try {
		await copyFile(source, join(work, "tv-system.img"));
		for (const [file, digest] of Object.entries(apps)) {
			await getApk(file, digest, work);
			await copyFile(join(cache, file), join(work, file));
		}
		addApps(work);
		// debugfs can exit zero after a failed write. Check the bytes read back.
		for (const [file, digest] of Object.entries(apps)) {
			if (sha256(await readFile(join(work, "check-" + file))) !== digest) throw new Error(`TV image failed verification for ${file}`);
		}
		await rename(join(work, "tv-system.img"), image);
		return image;
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}
