import { and, desc, eq, ne } from "drizzle-orm";
import * as v from "valibot";
import { evaluationDrafts, runs } from "./db/schema";
import { currentSetupDigest, getEvaluationSetup } from "./evaluation-setup";
import { type CaseRun, listCaseRuns } from "./runs";
import type { Db } from "./state";

/** As much as one message to a case may hold. */
export const caseMessage = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(10_000));

/** A saved case as its page shows it. */
export interface SavedCase {
	/** What the case is run again with; null until an owner or admin writes it. */
	message: string | null;
	/** Its runs, the latest first, and whether each had the setup its agent has today. */
	runs: (CaseRun & { currentSetup: boolean })[];
}

export function getSavedCase(db: Db, caseId: string): SavedCase | null {
	const row = db
		.select({ message: evaluationDrafts.message, agentId: runs.agentId })
		.from(evaluationDrafts)
		.innerJoin(runs, eq(runs.id, evaluationDrafts.runId))
		.where(eq(evaluationDrafts.runId, caseId))
		.get();
	if (!row) return null;
	const digest = currentSetupDigest(db, row.agentId);
	return {
		message: row.message,
		runs: listCaseRuns(db, caseId)
			.reverse()
			.map((run) => ({ ...run, currentSetup: digest !== null && run.setupDigest === digest })),
	};
}

/** False when the run is not a saved case. */
export function setCaseMessage(db: Db, caseId: string, message: string): boolean {
	const saved = db
		.update(evaluationDrafts)
		.set({ message })
		.where(eq(evaluationDrafts.runId, caseId))
		.returning({ runId: evaluationDrafts.runId })
		.get();
	return saved !== undefined;
}

/**
 * The agent's saved cases that have not run with its setup as it is now, the latest first. The run
 * a case was saved from counts, and so does a run that failed or stopped; a refused one never ran.
 * Cases that cannot be run are left out, as is every case while the setup cannot be captured.
 */
export function listCasesNotRun(db: Db, agentId: string): { runId: string; startedAt: number }[] {
	const digest = currentSetupDigest(db, agentId);
	if (digest === null) return [];
	return db
		.select({ runId: runs.id, startedAt: runs.startedAt, setup: runs.evaluationSetup })
		.from(evaluationDrafts)
		.innerJoin(runs, eq(runs.id, evaluationDrafts.runId))
		.where(and(eq(runs.agentId, agentId), ne(runs.status, "refused")))
		.orderBy(desc(runs.startedAt), desc(runs.id))
		.all()
		.filter(
			({ runId, setup }) =>
				!(setup && "manifest" in setup && setup.manifest.digest === digest) &&
				!listCaseRuns(db, runId).some(
					(run) => run.status !== "refused" && run.setupDigest === digest,
				) &&
				getEvaluationSetup(db, runId)?.status === "pinnable",
		)
		.map(({ runId, startedAt }) => ({ runId, startedAt }));
}
