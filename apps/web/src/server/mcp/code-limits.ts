/**
 * The limits on reading code over MCP (AGT-324), by person across every client they use: calls a
 * minute and a day, calls a minute on one repository by everyone together, and bytes of code a
 * day. Client attribution stays in the audit row. Each is counted where the deployment keeps its
 * rate limits, and a limit that cannot be counted refuses (`consumeStrictly`).
 */
import type { Decision, Rule } from "../rate-limit/gcra";

/** Reads of code one person may make over MCP, whichever clients they use. */
export const CODE_MCP_CALLS_PER_PERSON: Rule[] = [
	{ window: 60, max: 120 },
	{ window: 24 * 60 * 60, max: 3000 },
];
/** Reads of one repository's code, by everyone together. */
export const CODE_MCP_CALLS_PER_REPOSITORY: Rule[] = [{ window: 60, max: 600 }];
/** Bytes of code or diff one person may be answered with in a day: 50 MiB. */
export const CODE_MCP_BYTES_PER_PERSON = 50 * 1024 * 1024;
export const CODE_MCP_BYTE_RULES: Rule[] = [
	{ window: 24 * 60 * 60, max: CODE_MCP_BYTES_PER_PERSON },
];

/** Counts `cost` units against `key`; throws when the count cannot be kept. */
export type CountStrictly = (key: string, rules: Rule[], cost: number) => Promise<Decision>;

export interface CodeLimits {
	/** One call by this person. */
	call(userId: string): Promise<Decision>;
	/** One call on this repository, by anyone. */
	repository(workspaceId: string, repositoryId: string): Promise<Decision>;
	/** `bytes` more of code for this person, charged before they are answered. */
	bytes(userId: string, bytes: number): Promise<Decision>;
}

const ALLOWED: Decision = { allowed: true, retryAfter: null };

export function codeLimits(count: CountStrictly): CodeLimits {
	return {
		call: (userId) => count(`code-mcp-person:${userId}`, CODE_MCP_CALLS_PER_PERSON, 1),
		repository: (workspaceId, repositoryId) =>
			count(`code-mcp-repository:${workspaceId}:${repositoryId}`, CODE_MCP_CALLS_PER_REPOSITORY, 1),
		bytes: (userId, bytes) =>
			bytes <= 0
				? Promise.resolve(ALLOWED)
				: count(`code-mcp-bytes:${userId}`, CODE_MCP_BYTE_RULES, bytes),
	};
}
