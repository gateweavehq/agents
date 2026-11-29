import { readFileSync } from "node:fs";
import type { WorkerConfig } from "@cloudflare/vite-plugin";
import { describe, expect, it, vi } from "vitest";
import { localDevConfig } from "./dev-sandbox-config.js";

interface CloudflareOptions {
	config?: (config: WorkerConfig) => Partial<WorkerConfig> | undefined;
}

const cloudflareOptions: CloudflareOptions[] = [];

vi.mock("@cloudflare/vite-plugin", () => ({
	cloudflare: (options: CloudflareOptions) => {
		cloudflareOptions.push(options);
		return { name: "vite-plugin-cloudflare" };
	},
}));

const base = {
	secrets: { required: ["BETTER_AUTH_SECRET"] },
	durable_objects: { bindings: [{ name: "REGISTRY", class_name: "RegistryDO" }] },
} as WorkerConfig;

describe("local sandbox development", () => {
	it("leaves plain local development without a sandbox or container", () => {
		const config = localDevConfig(base, "serve", "development", new Set());
		expect(config?.durable_objects).toBeUndefined();
		expect(config?.containers).toBeUndefined();
		expect(config?.secrets?.required).toEqual(["BETTER_AUTH_SECRET"]);
	});

	it("adds the sandbox binding and local Docker image only in sandbox mode", () => {
		const config = localDevConfig(base, "serve", "sandbox", new Set(["SANDBOX_WORKSPACES"]));
		expect(config?.durable_objects?.bindings).toEqual([
			{ name: "SANDBOX", class_name: "RunnerSandbox" },
			{ name: "SANDBOX_METER", class_name: "SandboxMeterDO" },
		]);
		expect(config?.containers).toEqual([
			{
				class_name: "RunnerSandbox",
				scheduling_policy: "durable_object",
				images: { sandbox: { dockerfile: "./sandbox/Dockerfile" } },
			},
		]);
		expect(config?.secrets?.required).toContain("SANDBOX_WORKSPACES");
	});

	it("adds nothing to a production build", () => {
		expect(localDevConfig(base, "build", "sandbox", new Set())).toBeUndefined();
	});

	it("leaves existing sandbox resources to the plugin's config merge", () => {
		const configured = {
			...base,
			...localDevConfig(base, "serve", "sandbox", new Set()),
		};
		const config = localDevConfig(configured, "serve", "sandbox", new Set());
		expect(config?.durable_objects?.bindings).toEqual([]);
		expect(config?.containers).toEqual([]);
	});

	it("adds a runner without repeating the meter or unrelated bindings", () => {
		const configured = {
			...base,
			durable_objects: {
				bindings: [
					...(base.durable_objects?.bindings ?? []),
					{ name: "SANDBOX_METER", class_name: "SandboxMeterDO" },
				],
			},
		};
		expect(
			localDevConfig(configured, "serve", "sandbox", new Set())?.durable_objects?.bindings,
		).toEqual([{ name: "SANDBOX", class_name: "RunnerSandbox" }]);
	});

	it("wires sandbox mode through the real Vite config and package script, once each", async () => {
		const packageManifest = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		) as {
			scripts: Record<string, string>;
		};
		expect(packageManifest.scripts["dev:sandbox"]).toContain("vite dev --mode sandbox");

		vi.resetModules();
		cloudflareOptions.length = 0;
		const module = await import("../vite.config.js");
		const viteConfig =
			typeof module.default === "function"
				? module.default({ command: "serve", mode: "sandbox" })
				: module.default;
		const plugins = ((viteConfig.plugins ?? []) as unknown[]).flat(Number.POSITIVE_INFINITY) as {
			name?: string;
		}[];
		expect(plugins.some((plugin) => plugin.name === "vite-plugin-cloudflare")).toBe(true);
		expect(cloudflareOptions).toHaveLength(1);
		const configure = cloudflareOptions[0]?.config;
		expect(configure).toBeTypeOf("function");

		// The plugin reads this base from wrangler.jsonc and concatenates arrays with the callback's
		// additions. The meter is already in the base; the local runner and container are not.
		const wranglerBase = {
			secrets: { required: ["BETTER_AUTH_SECRET"] },
			durable_objects: {
				bindings: [
					{ name: "REGISTRY", class_name: "RegistryDO" },
					{ name: "CONVERSATIONS", class_name: "ConversationAgent" },
					{ name: "RATE_LIMITER", class_name: "RateLimiter" },
					{ name: "SANDBOX_METER", class_name: "SandboxMeterDO" },
				],
			},
			containers: [],
		} as unknown as WorkerConfig;
		const addition = configure?.(wranglerBase);
		const bindings = [
			...(wranglerBase.durable_objects?.bindings ?? []),
			...(addition?.durable_objects?.bindings ?? []),
		];
		const count = (name: string) => bindings.filter((binding) => binding.name === name).length;
		expect(count("REGISTRY")).toBe(1);
		expect(count("CONVERSATIONS")).toBe(1);
		expect(count("RATE_LIMITER")).toBe(1);
		expect(count("SANDBOX_METER")).toBe(1);
		expect(count("SANDBOX")).toBe(1);
		expect([...(wranglerBase.containers ?? []), ...(addition?.containers ?? [])]).toHaveLength(1);
	});
});
