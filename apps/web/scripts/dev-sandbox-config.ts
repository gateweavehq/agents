import type { WorkerConfig } from "@cloudflare/vite-plugin";
import { devSecrets } from "./dev-secrets.js";

/** The dev-server additions of `vite dev --mode sandbox`; plain `vite dev` stays Docker-free. */
export function localDevConfig(
	config: WorkerConfig,
	command: string,
	mode: string,
	devVars: ReadonlySet<string>,
): Partial<WorkerConfig> | undefined {
	if (command !== "serve") return;
	const secrets = { required: devSecrets(config.secrets?.required ?? [], devVars) };
	if (mode !== "sandbox") return { secrets };
	// Workspace model credentials stay on the Worker side of the local Docker runner.
	// The Vite plugin concatenates array overrides with the existing configuration.
	const bindings = [
		{ name: "SANDBOX", class_name: "RunnerSandbox" },
		{ name: "SANDBOX_METER", class_name: "SandboxMeterDO" },
	].filter(
		({ name }) => !config.durable_objects?.bindings?.some((binding) => binding.name === name),
	);
	const hasRunner = config.containers?.some(({ class_name }) => class_name === "RunnerSandbox");
	return {
		secrets,
		durable_objects: { bindings },
		containers: hasRunner
			? []
			: [
					{
						class_name: "RunnerSandbox",
						scheduling_policy: "durable_object",
						images: { sandbox: { dockerfile: "./sandbox/Dockerfile" } },
					},
				],
	};
}
