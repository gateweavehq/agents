import type { WorkerConfig } from "@cloudflare/vite-plugin";
import { devSecrets } from "./dev-secrets.js";

/** The dev-server additions of `vite dev --mode sandbox`; plain `vite dev` stays Docker-free. */
export function localDevConfig(
	config: WorkerConfig,
	command: string,
	mode: string,
	devVars: ReadonlySet<string>,
): Partial<WorkerConfig> | void {
	if (command !== "serve") return;
	const secrets = { required: devSecrets(config.secrets?.required ?? [], devVars) };
	if (mode !== "sandbox") return { secrets };
	// The image is built and run by Docker on this machine; the model key stays in .dev.vars.
	const bindings = [...(config.durable_objects?.bindings ?? [])];
	if (!bindings.some(({ name }) => name === "SANDBOX")) {
		bindings.push({ name: "SANDBOX", class_name: "RunnerSandbox" });
	}
	if (!bindings.some(({ name }) => name === "SANDBOX_METER")) {
		bindings.push({ name: "SANDBOX_METER", class_name: "SandboxMeterDO" });
	}
	const containers = [...(config.containers ?? [])];
	if (!containers.some(({ class_name }) => class_name === "RunnerSandbox")) {
		containers.push({
			class_name: "RunnerSandbox",
			scheduling_policy: "durable_object",
			images: { sandbox: { dockerfile: "./sandbox/Dockerfile" } },
		});
	}
	return {
		secrets,
		durable_objects: { bindings },
		containers,
	};
}
