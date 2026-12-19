/**
 * Audit and limits for reading code over MCP (AGT-324). Every code tool runs through
 * `observeCodeRead`, which counts the call against the caller's allowance before anything is read
 * and writes one audit row after, whatever the outcome. The row names who read which repository at
 * which commits and how much, never a path, content, a token or GitHub's error text: it is evidence
 * of reading, not a copy of what was read.
 */
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { Decision } from "../rate-limit/gcra";
import type { CodeLimits } from "./code-limits";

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

/** `unavailable`: the limits could not be counted, so the read was refused rather than let through. */
export type CodeRefusal = "limit" | "access" | "input" | "unavailable";

/**
 * The tool's last check, asked after the answer's bytes are charged and just before its row is
 * written: false ends the call as a refusal of access, and a throw as an error.
 */
export type CodeRelease = () => Promise<boolean>;

/** What a code tool hands back: the MCP answer, and what the audit row should say about it. */
export type CodeReadOutcome =
	| { kind: "read"; result: CallToolResult; record: CodeReadRecord; release?: CodeRelease }
	| { kind: "refused"; refusal: CodeRefusal; record?: CodeReadRecord }
	| { kind: "error"; record: CodeReadRecord; release?: CodeRelease };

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
	limits: CodeLimits;
	write: (row: CodeAuditRow) => Promise<void>;
	now?: () => number;
}

/** The same words for every refusal of access, whether the repository exists or not. */
export const CODE_NOT_FOUND = "Repository not found, or not open to you for MCP.";
const REFUSALS: Record<CodeRefusal, string> = {
	limit: "Rate limit exceeded for reading code over MCP.",
	access: CODE_NOT_FOUND,
	input: "That request cannot be read.",
	unavailable: "Code reading is paused: its limits cannot be checked just now. Try again later.",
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

/** A limit's answer, with when to come back as a typed `retry_after` in seconds. */
function limited(retryAfter: number | null): CallToolResult {
	const after = Math.max(1, retryAfter ?? 60);
	return {
		content: [{ type: "text", text: `${REFUSALS.limit} Try again in ${after} seconds.` }],
		structuredContent: { error: "rate_limited", retry_after: after },
		isError: true,
	};
}

/** What an answer weighs against the byte budget: everything the client is sent. */
export function answerBytes(result: CallToolResult): number {
	return new TextEncoder().encode(
		JSON.stringify({ content: result.content, structuredContent: result.structuredContent }),
	).length;
}

/** A decision, or null when the limit could not be counted. */
async function counted(decide: () => Promise<Decision>): Promise<Decision | null> {
	try {
		return await decide();
	} catch (error) {
		console.error("code MCP: limits unavailable, refusing", error);
		return null;
	}
}

/**
 * Handed to a tool so it counts the call against the repository as soon as it knows which one the
 * caller may read; false means it must answer `{ kind: "refused", refusal: "limit" }`. The person
 * was already counted once for this call: the gate counts only the repository.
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
			// The charge as the ledger took it, whole: the row is evidence of how much left.
			bytes: Math.max(0, Math.trunc(about?.bytes ?? 0)),
			outcome,
			refusal,
			status: statusOf(about?.status),
			createdAt,
			finishedAt: now(),
		});

	const call = await counted(() => deps.limits.call(reader.userId));
	if (!call) {
		await record("refused", "unavailable", undefined);
		return failure(REFUSALS.unavailable);
	}
	if (!call.allowed) {
		await record("refused", "limit", undefined);
		return limited(call.retryAfter);
	}
	// What the repository's gate decided, so a refusal says why and when to come back.
	let gated: Decision | null | undefined;
	let outcome: CodeReadOutcome;
	try {
		outcome = await read(async (repositoryId) => {
			if (!reader.workspaceId) return false;
			const workspaceId = reader.workspaceId;
			gated = await counted(() => deps.limits.repository(workspaceId, repositoryId));
			return gated?.allowed === true;
		});
	} catch {
		await record("error", null, undefined);
		return failure(ERROR);
	}
	if (outcome.kind === "refused" && outcome.refusal === "limit") {
		if (gated === null) {
			await record("refused", "unavailable", outcome.record);
			return failure(REFUSALS.unavailable);
		}
		await record("refused", "limit", outcome.record);
		return limited(gated?.retryAfter ?? null);
	}
	/**
	 * The tool's last check, once nothing is left to wait for but the row: an answer withheld here
	 * is recorded as such, with no bytes, since none were sent.
	 */
	const withheld = async (about: CodeReadRecord, release?: CodeRelease) => {
		if (!release) return null;
		let allowed: boolean;
		try {
			allowed = await release();
		} catch {
			await record("error", null, { ...about, bytes: 0 });
			return failure(ERROR);
		}
		if (allowed) return null;
		await record("refused", "access", { ...about, bytes: 0 });
		return failure(REFUSALS.access);
	};
	if (outcome.kind === "read" && !outcome.result.isError) {
		// Charged before a byte is answered; parallel reads are decided one at a time where they
		// are counted, so together they cannot pass the budget.
		const bytes = answerBytes(outcome.result);
		const spent = await counted(() => deps.limits.bytes(reader.userId, bytes));
		if (!spent) {
			await record("refused", "unavailable", { ...outcome.record, bytes: 0 });
			return failure(REFUSALS.unavailable);
		}
		if (!spent.allowed) {
			await record("refused", "limit", { ...outcome.record, bytes: 0 });
			return limited(spent.retryAfter);
		}
		const refused = await withheld(outcome.record, outcome.release);
		if (refused) return refused;
		await record("success", null, { ...outcome.record, bytes });
		return outcome.result;
	}
	if (outcome.kind !== "refused") {
		const refused = await withheld(outcome.record, outcome.release);
		if (refused) return refused;
	}
	switch (outcome.kind) {
		case "read":
			await record(outcome.result.isError ? "error" : "success", null, outcome.record);
			return outcome.result;
		case "refused":
			// A refusal sends nothing, whatever the tool had counted before it.
			await record("refused", outcome.refusal, outcome.record && { ...outcome.record, bytes: 0 });
			return failure(REFUSALS[outcome.refusal]);
		case "error":
			await record("error", null, outcome.record);
			return failure(ERROR);
	}
}
