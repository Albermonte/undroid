// SPDX-License-Identifier: MIT
import { execSync } from "node:child_process";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 24 || (major === 24 && minor < 2)) {
	console.error("Install Node 24.2 or newer and run pnpm start again.");
	process.exit(1);
}

try {
	execSync("pnpm install --frozen-lockfile --prefer-offline", { stdio: "inherit" });
} catch {
	process.exit(1);
}

try {
	await import("./fetch-alpine.mjs");
	const { fetchImages } = await import("./images.mjs");
	await fetchImages();
} catch (error) {
	if (["ENOSPC", "EDQUOT", "EFBIG"].includes(error.code))
		console.error("Free up disk space or increase your file quota and run pnpm start again.");
	else
		console.error(`Run pnpm start again to retry image setup (${error.message}).`);
	process.exitCode = 1;
}

if (!process.exitCode) await import("./serve.mjs");
