import { z } from "zod";
import { MODEL_PROVIDERS, type RunStatus } from "./vocabulary";

export interface EvaluationDraft {
	runId: string;
	createdAt: number;
}

export const evaluationExpectationStatus = z.strictObject({
	configured: z.boolean(),
	editRevision: z
		.string()
		.regex(/^[0-9a-f]{32}$/)
		.nullable(),
});

export type EvaluationExpectationStatus = z.infer<typeof evaluationExpectationStatus>;

export const runStartingRevision = z.object({
	repositoryId: z.string().min(1).max(100),
	commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
});

export type RunStartingRevision = z.infer<typeof runStartingRevision>;

export function canSaveEvaluationDraft(run: {
	parentRunId: string | null;
	status: RunStatus;
	hasPullRequest: boolean;
}): boolean {
	return (
		run.parentRunId === null &&
		(run.status === "failed" ||
			run.status === "interrupted" ||
			run.status === "step-limit" ||
			(run.status === "succeeded" && run.hasPullRequest))
	);
}

// Bump the relevant policy when the built-in coding tools or runner behavior changes.
export const EVALUATION_TOOL_POLICY = "gateweave-sandbox-tools-log-v1";
export const EVALUATION_RUNNER_POLICY = "gateweave-coding-runner-v1";

export const evaluationRuntimePolicy = z.strictObject({
	toolPolicy: z.string().min(1).max(100),
	runnerPolicy: z.string().min(1).max(100),
});

export type EvaluationRuntimePolicy = z.infer<typeof evaluationRuntimePolicy>;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export const evaluationSetupManifest = z.strictObject({
	version: z.literal(1),
	engine: z.literal("gateweave"),
	provider: z.enum(MODEL_PROVIDERS),
	model: z
		.string()
		.min(1)
		.max(200)
		.regex(/^[\x21-\x7e]+$/)
		.refine((id) => !id.includes("://")),
	instructions: z.strictObject({
		assetId: z.string().min(1).max(64),
		version: z.number().int().positive(),
		hash: sha256,
	}),
	toolPolicy: z.literal(EVALUATION_TOOL_POLICY),
	runnerPolicy: z.literal(EVALUATION_RUNNER_POLICY),
	digest: sha256,
});

export type EvaluationSetupManifest = z.infer<typeof evaluationSetupManifest>;

/** V1 hashes the UTF-8 JSON array below in this exact order, with no whitespace or digest field. */
export function canonicalEvaluationSetup(setup: Omit<EvaluationSetupManifest, "digest">): string {
	return JSON.stringify([
		setup.version,
		setup.engine,
		setup.provider,
		setup.model,
		setup.instructions.assetId,
		setup.instructions.version,
		setup.instructions.hash,
		setup.toolPolicy,
		setup.runnerPolicy,
	]);
}

export type EvaluationSetupBlock =
	| "historical"
	| "unsupported-turn"
	| "not-first-turn"
	| "stand-in"
	| "sandbox-repository-required"
	| "mutable-memory"
	| "environment-set"
	| "configured-mcp"
	| "target-override"
	| "instructions-unavailable"
	| "definition-changed"
	| "capture-unavailable"
	| "policy-mismatch"
	| "checkout-missing"
	| "checkout-mismatch"
	| "conversation-removed";

export type EvaluationSetupPreview =
	| { status: "blocked"; reason: EvaluationSetupBlock }
	| {
			status: "pinnable";
			manifest: EvaluationSetupManifest;
			startingRevision: RunStartingRevision;
	  };
