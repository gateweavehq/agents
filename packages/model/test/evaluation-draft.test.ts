import * as v from "valibot";
import { expect, it } from "vitest";
import { canonicalEvaluationSetup, evaluationSetupManifest } from "../src";

it("defines the exact ordered UTF-8 payload for a v1 evaluation setup", async () => {
	const setup = {
		runnerPolicy: "gateweave-coding-runner-v1",
		model: "claude-sonnet-5-5",
		provider: "anthropic",
		engine: "gateweave",
		toolPolicy: "gateweave-sandbox-tools-log-v1",
		instructions: { hash: "a".repeat(64), version: 2, assetId: "rules" },
		version: 1,
	} as const;
	const canonical = canonicalEvaluationSetup(setup);
	expect(canonical).toBe(
		"[" +
			[
				'1,"gateweave","anthropic","claude-sonnet-5-5","rules",2',
				JSON.stringify("a".repeat(64)),
				'"gateweave-sandbox-tools-log-v1","gateweave-coding-runner-v1"',
			].join(",") +
			"]",
	);
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
	const digest = Array.from(new Uint8Array(hash), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	expect(digest).toBe("5b3849dd95c2af4e58b2601e06cd1b039ad85870ebe54816b8dfc05c2021fa47");
	expect(v.safeParse(evaluationSetupManifest, { ...setup, digest }).success).toBe(true);
	expect(
		v.safeParse(evaluationSetupManifest, { ...setup, digest, runnerPolicy: "custom" }).success,
	).toBe(false);
	expect(
		v.safeParse(evaluationSetupManifest, { ...setup, digest, prompt: "private" }).success,
	).toBe(false);
});
