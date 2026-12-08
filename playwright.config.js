import { defineConfig } from "@playwright/test";

const port = 8790;
const external = process.env.UNDROID_BASE_URL;

export default defineConfig({
	testDir: "test/e2e",
	timeout: 60_000,
	fullyParallel: false,
	workers: 1,
	reporter: "list",
	use: {
		baseURL: external || `http://127.0.0.1:${port}`,
		viewport: { width: 1280, height: 900 },
		// Keep guest WebGL on SwiftShader without forcing the page compositor through it.
		launchOptions: { args: ["--use-gl=angle", "--use-angle=swiftshader-webgl", "--enable-unsafe-swiftshader"] },
	},
	webServer: external
		? undefined
		: {
				command: "node scripts/serve.mjs",
				url: `http://127.0.0.1:${port}/`,
				env: { UNDROID_PORT: String(port), UNDROID_OPEN: "0" },
				reuseExistingServer: !process.env.CI,
			},
});
