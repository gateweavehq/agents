import { describe, expect, it } from "vitest";
import {
	WORKSPACE_IMPORT_LIMITS,
	WorkspaceImportCheck,
	type WorkspaceImportLimits,
	WorkspaceImportProblem,
} from "../src/workspace-import";
import { ImportContentCollector, workspaceImportLimitsText } from "../src/workspace-import-plan";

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
		expect(() => run([header, agent, agent], small)).toThrow(
			"the file holds more than 1 records, the most one import reads",
		);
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
		// Each reference counts, also when several name the same record.
		const second = record("agent", "agents", { ...agentData, id: "a2", repositoryId: "gone" });
		expect(file(elsewhere, second).unresolved).toEqual({ "agent.repositoryId": 2 });
	});

	it("limits what the references of the whole file may take", () => {
		const blobs = ["b1", "b2", "b3"];
		const version = (number: number, files: string[]) =>
			record("asset_version", "assets", {
				assetId: "s1",
				version: number,
				hash: "h",
				commit: null,
				files: files.map((blob) => ({ path: blob, blob, size: 1 })),
				createdAt: 1,
			});
		const blob = (id: string) => record("blob", "assets", { id, size: 1, content: "x" });
		// Room for the asset and two blobs, over all lines together.
		const small = { ...WORKSPACE_IMPORT_LIMITS, referenceBytes: 3 * 100 };
		const [one, two, three] = blobs as [string, string, string];
		expect(problem(() => run([header, version(1, [one, two])], small))).toBeNull();
		expect(problem(() => run([header, version(1, blobs)], small))).toBe("too_large");
		expect(problem(() => run([header, version(1, [one, two]), version(2, [three])], small))).toBe(
			"too_large",
		);
		// A long key takes more, and one named again or already in the file takes nothing.
		expect(problem(() => run([header, version(1, ["b".repeat(64)])], small))).toBe("too_large");
		expect(
			problem(() => run([header, version(1, [one, two]), version(2, [one, two])], small)),
		).toBeNull();
		expect(problem(() => run([header, ...blobs.map(blob), version(1, blobs)], small))).toBeNull();
	});

	it("asks only for keys a workspace has and secrets a trigger has", () => {
		const definition = (agentId: string, provider: string) =>
			record("agent_definition", "agents", {
				agentId,
				provider,
				model: "m",
				instructionsAssetId: null,
				instructionsVersion: null,
				envSetAssetId: null,
				envSetVersion: null,
				sandbox: false,
				repositoryId: null,
				engine: "e",
				memory: false,
				files: 0,
				allowedTargets: [],
				anyTarget: false,
				outsideTasks: false,
			});
		const trigger = (id: string, schedule: unknown, pullRequest: unknown) =>
			record("trigger", "triggers", {
				id,
				name: id,
				prompt: "p",
				agentId: "a1",
				teamId: null,
				active: true,
				perDay: 1,
				events: null,
				label: null,
				assignee: null,
				assigneeName: null,
				perIssue: false,
				schedule,
				pullRequest,
				createdBy: "u",
				createdAt: 1,
				updatedAt: 1,
			});
		const report = run([
			header,
			agent,
			record("agent", "agents", { ...agentData, id: "a2" }),
			definition("a1", "anthropic"),
			definition("a2", "workers-ai"),
			trigger("webhook", null, 0),
			trigger("scheduled", { cron: "0 9 * * 1", timeZone: "UTC" }, 0),
			trigger("review", null, 1),
			manifest({ agents: 4, triggers: 3 }),
		]).report([]);
		expect(report.toDoAgain).toMatchObject({ providerKeys: ["anthropic"], triggers: 1 });
		expect(report.held.triggersInactive).toBe(3);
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

describe("the lengths of ids and names in a workspace export", () => {
	const of = (type: string, data: object) => () => run([header, record(type, "x", data)]);
	const found = { ...agentData, repositoryId: "r1", runtime: "claude-code" };

	it("refuses a longer one than the app writes, and names the place", () => {
		expect(of("agent", { ...agentData, name: "n".repeat(101) })).toThrow(
			"Line 2: the name of this agent record is longer than 100 characters",
		);
		expect(of("agent", { ...agentData, id: "a".repeat(65) })).toThrow(
			"Line 2: the id of this agent record is longer than 64 characters",
		);
		expect(of("agent", { ...found, name: "n".repeat(201) })).toThrow("longer than 200");
		const version = { assetId: "s", version: 1, hash: "h", commit: null, createdAt: 1 };
		const files = [{ path: "p".repeat(1025), blob: "b", size: 1 }];
		expect(of("asset_version", { ...version, files })).toThrow(
			"Line 2: the file path of this asset_version record is longer than 1024 characters",
		);
		const tools = { agentId: "a1", assetId: "s", version: 1, tools: ["t".repeat(201)] };
		expect(of("agent_mcp_server", tools)).toThrow("the tools of this agent_mcp_server record");
		expect(() => run([header, { type: "missing", section: "x", id: "c".repeat(65) }])).toThrow(
			"Line 2: the id of this missing record is longer than 64 characters",
		);
		const named = { ...header, workspace: { ...header.workspace, name: "w".repeat(1001) } };
		expect(() => run([named])).toThrow("Line 1: the workspace name of this header is longer");
	});

	it("keeps names at their limit, counted in characters as the forms count them", () => {
		expect(of("agent", { ...agentData, id: "a".repeat(64), name: "😀".repeat(100) })).not.toThrow();
		expect(of("agent", { ...found, name: "n".repeat(200) })).not.toThrow();
	});
});

describe("what one import takes", () => {
	const limits = { text: 1000, agents: 2, assets: 10, teams: 10, setups: 10 };
	const agentRow = (id: string, fromRepository: boolean) => ({
		id,
		name: id,
		description: null,
		repositoryId: fromRepository ? "repo-1" : null,
		runtime: fromRepository ? "claude-code" : "gateweave",
	});

	it("counts only agents made in the app, as one found in a repository comes back with a scan", () => {
		const collector = new ImportContentCollector(limits);
		for (const id of ["r1", "r2", "r3", "r4"]) collector.take("agent", agentRow(id, true));
		collector.take("agent", agentRow("a1", false));
		collector.take("agent", agentRow("a2", false));
		expect(() => collector.take("agent", agentRow("a3", false))).toThrow(
			"The file holds more than 2 agents made in the app, the most one import takes",
		);
	});

	it("says the limits in words with the numbers the import holds to", () => {
		expect(workspaceImportLimitsText()).toBe(
			"One import reads a file of up to 100 MB and 500,000 records, and takes up to 1,000 agents made in the app, 500 teams and 500 setups.",
		);
	});
});
