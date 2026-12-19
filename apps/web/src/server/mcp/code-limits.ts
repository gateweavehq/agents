/**
 * The limits on reading code over MCP (AGT-324), by person across every client they use: calls a
 * minute and a day, calls a minute on one repository by everyone together, and bytes of code a
 * UTC day. Client attribution stays in the audit row. Each is counted where the deployment keeps its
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
/** Bytes of code or diff one person may be answered with in a UTC day: 50 MiB. */
export const CODE_MCP_BYTES_PER_PERSON = 50 * 1024 * 1024;

const DAY = 24 * 60 * 60 * 1000;

/** The UTC day `now` falls in, and the instant the next one starts. */
export function utcDayOf(now: number): { day: string; resetAt: number } {
	const start = Math.floor(now / DAY) * DAY;
	return { day: new Date(start).toISOString().slice(0, 10), resetAt: start + DAY };
}

/** Counts one call against `key`; throws when the count cannot be kept. */
export type CountStrictly = (key: string, rules: Rule[]) => Promise<Decision>;
/** Spends `cost` of a budget of `max` that lasts until `resetAt`; throws when it cannot be kept. */
export type SpendStrictly = (
	key: string,
	max: number,
	cost: number,
	resetAt: number,
) => Promise<Decision>;

export interface CodeLimits {
	/** One call by this person. */
	call(userId: string): Promise<Decision>;
	/** One call on this repository, by anyone. */
	repository(workspaceId: string, repositoryId: string): Promise<Decision>;
	/** `bytes` more of code for this person today (UTC), charged before they are answered. */
	bytes(userId: string, bytes: number): Promise<Decision>;
}

const ALLOWED: Decision = { allowed: true, retryAfter: null };

export function codeLimits(
	count: CountStrictly,
	spend: SpendStrictly,
	now: () => number = Date.now,
): CodeLimits {
	return {
		call: (userId) => count(`code-mcp-person:${userId}`, CODE_MCP_CALLS_PER_PERSON),
		repository: (workspaceId, repositoryId) =>
			count(`code-mcp-repository:${workspaceId}:${repositoryId}`, CODE_MCP_CALLS_PER_REPOSITORY),
		bytes: (userId, bytes) => {
			if (bytes <= 0) return Promise.resolve(ALLOWED);
			// A ledger per person per UTC day: a refilling allowance would let a day hold more.
			const { day, resetAt } = utcDayOf(now());
			return spend(`code-mcp-bytes:${userId}:${day}`, CODE_MCP_BYTES_PER_PERSON, bytes, resetAt);
		},
	};
}
