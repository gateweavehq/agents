import { expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({}) as Record<string, string | undefined>);
vi.mock("cloudflare:workers", () => ({ env }));
const { flowsOn } = await import("./switch");

it("has flows only where they are turned on, and never in the public demo", () => {
	const on = (settings: Record<string, string>) => {
		for (const name of ["FLOWS", "AGENTS_DEMO"]) env[name] = settings[name];
		return flowsOn();
	};
	expect(on({})).toBe(false);
	expect(on({ FLOWS: "0" })).toBe(false);
	expect(on({ FLOWS: "1" })).toBe(true);
	expect(on({ FLOWS: "1", AGENTS_DEMO: "1" })).toBe(false);
});
