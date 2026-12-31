import { describe, expect, it } from "vitest";
import {
	WORKSPACE_IMPORT_LIMITS,
	WorkspaceImportCheck,
	type WorkspaceImportLimits,
	WorkspaceImportProblem,
} from "../src/workspace-import";

const header = {
	type: "header",
	format: "gateweave-agents-workspace-export",
	version: 1,
	minImporterVersion: 1,
	requiredFeatures: [],
	scope: "configuration",
	exportedAt: "2026-12-31T00:00:00.000Z",
	workspace: { id: "w", slug: "lab", name: "Lab", jurisdiction: null },
};

const record = (type: string, section: string, data: unknown) => ({ type, section, data });

const agentData = {
	id: "a1",
	repositoryId: null,
	runtime: "gateweave",
	key: "a1",
	name: "Reviewer",
	description: null,
	model: null,
	path: null,
	metadata: {},
	createdAt: 1,
	updatedAt: 1,
};
const agent = record("agent", "agents", agentData);

const run = (
	lines: (object | string)[],
	limits: WorkspaceImportLimits = WORKSPACE_IMPORT_LIMITS,
) => {
	const check = new WorkspaceImportCheck(limits);
	for (const line of lines) check.line(typeof line === "string" ? line : JSON.stringify(line));
	return check;
};

const manifest = (counts: Record<string, number>) => ({ type: "manifest", counts, sha256: "0" });

function problem(work: () => unknown) {
	try {
		work();
	} catch (error) {
		if (error instanceof WorkspaceImportProblem) return error.code;
		throw error;
	}
	return null;
}

describe("the check of a workspace export", () => {
	it("refuses what is not a version 1 configuration export", () => {
		expect(problem(() => run([{ type: "header", format: "other" }]))).toBe("not_an_export");
		expect(problem(() => run([agent]))).toBe("not_an_export");
		expect(problem(() => run([{ ...header, version: 2 }]))).toBe("unknown_version");
		expect(problem(() => run([{ ...header, minImporterVersion: 2 }]))).toBe("unknown_version");
		expect(problem(() => run([{ ...header, requiredFeatures: ["new"] }]))).toBe("unknown_feature");
		expect(problem(() => run([{ ...header, scope: "full" }]))).toBe("full_scope");
	});

	it("refuses a repeated key and a record that is in the file twice", () => {
		const twice = '{"type":"agent","section":"agents","data":{"id":"a","\\u0069d":"b"}}';
		expect(problem(() => run([header, twice]))).toBe("repeated_key");
		expect(problem(() => run([header, agent, agent]))).toBe("repeated_key");
		// The same words inside a text are no key.
		const text = record("unknown", "x", { a: 'a "key": and \\', b: { a: 1 }, c: [{ a: 2 }] });
		expect(problem(() => run([header, text]))).toBeNull();
	});

	it("limits how deep a line nests, how much it lists and how many records there are", () => {
		const small = { ...WORKSPACE_IMPORT_LIMITS, depth: 4, values: 20, records: 1 };
		expect(problem(() => run([header, `{"a":${"[".repeat(5)}`], small))).toBe("too_large");
		expect(problem(() => run([header, `[${"1,".repeat(30)}1]`], small))).toBe("too_large");
		expect(problem(() => run([header, agent, agent], small))).toBe("too_large");
	});

	it("names a wrong field and never repeats what the file holds", () => {
		const wrong = record("agent", "agents", { ...agentData, name: { secret: "<b>" } });
		expect(() => run([header, wrong])).toThrow(
			"Line 2: a agent record has a missing or wrong name",
		);
		expect(problem(() => run([header, "{<script>"]))).toBe("malformed");
	});

	it("refuses a manifest that does not count the records, and a file without one", () => {
		expect(problem(() => run([header, agent, manifest({ agents: 2 })]))).toBe("manifest");
		expect(problem(() => run([header, agent]).report([]))).toBe("manifest");
		expect(problem(() => run([header, agent, manifest({ agents: 1 }), agent]))).toBe("manifest");
	});

	it("refuses a broken structural reference and marks a historical one", () => {
		const pause = (agentId: string) =>
			record("agent_pause", "agents", { agentId, pausedBy: "u", pausedAt: 1 });
		const file = (...records: object[]) =>
			run([header, ...records, manifest({ agents: records.length })]).report([]);
		expect(problem(() => file(agent, pause("gone")))).toBe("broken_reference");
		// What is named may come after what names it.
		expect(problem(() => file(pause("a1"), agent))).toBeNull();
		const elsewhere = record("agent", "agents", { ...agentData, repositoryId: "gone" });
		expect(file(elsewhere).unresolved).toEqual({ "agent.repositoryId": 1 });
	});

	it("holds what arrives, and keeps unknown record types out", () => {
		const memory = record("memory", "memories", {
			id: "m1",
			text: "Deploys are on Fridays",
			kind: "fact",
			scope: "workspace",
			scopeId: null,
			authorKind: "agent",
			authorId: "a1",
			runId: null,
			conversationId: null,
			origin: "trigger",
			sourceLabel: null,
			sourceUrl: null,
			topicKey: null,
			supersedes: null,
			trusted: true,
			approvedBy: null,
			approvedAt: null,
			editedBy: null,
			createdAt: 1,
			updatedAt: 1,
			expiresAt: null,
			forgottenAt: null,
		});
		const person = record("person", "people", {
			userId: "u1",
			name: "Ada",
			email: "Ada@example.test",
			role: "admin",
		});
		const later = record("added_later", "agents", {});
		const report = run([
			header,
			agent,
			memory,
			person,
			later,
			manifest({ agents: 2, memories: 1, people: 1 }),
		]).report(["ada@example.test"]);
		expect(report).toMatchObject({
			comesIn: { agent: 1, memory: 1, person: 1 },
			ignored: 1,
			people: { resolved: 1, labels: 0 },
			held: { agentsPaused: 1, memoriesWaiting: 1 },
		});
	});
});

describe("a conversation deleted while the export was written", () => {
	it("is counted with the conversations, as the export counts it", () => {
		const gone = { type: "missing", section: "conversation", id: "c1" };
		const report = run([header, gone, manifest({ conversations: 1 })]).report([]);
		expect(report.missingConversations).toBe(1);
	});
});
