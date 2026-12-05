import type { RegistryDO } from "@gateweave/agents-registry";

type RegistryMethod =
	| "checkEvaluationInstallation"
	| "getEvaluationExpectationSource"
	| "setEvaluationExpectation";
type Registry = {
	[Method in RegistryMethod]: (
		...args: Parameters<RegistryDO[Method]>
	) => Promise<ReturnType<RegistryDO[Method]>>;
};
type ExpectationSource = NonNullable<ReturnType<RegistryDO["getEvaluationExpectationSource"]>>;
type ObservedFile =
	| { hashes: { beforeHash: string; expectedHash: string } }
	| { failure: unknown }
	| { validationError: string };

export const EVALUATION_DRAFT_STALE =
	"The evaluation draft changed or is unavailable. Refresh the run and try again.";
export const EVALUATION_FILE_RETRY =
	"Could not verify the expected edit. Refresh the run, check the file requirements, and try again.";

// Registry transport and move refusals share the same result as a refused comparison.
// The final write can have committed before its reply was lost, so do not repeat it here.
async function registryResult<T>(call: () => Promise<T>): Promise<T | null> {
	try {
		return await call();
	} catch {
		return null;
	}
}

export async function finalizeEvaluationExpectation({
	registry,
	source,
	runId,
	editRevision,
	path,
	observed,
	assertAuthority,
}: {
	registry: Registry;
	source: ExpectationSource;
	runId: string;
	editRevision: string;
	path: string;
	observed: ObservedFile;
	assertAuthority: () => Promise<void>;
}): Promise<{ configured: true }> {
	const { installationId, connection, epoch } = source;
	const binding = { installationId, connection, epoch };
	if (
		!(await registryResult(() =>
			registry.checkEvaluationInstallation(source.repositoryId, binding),
		))
	) {
		throw new Error(EVALUATION_FILE_RETRY);
	}
	if (!("hashes" in observed) || observed.hashes.beforeHash === observed.hashes.expectedHash) {
		const current = await registryResult(() =>
			registry.getEvaluationExpectationSource(runId, editRevision),
		);
		// No Registry or provider await may intervene between this check and the result.
		await assertAuthority();
		if (
			current?.installationId !== installationId ||
			current.connection !== connection ||
			current.epoch !== epoch ||
			current.repositoryId !== source.repositoryId ||
			current.commit !== source.commit ||
			current.setupDigest !== source.setupDigest
		)
			throw new Error(EVALUATION_FILE_RETRY);
		if ("validationError" in observed) throw new Error(observed.validationError);
		throw new Error(EVALUATION_FILE_RETRY);
	}
	// D1 authorizes dispatch; the Registry transaction compares the binding and draft again.
	const { hashes } = observed;
	await assertAuthority();
	const stored = await registryResult(() =>
		registry.setEvaluationExpectation(runId, editRevision, binding, {
			verifierVersion: 1,
			repositoryId: source.repositoryId,
			commit: source.commit,
			setupDigest: source.setupDigest,
			path,
			...hashes,
		}),
	);
	// All post-observation Registry refusals have the same externally visible result.
	if (!stored) throw new Error(EVALUATION_FILE_RETRY);
	return { configured: true };
}
