import { defineConfig } from "@playwright/test";

const port = 8790;

export default defineConfig({
	testDir: "test/e2e",
	timeout: 60_000,
	fullyParallel: false,
	workers: 1,
	reporter: "list",
	use: {
		baseURL: `http://127.0.0.1:${port}`,
		viewport: { width: 1280, height: 900 },
		launchOptions: { args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist"] },
	},
	webServer: {
		command: "node scripts/serve.mjs",
		url: `http://127.0.0.1:${port}/`,
		env: { UNDROID_PORT: String(port), UNDROID_OPEN: "0" },
		reuseExistingServer: !process.env.CI,
	},
});
