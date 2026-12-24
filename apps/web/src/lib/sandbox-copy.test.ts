import { SANDBOX_IDLE_MINUTES, sandboxIdleMinutes } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";
import { sandboxCopy, sandboxOfferedCopy } from "./sandbox-copy";

describe("sandboxCopy", () => {
	it("says the default five minutes when the deployment sets none", () => {
		const minutes = sandboxIdleMinutes({});
		expect(minutes).toBe(SANDBOX_IDLE_MINUTES);
		expect(sandboxCopy("offered", minutes)).toContain(`stops after ${minutes} minutes without use`);
	});

	it("follows the deployment's setting", () => {
		const minutes = sandboxIdleMinutes({ SANDBOX_IDLE_MINUTES: "12" });
		expect(sandboxOfferedCopy(minutes)).toContain("stops after 12 minutes without use");
		expect(sandboxOfferedCopy(minutes)).not.toContain("15 minutes");
	});

	it("never says 15 minutes", () => {
		expect(sandboxCopy("offered", SANDBOX_IDLE_MINUTES)).not.toContain("15 minutes");
	});
});
