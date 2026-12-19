import { describe, expect, it } from "vitest";
import {
	CODE_ANSWER_BYTES,
	CODE_NOT_FOUND,
	type CodeAuditRow,
	type CodeReader,
	observeCodeRead,
} from "./code-audit";

const reader: CodeReader = {
	userId: "user-1",
	clientId: "client-1",
	consentId: "consent-1",
	workspaceId: "workspace-1",
};
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

function harness(options: { allow?: boolean; allowRepository?: boolean } = {}) {
	const rows: CodeAuditRow[] = [];
	const counted: string[] = [];
	return {
		rows,
		counted,
		deps: {
			allow: async () => {
				counted.push("user");
				return options.allow ?? true;
			},
			allowRepository: async (_: CodeReader, repositoryId: string) => {
				counted.push(`repository:${repositoryId}`);
				return options.allowRepository ?? true;
			},
			write: async (row: CodeAuditRow) => {
				rows.push(row);
			},
			now: () => 1_000,
		},
	};
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

describe("observeCodeRead", () => {
	it("counts the person first, then the repository the tool names, and records the read", async () => {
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
		expect(counted).toEqual(["user", "repository:repo-1"]);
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
				bytes: 4,
				outcome: "success",
				refusal: null,
				status: null,
				createdAt: 1_000,
				finishedAt: 1_000,
			},
		]);
	});

	it("refuses over the person's allowance before reading anything, and records it", async () => {
		const { deps, rows } = harness({ allow: false });
		let read = false;
		const result = await observeCodeRead(deps, reader, "read_file", async () => {
			read = true;
			return { kind: "read", result: text("secret"), record: { repositoryId: "repo-1" } };
		});
		expect(read).toBe(false);
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result)).toContain("Rate limit exceeded");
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

	it("records nothing but commits, numbers and a bounded size about what was read", async () => {
		const { deps, rows } = harness();
		await observeCodeRead(deps, reader, `read_file${"x".repeat(200)}`, async () => ({
			kind: "read",
			result: text("ok"),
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
			bytes: CODE_ANSWER_BYTES * 4,
			status: null,
		});
		expect(row?.tool).toHaveLength(64);
		expect(Object.keys(row ?? {})).not.toContain("path");
	});

	it("lets the tool refuse when the repository is over its allowance", async () => {
		const { deps, rows } = harness({ allowRepository: false });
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
});
