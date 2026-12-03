import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";
import { checkCloudSecrets } from "./check-cloud-secrets.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const policy = JSON.parse(readFileSync(new URL("./cloud-secrets.json", import.meta.url), "utf8"));
const workflow = readFileSync(
	new URL("../../../.github/workflows/deploy.yml", import.meta.url),
	"utf8",
);
const args = ["secret", "list", "--env", "cloud", "--format", "json"];

function listed(stdout: string, status = 0, stderr = "private error with an ID and a value") {
	let calledWith: string[] = [];
	const run = (received: string[]) => {
		calledWith = received;
		return { status, stdout, stderr };
	};
	return { run, calledWith: () => calledWith };
}

describe("Cloud release secret guard", () => {
	it("pins the Cloud Worker, required names, and local Wrangler invocation", () => {
		expect(policy).toEqual({
			environment: "cloud",
			worker: "gateweave-agents",
			required: ["BETTER_AUTH_SECRET", "SECRETS_KEY"],
		});
		const worker = unstable_readConfig(
			{ config: `${root}/wrangler.jsonc`, env: "cloud" },
			{ hideWarnings: true },
		);
		expect(worker.name).toBe(policy.worker);
		const response = listed("[]");
		expect(() => checkCloudSecrets(response.run)).toThrow();
		expect(response.calledWith()).toEqual(args);
		const production = workflow.split("  production:")[1]?.split("  demo:")[0];
		expect(production).toBeDefined();
		expect(production?.indexOf("pnpm install --frozen-lockfile")).toBeLessThan(
			production?.indexOf("node apps/web/scripts/check-cloud-secrets.mjs") ?? 0,
		);
		expect(production?.indexOf("node apps/web/scripts/check-cloud-secrets.mjs")).toBeLessThan(
			production?.indexOf("run: pnpm --filter @gateweave/agents-web run deploy") ?? 0,
		);
		expect(workflow.split("  staging:")[1]?.split("  production:")[0]).not.toContain(
			"check-cloud-secrets.mjs",
		);
		expect(workflow.split("  demo:")[1]).not.toContain("check-cloud-secrets.mjs");
	});

	it.each([
		["failed command", listed("hidden stdout", 1), "could not list secrets"],
		[
			"missing Worker",
			listed("", 1, 'Worker "gateweave-agents" not found: private ID'),
			"could not list secrets",
		],
		["invalid JSON", listed("private value"), "invalid secret list JSON"],
		["wrong top level", listed("{}"), "invalid secret list shape"],
		["wrong record", listed('[{"name":"BETTER_AUTH_SECRET"}]'), "invalid secret list shape"],
	])("stops on %s with a fixed diagnostic", (_case, response, expected) => {
		expect(() => checkCloudSecrets(response.run)).toThrow(expected);
		try {
			checkCloudSecrets(response.run);
		} catch (error) {
			expect(String(error)).not.toMatch(/private|hidden|ID/);
		}
	});

	it("reports only required missing names", () => {
		expect(() =>
			checkCloudSecrets(
				listed(
					'[{"name":"BETTER_AUTH_SECRET","type":"secret_text"},{"name":"OTHER","type":"secret_text"}]',
				).run,
			),
		).toThrow("missing SECRETS_KEY for gateweave-agents");
	});

	it("accepts a complete list with extra names", () => {
		expect(() =>
			checkCloudSecrets(
				listed(
					'[{"name":"BETTER_AUTH_SECRET","type":"secret_text"},{"name":"SECRETS_KEY","type":"secret_text"},{"name":"OTHER","type":"secret_text"}]',
				).run,
			),
		).not.toThrow();
	});
});
