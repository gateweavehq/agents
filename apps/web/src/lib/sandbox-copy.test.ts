import { readFileSync } from "node:fs";
import { SANDBOX_IDLE_MINUTES, sandboxIdleMinutes } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";
import { sandboxCopy, sandboxCountsCopy, sandboxOfferedCopy } from "./sandbox-copy";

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

describe("sandboxCountsCopy (Settings › Models)", () => {
	it("says the default five minutes when the deployment sets none", () => {
		expect(sandboxCountsCopy(sandboxIdleMinutes({}))).toBe(
			`A sandbox counts from a turn until ${SANDBOX_IDLE_MINUTES} minutes after its conversation's last.`,
		);
	});

	it("follows the deployment's setting", () => {
		const copy = sandboxCountsCopy(sandboxIdleMinutes({ SANDBOX_IDLE_MINUTES: "45" }));
		expect(copy).toContain("until 45 minutes after");
		expect(copy).not.toContain(`until ${SANDBOX_IDLE_MINUTES} minutes`);
	});

	it("is what the Models page prints, with the minutes the server loaded", () => {
		const page = readFileSync(
			new URL("../routes/$workspace/settings.models.tsx", import.meta.url),
			"utf8",
		);
		expect(page).toContain("idleMinutes={data.sandboxIdleMinutes ?? SANDBOX_IDLE_MINUTES}");
		expect(page).toMatch(/\$\{sandboxCountsCopy\(idleMinutes\)\}/);
		expect(page).not.toMatch(/until \$\{SANDBOX_IDLE_MINUTES\} minutes/);
	});
});
