/**
 * Audit and limits for reading code over MCP (AGT-324). Every code tool runs through
 * `observeCodeRead`, which counts the call against the caller's allowance before anything is read
 * and writes one audit row after, whatever the outcome. The row names who read which repository at
 * which commits and how much, never a path, content, a token or GitHub's error text: it is evidence
 * of reading, not a copy of what was read.
 */
import type { CallToolResult } from "@modelcontextprotocol/server";

/** The most bytes of code or diff one answer may hold; the rest comes through a cursor. */
export const CODE_ANSWER_BYTES = 96 * 1024;

/** Who is reading, as the verified token and the D1 membership say. */
export interface CodeReader {
	userId: string;
	clientId: string;
	consentId: string | null;
	workspaceId: string | null;
}

/** What a tool read, for the audit row. Commits are 40 hex digits; anything else is dropped. */
export interface CodeReadRecord {
	repositoryId: string | null;
	pullRequest?: number | null;
	headSha?: string | null;
	baseSha?: string | null;
	bytes?: number;
	/** GitHub's HTTP status, for an error that came from GitHub. */
	status?: number | null;
}

export type CodeRefusal = "limit" | "access" | "input";

/** What a code tool hands back: the MCP answer, and what the audit row should say about it. */
export type CodeReadOutcome =
	| { kind: "read"; result: CallToolResult; record: CodeReadRecord }
	| { kind: "refused"; refusal: CodeRefusal; record?: CodeReadRecord }
	| { kind: "error"; record: CodeReadRecord };

export interface CodeAuditRow {
	id: string;
	userId: string;
	clientId: string;
	consentId: string | null;
	workspaceId: string | null;
	repositoryId: string | null;
	tool: string;
	pullRequest: number | null;
	headSha: string | null;
	baseSha: string | null;
	bytes: number;
	outcome: "success" | "error" | "refused";
	refusal: CodeRefusal | null;
	status: number | null;
	createdAt: number;
	finishedAt: number;
}

export interface CodeAuditDeps {
	/** Counts one call against the person; false when they are over their allowance. */
	allow: (reader: CodeReader) => Promise<boolean>;
	/** Counts one call against the repository it reads, once the tool knows which. */
	allowRepository: (reader: CodeReader, repositoryId: string) => Promise<boolean>;
	write: (row: CodeAuditRow) => Promise<void>;
	now?: () => number;
}

/** The same words for every refusal of access, whether the repository exists or not. */
export const CODE_NOT_FOUND = "Repository not found, or not open to you for MCP.";
const REFUSALS: Record<CodeRefusal, string> = {
	limit: "Rate limit exceeded for reading code over MCP. Try again later.",
	access: CODE_NOT_FOUND,
	input: "That request cannot be read.",
};
const ERROR = "GitHub could not be read just now. Try again later.";

const SHA = /^[0-9a-f]{40}$/;
const sha = (value: string | null | undefined) => (value && SHA.test(value) ? value : null);
const pullRequestOf = (value: number | null | undefined) =>
	typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
const statusOf = (value: number | null | undefined) =>
	typeof value === "number" && Number.isInteger(value) && value >= 100 && value < 600
		? value
		: null;

function failure(text: string): CallToolResult {
	return { content: [{ type: "text", text }], isError: true };
}

/**
 * Handed to a tool so it counts the call against the repository as soon as it knows which one the
 * caller may read; false means it must answer `{ kind: "refused", refusal: "limit" }`.
 */
export type RepositoryGate = (repositoryId: string) => Promise<boolean>;

/**
 * Runs one code tool: the allowance first, then the read, then the audit row. A tool that throws
 * is recorded as an error and answered with fixed words, so nothing GitHub said reaches the client
 * or the row.
 */
export async function observeCodeRead(
	deps: CodeAuditDeps,
	reader: CodeReader,
	tool: string,
	read: (gate: RepositoryGate) => Promise<CodeReadOutcome>,
): Promise<CallToolResult> {
	const now = deps.now ?? Date.now;
	const createdAt = now();
	const record = async (
		outcome: CodeAuditRow["outcome"],
		refusal: CodeRefusal | null,
		about: CodeReadRecord | undefined,
	) =>
		deps.write({
			id: crypto.randomUUID(),
			userId: reader.userId,
			clientId: reader.clientId,
			consentId: reader.consentId,
			workspaceId: reader.workspaceId,
			repositoryId: about?.repositoryId ?? null,
			tool: tool.slice(0, 64),
			pullRequest: pullRequestOf(about?.pullRequest),
			headSha: sha(about?.headSha),
			baseSha: sha(about?.baseSha),
			bytes: Math.max(0, Math.min(Math.trunc(about?.bytes ?? 0), CODE_ANSWER_BYTES * 4)),
			outcome,
			refusal,
			status: statusOf(about?.status),
			createdAt,
			finishedAt: now(),
		});

	if (!(await deps.allow(reader))) {
		await record("refused", "limit", undefined);
		return failure(REFUSALS.limit);
	}
	let outcome: CodeReadOutcome;
	try {
		outcome = await read((repositoryId) => deps.allowRepository(reader, repositoryId));
	} catch {
		await record("error", null, undefined);
		return failure(ERROR);
	}
	switch (outcome.kind) {
		case "read":
			await record(outcome.result.isError ? "error" : "success", null, outcome.record);
			return outcome.result;
		case "refused":
			await record("refused", outcome.refusal, outcome.record);
			return failure(REFUSALS[outcome.refusal]);
		case "error":
			await record("error", null, outcome.record);
			return failure(ERROR);
	}
}
