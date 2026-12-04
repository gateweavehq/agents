import { z } from "zod";
import type { RunStatus } from "./vocabulary";

export interface EvaluationDraft {
	runId: string;
	createdAt: number;
}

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
