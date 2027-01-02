import { env } from "cloudflare:workers";
import { demoEnabled } from "../demo/mode";

/** Whether this deployment has flows. The public demo never does: they reach outside. */
export function flowsOn(): boolean {
	return env.FLOWS === "1" && !demoEnabled();
}
