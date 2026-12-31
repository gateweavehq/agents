/**
 * The sandbox of a case run: the repository detached at the case's commit, and nothing that leaves
 * it. These are the two halves `RunnerSandbox` (`./sandbox.ts`) applies, apart from the container.
 */
import type { GitAccess } from "./outbound";

/** Git in the checkout. */
type Git = (args: string[]) => Promise<{ exitCode: number; output: string }>;

export const CASE_PUSH_REFUSED = "A case run cannot push: it publishes nothing.";

/**
 * What `SandboxOutbound` lets git reach. A pinned sandbox never has a push window, whatever opened
 * one, and a write token is minted only for a request a window lets through.
 */
export function gitAccess<R>(
	repository: R,
	push: GitAccess["push"],
	pinned: boolean,
): { repository: R; push: GitAccess["push"] } {
	return { repository, push: pinned ? null : push };
}

/** Checks out `commit`, detached. It is `gone` when GitHub no longer has it. */
export async function checkoutPinned(
	git: Git,
	commit: string,
): Promise<{ ok: true } | { error: string; gone?: true }> {
	const fetched = await git(["fetch", "--quiet", "origin", commit]);
	if (fetched.exitCode !== 0) {
		if (/not our ref|couldn't find remote ref/i.test(fetched.output)) {
			return { error: "GitHub no longer has the case's commit.", gone: true };
		}
		return { error: `The case's commit could not be fetched.\n${fetched.output}` };
	}
	const switched = await git(["checkout", "--quiet", "--detach", commit]);
	const head = switched.exitCode === 0 ? await git(["rev-parse", "--verify", "HEAD"]) : switched;
	if (head.exitCode !== 0 || head.output.trim() !== commit) {
		return { error: `The case's commit could not be checked out.\n${head.output}` };
	}
	return { ok: true };
}
