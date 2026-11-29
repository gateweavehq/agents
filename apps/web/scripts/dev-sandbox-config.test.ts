import type { WorkerConfig } from "@cloudflare/vite-plugin";
import { describe, expect, it } from "vitest";
import { localDevConfig } from "./dev-sandbox-config.js";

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
			{ name: "REGISTRY", class_name: "RegistryDO" },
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

	it("keeps the configured sandbox resources once when serving in sandbox mode", () => {
		const configured = {
			...base,
			...localDevConfig(base, "serve", "sandbox", new Set()),
		};
		const config = localDevConfig(configured, "serve", "sandbox", new Set());
		expect(config?.durable_objects).toEqual(configured.durable_objects);
		expect(config?.containers).toEqual(configured.containers);
	});
});
