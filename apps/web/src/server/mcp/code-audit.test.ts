import { describe, expect, it } from "vitest";
import { LocalLimiter, type Rule } from "../rate-limit/gcra";
import { LocalLedger } from "../rate-limit/ledger";
import {
	answerBytes,
	CODE_ANSWER_BYTES,
	CODE_NOT_FOUND,
	type CodeAuditRow,
	type CodeReader,
	observeCodeRead,
} from "./code-audit";
import {
	CODE_MCP_BYTES_PER_PERSON,
	CODE_MCP_CALLS_PER_PERSON,
	CODE_MCP_CALLS_PER_REPOSITORY,
	type CountStrictly,
	codeLimits,
	type SpendStrictly,
	utcDayOf,
} from "./code-limits";

const reader: CodeReader = {
	userId: "user-1",
	clientId: "client-1",
	consentId: "consent-1",
	workspaceId: "workspace-1",
};
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

type Limit = "exhausted" | "broken";

/**
 * The real limits (`codeLimits`) over the real GCRA counters, in memory instead of the Durable
 * Object, on a clock the test moves. Nothing about an allowance is mocked: `exhausted` spends it
 * the way calls would, and `broken` makes counting throw, as an unreachable object does.
 */
function harness(
	options: { person?: Limit; repository?: Limit; bytes?: Limit; onSpend?: () => void } = {},
) {
	const rows: CodeAuditRow[] = [];
	const counted: string[] = [];
	const counters = new LocalLimiter();
	const ledgers = new LocalLedger();
	// 01:00 UTC on 19 December 2026.
	const clock = { now: Date.UTC(2026, 11, 19, 1) };
	const kindOf = (key: string) =>
		key.startsWith("code-mcp-person:")
			? options.person
			: key.startsWith("code-mcp-repository:")
				? options.repository
				: options.bytes;
	const count: CountStrictly = async (key, rules) => {
		counted.push(key);
		if (kindOf(key) === "broken") throw new Error("Durable Object unavailable");
		return counters.consume(key, rules, clock.now);
	};
	const spend: SpendStrictly = async (key, max, cost, resetAt) => {
		counted.push(`${key}=${cost}`);
		options.onSpend?.();
		if (kindOf(key) === "broken") throw new Error("Durable Object unavailable");
		return ledgers.spend(key, max, cost, resetAt, clock.now);
	};
	const limits = codeLimits(count, spend, () => clock.now);
	const exhaust = (key: string, rules: Rule[]) => {
		while (counters.consume(key, rules, clock.now).allowed);
	};
	if (options.person === "exhausted")
		exhaust(`code-mcp-person:${reader.userId}`, CODE_MCP_CALLS_PER_PERSON);
	if (options.repository === "exhausted")
		exhaust("code-mcp-repository:workspace-1:repo-1", CODE_MCP_CALLS_PER_REPOSITORY);
	if (options.bytes === "exhausted") {
		const { day, resetAt } = utcDayOf(clock.now);
		const key = `code-mcp-bytes:${reader.userId}:${day}`;
		ledgers.spend(key, CODE_MCP_BYTES_PER_PERSON, CODE_MCP_BYTES_PER_PERSON, resetAt, clock.now);
	}
	return {
		rows,
		counted,
		clock,
		limits,
		deps: {
			limits,
			write: async (row: CodeAuditRow) => {
				rows.push(row);
			},
			now: () => 1_000,
		},
	};
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

describe("observeCodeRead", () => {
	it("counts the person once, the repository once and the answer's bytes, then records the read", async () => {
		const { deps, rows, counted } = harness();
		const result = await observeCodeRead(deps, reader, "read_pull_request", async (gate) => {
			expect(await gate("repo-1")).toBe(true);
			return {
				kind: "read",
				result: text("diff"),
				record: {
					repositoryId: "repo-1",
					pullRequest: 516,
					headSha: HEAD,
					baseSha: BASE,
					bytes: 4,
				},
			};
		});
		expect(result).toEqual(text("diff"));
		const bytes = answerBytes(text("diff"));
		expect(counted).toEqual([
			"code-mcp-person:user-1",
			"code-mcp-repository:workspace-1:repo-1",
			`code-mcp-bytes:user-1:2026-12-19=${bytes}`,
		]);
		expect(rows).toEqual([
			{
				id: expect.stringMatching(/^[0-9a-f-]{36}$/),
				userId: "user-1",
				clientId: "client-1",
				consentId: "consent-1",
				workspaceId: "workspace-1",
				repositoryId: "repo-1",
				tool: "read_pull_request",
				pullRequest: 516,
				headSha: HEAD,
				baseSha: BASE,
				bytes,
				outcome: "success",
				refusal: null,
				status: null,
				createdAt: 1_000,
				finishedAt: 1_000,
			},
		]);
	});

	it("refuses over the person's allowance before reading anything, and records it", async () => {
		const { deps, rows } = harness({ person: "exhausted" });
		let read = false;
		const result = await observeCodeRead(deps, reader, "read_file", async () => {
			read = true;
			return { kind: "read", result: text("secret"), record: { repositoryId: "repo-1" } };
		});
		expect(read).toBe(false);
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result)).toContain("Rate limit exceeded");
		expect(result.structuredContent).toEqual({
			error: "rate_limited",
			retry_after: expect.any(Number),
		});
		expect(rows).toMatchObject([{ outcome: "refused", refusal: "limit", repositoryId: null }]);
	});

	it("answers every refusal of access with the same words", async () => {
		const { deps, rows } = harness();
		const result = await observeCodeRead(deps, reader, "read_file", async () => ({
			kind: "refused",
			refusal: "access",
		}));
		expect(result).toEqual({ content: [{ type: "text", text: CODE_NOT_FOUND }], isError: true });
		expect(rows).toMatchObject([{ outcome: "refused", refusal: "access" }]);
	});

	it("keeps GitHub's words and the tool's exception out of the answer and the row", async () => {
		const { deps, rows } = harness();
		const thrown = await observeCodeRead(deps, reader, "read_file", async () => {
			throw new Error("token ghs_secret for src/private/keys.ts: Bad credentials");
		});
		const failed = await observeCodeRead(deps, reader, "read_file", async () => ({
			kind: "error",
			record: { repositoryId: "repo-1", status: 502 },
		}));
		for (const answer of [thrown, failed]) {
			expect(answer.isError).toBe(true);
			expect(JSON.stringify(answer)).not.toMatch(/ghs_|keys\.ts|credentials/);
		}
		expect(JSON.stringify(rows)).not.toMatch(/ghs_|keys\.ts|credentials/);
		expect(rows).toMatchObject([
			{ outcome: "error", status: null },
			{ outcome: "error", status: 502, repositoryId: "repo-1" },
		]);
	});

	it("records nothing but commits, numbers and the size charged for what was read", async () => {
		const { deps, rows, counted } = harness();
		// The size recorded is what the ledger charged, whole, not what the tool claims.
		const result = text("x".repeat(CODE_ANSWER_BYTES * 5));
		await observeCodeRead(deps, reader, `read_file${"x".repeat(200)}`, async () => ({
			kind: "read",
			result,
			record: {
				repositoryId: "repo-1",
				pullRequest: -3,
				headSha: "main",
				baseSha: "src/private/keys.ts",
				bytes: CODE_ANSWER_BYTES * 100,
				status: 9999,
			},
		}));
		const [row] = rows;
		expect(row).toMatchObject({
			pullRequest: null,
			headSha: null,
			baseSha: null,
			bytes: answerBytes(result),
			status: null,
		});
		expect(answerBytes(result)).toBeGreaterThan(CODE_ANSWER_BYTES * 5);
		expect(counted).toContain(`code-mcp-bytes:${reader.userId}:2026-12-19=${answerBytes(result)}`);
		expect(row?.tool).toHaveLength(64);
		expect(Object.keys(row ?? {})).not.toContain("path");
	});

	it("asks the tool's last check after the bytes are charged, and records a refusal with no bytes", async () => {
		// Access is taken away while the byte budget is being charged, after the tool's own read.
		let revoked = false;
		const { deps, rows, counted } = harness({
			onSpend: () => {
				revoked = true;
			},
		});
		const asked: number[] = [];
		const result = await observeCodeRead(deps, reader, "read_file", async () => ({
			kind: "read",
			result: text("export const secret = 1;"),
			record: { repositoryId: "repo-1", headSha: HEAD, bytes: 24 },
			release: async () => {
				asked.push(counted.length);
				return !revoked;
			},
		}));
		expect(result).toEqual({ content: [{ type: "text", text: CODE_NOT_FOUND }], isError: true });
		expect(JSON.stringify(result)).not.toContain("secret");
		// Asked once, after the charge.
		expect(asked).toEqual([2]);
		expect(rows).toMatchObject([
			{ outcome: "refused", refusal: "access", repositoryId: "repo-1", headSha: HEAD, bytes: 0 },
		]);

		// A check that throws withholds the answer too, as an error.
		const broken = harness();
		const failed = await observeCodeRead(broken.deps, reader, "read_file", async () => ({
			kind: "read",
			result: text("export const secret = 1;"),
			record: { repositoryId: "repo-1", bytes: 24 },
			release: async () => {
				throw new Error("D1 unavailable");
			},
		}));
		expect(failed.isError).toBe(true);
		expect(JSON.stringify(failed)).not.toContain("secret");
		expect(broken.rows).toMatchObject([{ outcome: "error", bytes: 0 }]);
	});

	it("asks the last check of an error too, and keeps the error when access holds", async () => {
		const { deps, rows } = harness();
		const gone = await observeCodeRead(deps, reader, "read_pull_request", async () => ({
			kind: "error",
			record: { repositoryId: "repo-1", pullRequest: 5, status: 502 },
			release: async () => false,
		}));
		expect(gone).toEqual({ content: [{ type: "text", text: CODE_NOT_FOUND }], isError: true });
		const held = await observeCodeRead(deps, reader, "read_pull_request", async () => ({
			kind: "error",
			record: { repositoryId: "repo-1", pullRequest: 5, status: 502 },
			release: async () => true,
		}));
		expect(JSON.stringify(held)).toContain("GitHub could not be read");
		expect(rows).toMatchObject([
			{ outcome: "refused", refusal: "access", pullRequest: 5, bytes: 0 },
			{ outcome: "error", status: 502 },
		]);
	});

	it("records no bytes for any refusal, whatever the tool had counted", async () => {
		const { deps, rows } = harness();
		await observeCodeRead(deps, reader, "read_pull_request_diff", async () => ({
			kind: "refused",
			refusal: "access",
			record: { repositoryId: "repo-1", pullRequest: 5, headSha: HEAD, bytes: 90_000 },
		}));
		expect(rows).toMatchObject([
			{ outcome: "refused", refusal: "access", repositoryId: "repo-1", pullRequest: 5, bytes: 0 },
		]);
	});

	it("lets the tool refuse when the repository is over its allowance", async () => {
		const { deps, rows } = harness({ repository: "exhausted" });
		const result = await observeCodeRead(deps, reader, "read_pull_request", async (gate) =>
			(await gate("repo-1"))
				? { kind: "read", result: text("diff"), record: { repositoryId: "repo-1" } }
				: { kind: "refused", refusal: "limit", record: { repositoryId: "repo-1" } },
		);
		expect(JSON.stringify(result)).toContain("Rate limit exceeded");
		expect(rows).toMatchObject([{ outcome: "refused", refusal: "limit", repositoryId: "repo-1" }]);
	});

	it("records an answer the tool marked as an error as an error", async () => {
		const { deps, rows } = harness();
		await observeCodeRead(deps, reader, "read_file", async () => ({
			kind: "read",
			result: { ...text("too large"), isError: true },
			record: { repositoryId: "repo-1" },
		}));
		expect(rows).toMatchObject([{ outcome: "error" }]);
	});

	it("counts one person across every client they use, and no one else", async () => {
		const { deps } = harness();
		const read = (who: CodeReader) =>
			observeCodeRead(deps, who, "read_file", async () => ({
				kind: "read",
				result: text("ok"),
				record: { repositoryId: null },
			}));
		const other = { ...reader, clientId: "client-2" };
		const [perMinute] = CODE_MCP_CALLS_PER_PERSON;
		for (let call = 0; call < (perMinute?.max ?? 0); call++) {
			expect((await read(call % 2 ? other : reader)).isError).toBeFalsy();
		}
		expect((await read(other)).isError).toBe(true);
		expect((await read(reader)).isError).toBe(true);
		expect((await read({ ...reader, userId: "user-2" })).isError).toBeFalsy();
	});

	it("refuses when the limits cannot be counted, whichever one it is", async () => {
		for (const broken of ["person", "repository", "bytes"] as const) {
			const { deps, rows } = harness({ [broken]: "broken" });
			const result = await observeCodeRead(deps, reader, "read_file", async (gate) =>
				(await gate("repo-1"))
					? { kind: "read", result: text("secret"), record: { repositoryId: "repo-1" } }
					: { kind: "refused", refusal: "limit", record: { repositoryId: "repo-1" } },
			);
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result)).not.toContain("secret");
			expect(JSON.stringify(result)).toContain("limits cannot be checked");
			expect(rows).toMatchObject([{ outcome: "refused", refusal: "unavailable", bytes: 0 }]);
		}
	});

	it("charges the byte budget before answering, to the byte", async () => {
		const { deps, limits, rows } = harness();
		const answer = text("y".repeat(1000));
		const size = answerBytes(answer);
		// Spend all but one answer's worth, then the answer fits exactly and a byte more does not.
		expect((await limits.bytes(reader.userId, CODE_MCP_BYTES_PER_PERSON - size)).allowed).toBe(
			true,
		);
		const read = () =>
			observeCodeRead(deps, reader, "read_file", async () => ({
				kind: "read",
				result: answer,
				record: { repositoryId: null },
			}));
		expect(await read()).toEqual(answer);
		const over = await read();
		expect(JSON.stringify(over)).not.toContain("yyyy");
		expect(over.structuredContent).toEqual({
			error: "rate_limited",
			retry_after: expect.any(Number),
		});
		expect(rows).toMatchObject([
			{ outcome: "success", bytes: size },
			{ outcome: "refused", refusal: "limit", bytes: 0 },
		]);
	});

	it("lets parallel reads at the limit through no further than the limit", async () => {
		const { deps } = harness();
		const [perMinute] = CODE_MCP_CALLS_PER_PERSON;
		const max = perMinute?.max ?? 0;
		const results = await Promise.all(
			Array.from({ length: max + 30 }, () =>
				observeCodeRead(deps, reader, "read_file", async () => ({
					kind: "read",
					result: text("ok"),
					record: { repositoryId: null },
				})),
			),
		);
		expect(results.filter((result) => !result.isError)).toHaveLength(max);
	});

	it("refuses an answer whose bytes are over a spent budget, and says when to come back", async () => {
		const { deps, rows } = harness({ bytes: "exhausted" });
		const result = await observeCodeRead(deps, reader, "read_file", async () => ({
			kind: "read",
			result: text("z".repeat(4096)),
			record: { repositoryId: null },
		}));
		expect(JSON.stringify(result)).not.toContain("zzzz");
		expect((result.structuredContent as { retry_after: number }).retry_after).toBeGreaterThan(0);
		expect(rows).toMatchObject([{ outcome: "refused", refusal: "limit", bytes: 0 }]);
	});

	it("keeps the byte budget to the UTC day: nothing refills before midnight", async () => {
		const { deps, limits, clock } = harness();
		const thirtyTwo = 32 * 1024 * 1024;
		expect((await limits.bytes(reader.userId, thirtyTwo)).allowed).toBe(true);
		// Twelve hours later, a refilling allowance would have taken it; the ledger does not.
		clock.now = Date.UTC(2026, 11, 19, 13);
		const later = await limits.bytes(reader.userId, thirtyTwo);
		expect(later).toEqual({ allowed: false, retryAfter: 11 * 60 * 60 });
		const read = () =>
			observeCodeRead(deps, reader, "read_file", async () => ({
				kind: "read",
				result: text("q".repeat(20 * 1024 * 1024)),
				record: { repositoryId: null },
			}));
		expect((await read()).structuredContent).toEqual({
			error: "rate_limited",
			retry_after: 11 * 60 * 60,
		});
		// A millisecond into the next day, the same read passes.
		clock.now = Date.UTC(2026, 11, 20) + 1;
		expect((await read()).isError).toBeFalsy();
	});
});
