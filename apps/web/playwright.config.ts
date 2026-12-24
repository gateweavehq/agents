import { defineConfig, devices } from "@playwright/test";

// Port 4722 keeps clear of `bun run dev` (4720). The tests run against the production build, which
// is what ships. AGENTS_E2E_PORT moves them, so two checkouts can run them at once.
const PORT = Number(process.env.AGENTS_E2E_PORT) || 4722;

export default defineConfig({
	testDir: "e2e",
	timeout: 60_000,
	expect: { timeout: 10_000 },
	// Tests share one server but never data: every test signs up its own user and workspace.
	fullyParallel: true,
	forbidOnly: Boolean(process.env.CI),
	retries: 0,
	// One worker in CI: every test signs up at the same moment, and the one local D1 behind
	// the shared preview server answers SQLITE_BUSY to writes racing for its lock — a fixture
	// artifact of the local runtime, which production absorbs. Parallelism here is for speed
	// alone and covers nothing, so CI serializes; a test that means to cover concurrency
	// belongs in the unit suites, where the interleaving is the point.
	workers: process.env.CI ? 1 : undefined,
	reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
	use: {
		baseURL: `http://localhost:${PORT}`,
		trace: "retain-on-failure",
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
	webServer: {
		command: "node e2e/server.mjs",
		url: `http://localhost:${PORT}/login`,
		reuseExistingServer: false,
		timeout: 120_000,
		stdout: "pipe",
		stderr: "pipe",
	},
});
