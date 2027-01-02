// Starts the built app for the end-to-end tests: one preview for each Playwright worker, from port
// 4722 (or AGENTS_E2E_PORT) up, each with its own empty local database (own-servers.ts). It runs
// from Playwright's `webServer`, so it works the same on a laptop and in CI, where there is no
// .dev.vars. Run `vite build` first.
import { randomBytes } from "node:crypto";
import { startServers } from "./own-servers.ts";
import { BASE_PORT, ROOT, WORKERS } from "./servers.ts";

await startServers({
	root: ROOT,
	count: WORKERS,
	basePort: BASE_PORT,
	settings: (port) => ({
		// Only the secrets matter; the app runs with email off. A Worker without them serves nothing,
		// so the tests have their own wherever they run. The .dev.vars at the repository root is left
		// alone.
		secrets: [
			`BETTER_AUTH_SECRET=${randomBytes(32).toString("hex")}`,
			`SECRETS_KEY=${randomBytes(32).toString("base64")}`,
		],
		config: (built) => {
			// `secrets.required` keeps a preview from reading anything else in that file, and a test
			// needs model keys to work, so the built copy of the config lists the second secret too.
			built.secrets = { required: ["BETTER_AUTH_SECRET", "SECRETS_KEY"] };
			// The external consent browser test needs the same pinned canonical resource as a deployment.
			built.vars = {
				...built.vars,
				BETTER_AUTH_URL: `http://localhost:${port}`,
				EXTERNAL_MCP: "1",
				// Off in production, where the workflow that walks a run is not bound either.
				FLOWS: "1",
			};
			built.workflows = [
				...(built.workflows ?? []).filter(({ binding }) => binding !== "FLOW"),
				{ name: "gateweave-agents-e2e-flow", binding: "FLOW", class_name: "FlowWorkflow" },
			];
		},
	}),
});
