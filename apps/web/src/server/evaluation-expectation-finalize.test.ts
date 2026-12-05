import { expect, it, vi } from "vitest";
import {
	EVALUATION_FILE_RETRY,
	finalizeEvaluationExpectation,
} from "./evaluation-expectation-finalize";

const source = {
	owner: "example",
	name: "fixture",
	installationId: "9",
	connection: "current-connection",
	epoch: "current-epoch",
	editRevision: "1".repeat(32),
	repositoryId: "7",
	commit: "a".repeat(40),
	setupDigest: "b".repeat(64),
	configured: false,
};
const beforeHash = "c".repeat(64);
const changedHash = "d".repeat(64);
const unauthorized = "Only owners and admins can configure an evaluation";

function fixture(demoteOn: "installation" | "draft" | null) {
	let isAdmin = true;
	const calls: string[] = [];
	const registry = {
		checkEvaluationInstallation: vi.fn(async () => {
			calls.push("installation");
			await Promise.resolve();
			if (demoteOn === "installation") isAdmin = false;
			return true;
		}),
		getEvaluationExpectationSource: vi.fn(async () => {
			calls.push("draft");
			await Promise.resolve();
			if (demoteOn === "draft") isAdmin = false;
			return source;
		}),
		setEvaluationExpectation: vi.fn(async () => {
			calls.push("write");
			return true;
		}),
	};
	const assertAuthority = vi.fn(async () => {
		calls.push("authority");
		if (!isAdmin) throw new Error(unauthorized);
	});
	return { registry, calls, assertAuthority };
}

it("rechecks the actor after the last Registry installation check before dispatching a write", async () => {
	const { registry, calls, assertAuthority } = fixture("installation");
	const result = finalizeEvaluationExpectation({
		registry,
		source,
		runId: "run",
		editRevision: source.editRevision,
		path: "test.txt",
		observed: { hashes: { beforeHash, expectedHash: changedHash } },
		assertAuthority,
	});
	await expect(result).rejects.toThrow(unauthorized);
	expect(calls).toEqual(["installation", "authority"]);
	expect(registry.setEvaluationExpectation).not.toHaveBeenCalled();
});

it.each([
	{ hashes: { beforeHash, expectedHash: beforeHash } },
	{ failure: new Error("Synthetic error dependent on source content") },
	{ validationError: "Enter a safe repository file path." },
])(
	"rechecks the actor after the final draft read before returning an edit error",
	async (observed) => {
		const { registry, calls, assertAuthority } = fixture("draft");
		const result = finalizeEvaluationExpectation({
			registry,
			source,
			runId: "run",
			editRevision: source.editRevision,
			path: "test.txt",
			observed,
			assertAuthority,
		});
		await expect(result).rejects.toThrow(unauthorized);
		expect(calls).toEqual(["installation", "draft", "authority"]);
		expect(registry.setEvaluationExpectation).not.toHaveBeenCalled();
	},
);

it.each([
	[beforeHash, false],
	[changedHash, false],
	[beforeHash, true],
	[changedHash, true],
])(
	"uses the same verification error when the Registry no longer permits the edit",
	async (expectedHash, rejectWrite) => {
		const { registry, assertAuthority } = fixture(null);
		assertAuthority.mockImplementation(async () => {
			await Promise.resolve();
			if (rejectWrite) {
				registry.setEvaluationExpectation.mockRejectedValue(new Error("Fixture move refusal"));
			} else {
				registry.setEvaluationExpectation.mockResolvedValue(false);
			}
		});
		const result = finalizeEvaluationExpectation({
			registry,
			source,
			runId: "run",
			editRevision: source.editRevision,
			path: "test.txt",
			observed: { hashes: { beforeHash, expectedHash } },
			assertAuthority,
		});
		await expect(result).rejects.toThrow(EVALUATION_FILE_RETRY);
		expect(assertAuthority).toHaveBeenCalledOnce();
		expect(registry.setEvaluationExpectation).toHaveBeenCalledTimes(
			expectedHash === beforeHash ? 0 : 1,
		);
	},
);
