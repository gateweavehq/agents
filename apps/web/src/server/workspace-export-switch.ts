import { env } from "cloudflare:workers";
import { demoEnabled } from "./demo/mode";

/** Whether the deployment offers the workspace export: `AGENTS_WORKSPACE_EXPORT=1`, never the demo. */
export function exportEnabled(): boolean {
	return env.AGENTS_WORKSPACE_EXPORT === "1" && !demoEnabled();
}
