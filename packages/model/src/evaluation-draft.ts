import type { RunStatus } from "./vocabulary";

export interface EvaluationDraft {
	runId: string;
	createdAt: number;
}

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
