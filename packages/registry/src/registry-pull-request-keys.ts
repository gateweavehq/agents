/** The storage keys of pull request lifecycles and their reconciliation. */
import { zodParse } from "@gateweave/agents-model/schema";
import { evidencePullNumber } from "./inline-checks";

export const PULL_REQUEST_RECONCILIATION_PREFIX = "pull-request-lifecycle-reconcile:";
export const PULL_REQUEST_RECONCILIATION_DUE_PREFIX = "pull-request-lifecycle-reconcile-due:";

export function mergedEvidenceKey(repository: string, number: number): string {
	return `pull-request-evidence-merged:${repository}:${zodParse(evidencePullNumber, number)}`;
}

export function pullRequestLifecycleKey(repository: string, number: number): string {
	return `pull-request-lifecycle:${repository}:${zodParse(evidencePullNumber, number)}`;
}

export function pullRequestReconciliationKey(
	installationId: string,
	externalId: string,
	number: number,
): string {
	return `${PULL_REQUEST_RECONCILIATION_PREFIX}${installationId}:${externalId}:${zodParse(evidencePullNumber, number)}`;
}

export function pullRequestReconciliationDueKey(
	nextAt: number,
	installationId: string,
	externalId: string,
	number: number,
): string {
	return `${PULL_REQUEST_RECONCILIATION_DUE_PREFIX}${String(nextAt).padStart(16, "0")}:${installationId}:${externalId}:${zodParse(evidencePullNumber, number)}`;
}

export function pullRequestReconciliationDueAt(key: string): number | null {
	if (!key.startsWith(PULL_REQUEST_RECONCILIATION_DUE_PREFIX)) return null;
	const at = Number(key.slice(PULL_REQUEST_RECONCILIATION_DUE_PREFIX.length).split(":", 1)[0]);
	return Number.isSafeInteger(at) && at > 0 ? at : null;
}

export function pullRequestObservationVersionKey(repository: string, number: number): string {
	return `pull-request-observation-version:${repository}:${zodParse(evidencePullNumber, number)}`;
}
