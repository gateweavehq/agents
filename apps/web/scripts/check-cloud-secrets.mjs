import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const require = createRequire(import.meta.url);
const config = JSON.parse(readFileSync(new URL("./cloud-secrets.json", import.meta.url), "utf8"));

class PreflightError extends Error {}

export function checkCloudSecrets(run) {
	const result = run(["secret", "list", "--env", config.environment, "--format", "json"]);
	if (result.status !== 0 || result.error) {
		throw new PreflightError(
			"Cloud secret check failed: could not list secrets for gateweave-agents.",
		);
	}
	let records;
	try {
		records = JSON.parse(result.stdout);
	} catch {
		throw new PreflightError("Cloud secret check failed: invalid secret list JSON.");
	}
	if (
		!Array.isArray(records) ||
		!records.every(
			(record) =>
				record !== null &&
				typeof record === "object" &&
				!Array.isArray(record) &&
				typeof record.name === "string" &&
				typeof record.type === "string",
		)
	) {
		throw new PreflightError("Cloud secret check failed: invalid secret list shape.");
	}
	const names = new Set(records.map((record) => record.name));
	const missing = config.required.filter((name) => !names.has(name));
	if (missing.length > 0) {
		throw new PreflightError(
			`Cloud secret check failed: missing ${missing.join(", ")} for gateweave-agents.`,
		);
	}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	try {
		const manifest = require.resolve("wrangler/package.json");
		const { bin } = require(manifest);
		const cli = join(dirname(manifest), typeof bin === "string" ? bin : bin.wrangler);
		checkCloudSecrets((args) =>
			spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" }),
		);
		console.log("cloud: required secrets verified.");
	} catch (error) {
		console.error(error instanceof PreflightError ? error.message : "Cloud secret check failed.");
		process.exitCode = 1;
	}
}
