import * as v from "valibot";
import {
	boolean,
	gtValue,
	integer,
	matching,
	maxLength,
	minLength,
	object,
	picklist,
	pipe,
	refineWith,
	strictObject,
	string,
} from "./schema";
import { MODEL_PROVIDERS, type RunStatus } from "./vocabulary";

export interface EvaluationDraft {
	runId: string;
	createdAt: number;
}

export const evaluationExpectationStatus = strictObject({
	configured: boolean(),
	editRevision: v.nullable(pipe(string(), matching(/^[0-9a-f]{32}$/))),
});

export type EvaluationExpectationStatus = v.InferOutput<typeof evaluationExpectationStatus>;

export const runStartingRevision = object({
	repositoryId: pipe(string(), minLength(1), maxLength(100)),
	commit: pipe(string(), matching(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)),
});

export type RunStartingRevision = v.InferOutput<typeof runStartingRevision>;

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

export const evaluationRuntimePolicy = strictObject({
	toolPolicy: pipe(string(), minLength(1), maxLength(100)),
	runnerPolicy: pipe(string(), minLength(1), maxLength(100)),
});

export type EvaluationRuntimePolicy = v.InferOutput<typeof evaluationRuntimePolicy>;

const sha256 = () => pipe(string(), matching(/^[0-9a-f]{64}$/));
export const evaluationSetupManifest = strictObject({
	version: picklist([1]),
	engine: picklist(["gateweave"]),
	provider: picklist(MODEL_PROVIDERS),
	model: pipe(
		string(),
		minLength(1),
		maxLength(200),
		matching(/^[\x21-\x7e]+$/),
		refineWith((id: string) => (id.includes("://") ? "Invalid input" : null)),
	),
	instructions: strictObject({
		assetId: pipe(string(), minLength(1), maxLength(64)),
		version: pipe(integer(), gtValue(0)),
		hash: sha256(),
	}),
	toolPolicy: picklist([EVALUATION_TOOL_POLICY]),
	runnerPolicy: picklist([EVALUATION_RUNNER_POLICY]),
	digest: sha256(),
});

export type EvaluationSetupManifest = v.InferOutput<typeof evaluationSetupManifest>;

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
