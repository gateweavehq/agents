import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createHash } from "node:crypto";
import {
	type AgentDefinitionInput,
	agentDefinitionInput,
	canonicalEvaluationSetup,
	EVALUATION_RUNNER_POLICY,
	EVALUATION_TOOL_POLICY,
	type EvaluationSetupBlock,
} from "@gateweave/agents-model";
import * as v from "valibot";
import { expect, it } from "vitest";
import migrations from "../drizzle/migrations.js";
import type { RegistryDO } from "../src";

const member = "user-ada";
const revision = { repositoryId: "7", commit: "b".repeat(40) };
const runtimePolicy = {
	toolPolicy: EVALUATION_TOOL_POLICY,
	runnerPolicy: EVALUATION_RUNNER_POLICY,
};
const registry = () => env.REGISTRY.getByName(crypto.randomUUID());
type Stub = ReturnType<typeof registry>;

function settings(instance: RegistryDO): Record<string, unknown> {
	return (instance as unknown as { env: Record<string, unknown> }).env;
}

async function begin(
	stub: Stub,
	conversation: string,
	whilePreparing?: (instance: RegistryDO, storage: DurableObjectStorage) => void,
) {
	const turn = await runInDurableObject(stub, async (instance, { storage }) => {
		const bindings = settings(instance);
		const original = { ...bindings };
		Object.assign(bindings, {
			SANDBOX: {},
			GITHUB_APP_ID: "9",
			GITHUB_APP_PRIVATE_KEY: "test-only",
		});
		try {
			const pending = instance.beginTurn(conversation, "Private user message");
			whilePreparing?.(instance, storage);
			return await pending;
		} finally {
			for (const key of ["SANDBOX", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"]) {
				if (key in original) bindings[key] = original[key];
				else delete bindings[key];
			}
		}
	});
	if ("status" in turn) throw new Error(turn.message);
	return turn;
}

async function definition(stub: Stub) {
	const [repositoryId = ""] = await stub.syncRepositories([
		{
			provider: "github",
			externalId: revision.repositoryId,
			installationId: "99",
			owner: "acme",
			name: "evaluation-site",
			defaultBranch: "main",
			private: true,
		},
	]);
	const assetId = await stub.createLibraryAsset({
		kind: "instructions",
		name: "rules",
		text: "Private instruction text",
	});
	await stub.saveProviderKey(
		{ provider: "anthropic", key: "sk-ant-api03-test-evaluation-key" },
		"Ada",
	);
	return {
		name: "Builder",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: { assetId, version: 1 },
		sandbox: true,
		repositoryId,
	} as const;
}

async function prepare(stub: Stub, input: AgentDefinitionInput) {
	const agent = await stub.createAgent(input);
	const conversation = await stub.startConversation(agent.id, member);
	if (!conversation) throw new Error("No conversation");
	return { agent, conversation: conversation.id };
}

async function save(stub: Stub, runId: string) {
	expect(
		await stub.finishRun(runId, {
			status: "failed",
			error: null,
			steps: 0,
			inputTokens: 0,
			outputTokens: 0,
			cachedInputTokens: 0,
			cost: null,
			endedAt: Date.now(),
		}),
	).toBe(true);
	expect(await stub.getEvaluationSetup(runId)).toBeNull();
	expect(await stub.saveEvaluationDraft(runId)).toEqual({ runId, createdAt: expect.any(Number) });
	return stub.getEvaluationSetup(runId);
}

it("pins the admitted instruction identity through later edits and key rotation", async () => {
	const stub = registry();
	const input = await definition(stub);
	const { assetId } = input.instructions;
	const { agent, conversation } = await prepare(stub, input);
	const { runId } = await begin(stub, conversation);
	await stub.recordRunStartingRevision(runId, revision, runtimePolicy);
	const preview = await save(stub, runId);
	expect(preview).toEqual({
		status: "pinnable",
		manifest: {
			version: 1,
			engine: "gateweave",
			provider: input.provider,
			model: input.model,
			instructions: { assetId, version: 1, hash: (await stub.getAssetVersion(assetId, 1))?.hash },
			toolPolicy: "gateweave-sandbox-tools-log-v1",
			runnerPolicy: "gateweave-coding-runner-v1",
			digest: expect.stringMatching(/^[0-9a-f]{64}$/),
		},
		startingRevision: revision,
	});
	if (preview?.status !== "pinnable") throw new Error("Expected a pinnable setup");
	expect(preview.manifest.digest).toBe(
		createHash("sha256").update(canonicalEvaluationSetup(preview.manifest)).digest("hex"),
	);
	const [file] = (await stub.getAssetVersion(assetId, 1))?.files ?? [];
	await stub.editLibraryAsset({
		libraryAssetId: assetId,
		files: [{ path: file?.path ?? "", content: "New instructions" }],
	});
	const moved = await stub.moveAgentPin(agent.id, { assetId, version: 2 });
	await stub.updateAgent(
		agent.id,
		v.parse(agentDefinitionInput, {
			...input,
			name: "New builder",
			model: "other-model",
			instructions: { assetId, version: 2 },
		}),
		moved?.agent.updatedAt ?? 0,
	);
	await stub.saveProviderKey(
		{ provider: "anthropic", key: "sk-ant-api03-test-rotated-key" },
		"Ada",
	);
	expect(await stub.getEvaluationSetup(runId)).toEqual(preview);
	expect(await stub.getRun(runId)).not.toHaveProperty("evaluationSetup");
	expect((await stub.listRuns())[0]).not.toHaveProperty("evaluationSetup");
	await stub.removeFromLibrary(assetId);
	expect(await stub.getEvaluationSetup(runId)).toEqual({
		status: "blocked",
		reason: "instructions-unavailable",
	});
});

it("declines capture when the instruction pin moves while the turn is preparing", async () => {
	const stub = registry();
	const input = await definition(stub);
	const { assetId } = input.instructions;
	const { agent, conversation } = await prepare(stub, input);
	const [file] = (await stub.getAssetVersion(assetId, 1))?.files ?? [];
	// Revert the content to create a distinct version with identical flattened instructions.
	await stub.editLibraryAsset({
		libraryAssetId: assetId,
		files: [{ path: file?.path ?? "", content: "New instructions" }],
	});
	expect(
		await stub.editLibraryAsset({
			libraryAssetId: assetId,
			files: [{ path: file?.path ?? "", content: "Private instruction text" }],
		}),
	).toBe(3);
	const turn = await begin(stub, conversation, (instance) => {
		expect(instance.moveAgentPin(agent.id, { assetId, version: 3 })).not.toBeNull();
	});
	expect(turn.agent.instructions).toBe("Private instruction text");
	await stub.recordRunStartingRevision(turn.runId, revision, runtimePolicy);
	expect(await save(stub, turn.runId)).toEqual({ status: "blocked", reason: "definition-changed" });
});

it.each(["changed hash", "missing version", "removed asset"])(
	"rejects capture for a %s during preparation while admitting the turn",
	async (change) => {
		const stub = registry();
		const input = await definition(stub);
		const { assetId } = input.instructions;
		const { conversation } = await prepare(stub, input);
		const turn = await begin(stub, conversation, (_instance, storage) => {
			if (change === "changed hash") {
				storage.sql.exec(
					"UPDATE asset_versions SET hash = ? WHERE asset_id = ? AND version = 1",
					"a".repeat(64),
					assetId,
				);
			} else if (change === "missing version") {
				storage.sql.exec("DELETE FROM asset_versions WHERE asset_id = ? AND version = 1", assetId);
			} else {
				storage.sql.exec("UPDATE assets SET removed_at = ? WHERE id = ?", Date.now(), assetId);
			}
		});
		expect(turn.agent.instructions).toBe("Private instruction text");
		await stub.recordRunStartingRevision(turn.runId, revision, runtimePolicy);
		expect(await save(stub, turn.runId)).toEqual({
			status: "blocked",
			reason: "instructions-unavailable",
		});
	},
);

it.each([
	["instructions-unavailable", { instructions: null }],
	["mutable-memory", { memory: true }],
	["sandbox-repository-required", { repositoryId: null }],
	["target-override", { anyTarget: true }],
] satisfies [EvaluationSetupBlock, Partial<AgentDefinitionInput>][])(
	"keeps ordinary starts for %s",
	async (reason, patch) => {
		const stub = registry();
		const input = await definition(stub);
		const { conversation } = await prepare(stub, { ...input, ...patch });
		const { runId } = await begin(stub, conversation);
		await stub.recordRunStartingRevision(runId, revision, runtimePolicy);
		expect(await save(stub, runId)).toEqual({ status: "blocked", reason });
	},
);

it("blocks a declared environment even when there are no servers to resolve it for", async () => {
	const stub = registry();
	const input = await definition(stub);
	const assetId = await stub.createEnvSet({ name: "env", variables: {}, secrets: [] });
	const { conversation } = await prepare(stub, { ...input, environment: { assetId, version: 1 } });
	const turn = await begin(stub, conversation);
	expect(turn.mcpServers).toEqual([]);
	expect(await save(stub, turn.runId)).toEqual({ status: "blocked", reason: "environment-set" });
});

it("blocks an MCP pin even if preparation resolves no server", async () => {
	const stub = registry();
	const input = await definition(stub);
	const assetId = await stub.createMcpServer({
		name: "docs",
		transport: "http",
		url: "https://mcp.example.test",
		headers: [],
	});
	const { conversation } = await prepare(stub, { ...input, mcpServers: [{ assetId, version: 1 }] });
	await runInDurableObject(stub, (_instance, { storage }) => {
		storage.sql.exec("DELETE FROM asset_versions WHERE asset_id = ?", assetId);
	});
	const turn = await begin(stub, conversation);
	expect(turn.mcpServers).toEqual([{ name: "docs", problem: expect.any(String) }]);
	expect(await save(stub, turn.runId)).toEqual({ status: "blocked", reason: "configured-mcp" });
});

it("blocks a mismatched receipt and later turns", async () => {
	const stub = registry();
	const { conversation } = await prepare(stub, await definition(stub));
	const first = await begin(stub, conversation);
	await stub.recordRunStartingRevision(
		first.runId,
		{ ...revision, repositoryId: "8" },
		runtimePolicy,
	);
	expect(await save(stub, first.runId)).toEqual({ status: "blocked", reason: "checkout-mismatch" });

	const later = await begin(stub, conversation);
	await stub.recordRunStartingRevision(later.runId, revision, runtimePolicy);
	expect(await stub.getRunStartingRevision(later.runId)).toBeNull();
	expect(await save(stub, later.runId)).toEqual({ status: "blocked", reason: "not-first-turn" });
});

it("keeps a sandbox checkout without runtime policy evidence out of a pinnable setup", async () => {
	const stub = registry();
	const { conversation } = await prepare(stub, await definition(stub));
	const { runId } = await begin(stub, conversation);
	await stub.recordRunStartingRevision(runId, revision);
	expect(await stub.getRunStartingRevision(runId)).toEqual(revision);
	expect(await save(stub, runId)).toEqual({ status: "blocked", reason: "policy-mismatch" });
});

it.each(["toolPolicy", "runnerPolicy"] as const)(
	"keeps a checkout with a different runtime %s out of a pinnable setup",
	async (field) => {
		const stub = registry();
		const { conversation } = await prepare(stub, await definition(stub));
		const { runId } = await begin(stub, conversation);
		await stub.recordRunStartingRevision(runId, revision, {
			...runtimePolicy,
			[field]: "previous-runtime-policy",
		});
		expect(await stub.getRunStartingRevision(runId)).toEqual(revision);
		expect(await save(stub, runId)).toEqual({ status: "blocked", reason: "policy-mismatch" });
	},
);

it("keeps a checkout written by a rolled-back Registry out of a runnable setup", async () => {
	const stub = registry();
	const { conversation } = await prepare(stub, await definition(stub));
	const { runId } = await begin(stub, conversation);
	await runInDurableObject(stub, (_instance, { storage }) => {
		expect(
			storage.sql
				.exec(
					"SELECT json_type(evaluation_setup, '$.manifest') AS manifest FROM runs WHERE id = ?",
					runId,
				)
				.one(),
		).toEqual({ manifest: "object" });
		// A Registry from before evaluation capture can only write the checkout column.
		storage.sql.exec(
			"UPDATE runs SET starting_revision = ? WHERE id = ?",
			JSON.stringify(revision),
			runId,
		);
	});
	expect(await save(stub, runId)).toEqual({ status: "blocked", reason: "policy-mismatch" });
	expect(await stub.getRunStartingRevision(runId)).toEqual(revision);
});

it("guards evidence during a move and clears it with either kind of identity detachment", async () => {
	for (const forget of [false, true]) {
		const stub = registry();
		const { conversation } = await prepare(stub, await definition(stub));
		const { runId } = await begin(stub, conversation);
		await stub.recordRunStartingRevision(runId, revision, runtimePolicy);
		const preview = await save(stub, runId);
		expect(preview?.status).toBe("pinnable");
		const token = crypto.randomUUID();
		expect(await stub.moveOut(token, "eu")).toMatchObject({ frozen: true });
		expect(await stub.getEvaluationSetup(runId)).toBeNull();
		expect(await stub.moveThaw(token)).toBe("thawed");
		expect(await stub.getEvaluationSetup(runId)).toEqual(preview);

		if (forget) await stub.forgetPerson(member);
		else await stub.removeConversation(conversation, member);
		expect(await stub.getEvaluationSetup(runId)).toEqual({
			status: "blocked",
			reason: "conversation-removed",
		});
		await runInDurableObject(stub, (_instance, { storage }) => {
			expect(
				storage.sql.exec("SELECT evaluation_setup FROM runs WHERE id = ?", runId).one(),
			).toEqual({ evaluation_setup: null });
		});
	}
});

it("erases private evaluation evidence when a legacy Registry detaches its conversation", async () => {
	const stub = registry();
	const { conversation } = await prepare(stub, await definition(stub));
	const { runId } = await begin(stub, conversation);
	await save(stub, runId);
	await runInDurableObject(stub, (_instance, { storage }) => {
		expect(
			storage.sql
				.exec(
					"SELECT json_type(evaluation_setup, '$.manifest') AS manifest FROM runs WHERE id = ?",
					runId,
				)
				.one(),
		).toEqual({ manifest: "object" });
		// Both pre-migration erasure paths detach runs and clear the checkout without knowing the setup column.
		storage.sql.exec(
			"UPDATE runs SET conversation_id = NULL, starting_revision = NULL WHERE conversation_id = ?",
			conversation,
		);
		expect(storage.sql.exec("SELECT evaluation_setup FROM runs WHERE id = ?", runId).one()).toEqual(
			{ evaluation_setup: null },
		);
	});
	expect(await stub.getEvaluationSetup(runId)).toEqual({
		status: "blocked",
		reason: "conversation-removed",
	});
});

it("migrates historical drafts without reconstructing settings from the live agent", async () => {
	const stub = registry();
	const { conversation } = await prepare(stub, await definition(stub));
	const { runId } = await begin(stub, conversation);
	await stub.recordRunStartingRevision(runId, revision, runtimePolicy);
	await save(stub, runId);
	const draft = await stub.getEvaluationDraft(runId);
	const migration = migrations.journal.entries.find(({ tag }) => tag === "0068_evaluation_setup");
	if (!migration) throw new Error("Missing migration");
	await runInDurableObject(stub, (_instance, { storage }) => {
		storage.sql.exec("DROP TRIGGER runs_clear_evaluation_expectation_on_detach");
		storage.sql.exec("DROP TRIGGER evaluation_drafts_set_edit_revision");
		storage.sql.exec("ALTER TABLE evaluation_drafts DROP COLUMN expectation");
		storage.sql.exec("ALTER TABLE evaluation_drafts DROP COLUMN edit_revision");
		storage.sql.exec("DROP TRIGGER runs_clear_evaluation_setup_on_detach");
		storage.sql.exec("ALTER TABLE runs DROP COLUMN evaluation_setup");
		storage.sql.exec("DROP INDEX memories_topic_idx");
		storage.sql.exec("DROP INDEX memories_supersedes_idx");
		storage.sql.exec("ALTER TABLE memories DROP COLUMN topic_key");
		storage.sql.exec("ALTER TABLE memories DROP COLUMN supersedes");
		storage.sql.exec("ALTER TABLE devin_watchdog_sessions DROP COLUMN last_poll_at");
		storage.sql.exec("ALTER TABLE devin_watchdog_sessions DROP COLUMN last_poll_outcome");
		storage.sql.exec("DROP TABLE mcp_tool_pins");
		storage.sql.exec("DROP TABLE mcp_tool_policy");
		storage.sql.exec("DROP TABLE tool_calls");
		storage.sql.exec("DROP TABLE tool_call_rules");
		storage.sql.exec("DROP TABLE tool_call_limit_counters");
		storage.sql.exec("DROP TABLE tool_call_limit_uses");
		storage.sql.exec("DROP TABLE check_continuation_opt_ins");
		storage.sql.exec("DROP TABLE check_receipts");
		storage.sql.exec("DROP TABLE check_turns");
		storage.sql.exec("ALTER TABLE runs DROP COLUMN check_start");
		storage.sql.exec("DROP TABLE flow_approvals");
		storage.sql.exec("DROP TABLE flow_steps");
		storage.sql.exec("DROP TABLE flow_runs");
		storage.sql.exec("DROP TABLE flow_versions");
		storage.sql.exec("DROP TABLE flows");
		storage.sql.exec("DROP TABLE code_readers");
		storage.sql.exec("ALTER TABLE repositories DROP COLUMN code_readable_at");
		storage.sql.exec("ALTER TABLE repositories DROP COLUMN code_readable_by");
		storage.sql.exec("ALTER TABLE repositories DROP COLUMN code_readable_installation");
		storage.sql.exec("DROP INDEX conversations_press_idx");
		storage.sql.exec("ALTER TABLE conversations DROP COLUMN press_key");
		storage.sql.exec("DROP INDEX triggers_form_idx");
		storage.sql.exec("ALTER TABLE triggers DROP COLUMN form_key");
		storage.sql.exec("ALTER TABLE triggers DROP COLUMN schedule_error");
		storage.sql.exec("ALTER TABLE track_report_outbox DROP COLUMN failed_at");
		storage.sql.exec("ALTER TABLE conversations DROP COLUMN case_of");
		storage.sql.exec("ALTER TABLE runs DROP COLUMN case_of");
		storage.sql.exec("ALTER TABLE evaluation_drafts DROP COLUMN message");
		storage.sql.exec("DELETE FROM __drizzle_migrations WHERE created_at >= ?", migration.when);
	});
	await runInDurableObject(stub, (_instance, state) => state.abort("restart")).catch(() => {});
	const fresh = env.REGISTRY.get(stub.id);
	expect(await fresh.getEvaluationDraft(runId)).toEqual(draft);
	expect(await fresh.getRunStartingRevision(runId)).toEqual(revision);
	expect(await fresh.getEvaluationSetup(runId)).toEqual({
		status: "blocked",
		reason: "historical",
	});
});

it("replays the expectation guards over old drafts and preserves legacy writers", async () => {
	const stub = registry();
	const { conversation } = await prepare(stub, await definition(stub));
	const { runId } = await begin(stub, conversation);
	await stub.recordRunStartingRevision(runId, revision, runtimePolicy);
	await save(stub, runId);
	const sql = migrations.migrations.m0070;
	if (!sql) throw new Error("Missing the expectation guards migration");
	await runInDurableObject(stub, (_instance, { storage }) => {
		const db = storage.sql;
		db.exec("DROP TRIGGER evaluation_drafts_set_edit_revision");
		db.exec("DROP TRIGGER runs_clear_evaluation_expectation_on_detach");
		db.exec("UPDATE evaluation_drafts SET edit_revision = NULL WHERE run_id = ?", runId);
		for (const statement of sql.split("--> statement-breakpoint")) {
			if (statement.trim()) db.exec(statement);
		}
		const saved = db
			.exec<{ edit_revision: string }>(
				"SELECT edit_revision FROM evaluation_drafts WHERE run_id = ?",
				runId,
			)
			.one();
		expect(saved.edit_revision).toMatch(/^[0-9a-f]{32}$/);
		db.exec("DELETE FROM evaluation_drafts WHERE run_id = ?", runId);
		db.exec("INSERT INTO evaluation_drafts(run_id, created_at) VALUES (?, 1)", runId);
		const inserted = db
			.exec<{ edit_revision: string }>(
				"SELECT edit_revision FROM evaluation_drafts WHERE run_id = ?",
				runId,
			)
			.one();
		expect(inserted.edit_revision).toMatch(/^[0-9a-f]{32}$/);
		db.exec("UPDATE evaluation_drafts SET expectation = '{}' WHERE run_id = ?", runId);
		db.exec("UPDATE runs SET conversation_id = NULL WHERE id = ?", runId);
		expect(
			db
				.exec<{ expectation: string | null }>(
					"SELECT expectation FROM evaluation_drafts WHERE run_id = ?",
					runId,
				)
				.one().expectation,
		).toBeNull();
	});
});

it("keeps expectation metadata private, compares exact draft generations, and erases on legacy detach", async () => {
	const stub = registry();
	const { conversation } = await prepare(stub, await definition(stub));
	const repository = [
		{
			provider: "github",
			externalId: revision.repositoryId,
			installationId: "99",
			owner: "acme",
			name: "evaluation-site",
			defaultBranch: "main",
			private: true,
		},
	] as const;
	const reconcile = async (connection: string) => {
		const generation = await stub.reserveInstallationInventory("99", connection);
		if (!generation) throw new Error("Expected a live installation inventory");
		await stub.reconcileInstallation("99", [...repository], connection, generation);
	};
	await reconcile("first-fixture-connection");
	const { runId } = await begin(stub, conversation);
	await stub.recordRunStartingRevision(runId, revision, runtimePolicy);
	const preview = await save(stub, runId);
	if (preview?.status !== "pinnable") throw new Error("Expected a pinnable setup");
	const draft = await stub.getEvaluationDraft(runId);
	const first = (await stub.getEvaluationDefinition(runId))?.expectation;
	if (!draft || !first?.editRevision) throw new Error("Expected an editable draft");
	const bindingOf = async (editRevision: string) => {
		const source = await stub.getEvaluationExpectationSource(runId, editRevision);
		if (!source) throw new Error("Expected an authorized evaluation source");
		const { installationId, connection, epoch } = source;
		return { installationId, connection, epoch };
	};
	const binding = await bindingOf(first.editRevision);
	const expectation = {
		verifierVersion: 1,
		...revision,
		setupDigest: preview.manifest.digest,
		path: "notes/fixture.md",
		beforeHash: "a".repeat(64),
		expectedHash: "c".repeat(64),
	};
	// Legacy writers may replace a draft in the same millisecond without setting an edit revision.
	await runInDurableObject(stub, (_instance, { storage }) => {
		storage.sql.exec("DELETE FROM evaluation_drafts WHERE run_id = ?", runId);
		storage.sql.exec(
			"INSERT INTO evaluation_drafts(run_id, created_at) VALUES (?, ?)",
			runId,
			draft.createdAt,
		);
	});
	expect(await stub.getEvaluationDraft(runId)).toEqual(draft);
	expect(await stub.getEvaluationExpectationSource(runId, first.editRevision)).toBeNull();
	expect(await stub.setEvaluationExpectation(runId, first.editRevision, binding, expectation)).toBe(
		false,
	);
	const replacement = (await stub.getEvaluationDefinition(runId))?.expectation;
	if (!replacement?.editRevision) throw new Error("Expected the replacement draft");
	expect(
		await stub.setEvaluationExpectation(runId, replacement.editRevision, binding, {
			...expectation,
			commit: "3".repeat(40),
		}),
	).toBe(false);
	expect(
		await stub.setEvaluationExpectation(runId, replacement.editRevision, binding, {
			...expectation,
			setupDigest: "4".repeat(64),
		}),
	).toBe(false);
	expect(
		await stub.setEvaluationExpectation(
			runId,
			replacement.editRevision,
			{ ...binding, installationId: "100" },
			expectation,
		),
	).toBe(false);
	await stub.removeInstallation("99", binding.connection);
	await reconcile("replacement-fixture-connection");
	const reconnected = await bindingOf(replacement.editRevision);
	expect(reconnected.epoch).not.toBe(binding.epoch);
	expect(
		await stub.setEvaluationExpectation(runId, replacement.editRevision, binding, expectation),
	).toBe(false);
	expect(
		await stub.setEvaluationExpectation(
			runId,
			replacement.editRevision,
			{ ...reconnected, epoch: binding.epoch },
			expectation,
		),
	).toBe(false);
	expect(
		await stub.setEvaluationExpectation(runId, replacement.editRevision, reconnected, expectation),
	).toBe(true);
	expect(
		await stub.setEvaluationExpectation(runId, replacement.editRevision, reconnected, expectation),
	).toBe(false);
	expect(await stub.getEvaluationDraft(runId)).toEqual(draft);
	expect((await stub.getEvaluationDefinition(runId))?.expectation).toEqual({
		configured: true,
		editRevision: expect.stringMatching(/^[0-9a-f]{32}$/),
	});
	await stub.removeInstallation("99", reconnected.connection);
	expect((await stub.getEvaluationDefinition(runId))?.expectation).toEqual({
		configured: true,
		editRevision: null,
	});
	await reconcile("restored-fixture-connection");
	expect((await stub.getEvaluationDefinition(runId))?.expectation).toEqual({
		configured: true,
		editRevision: expect.stringMatching(/^[0-9a-f]{32}$/),
	});
	const missingGeneration = await stub.reserveInstallationInventory(
		"99",
		"restored-fixture-connection",
	);
	if (!missingGeneration) throw new Error("Expected a live installation inventory");
	await stub.reconcileInstallation("99", [], "restored-fixture-connection", missingGeneration);
	expect((await stub.getEvaluationDefinition(runId))?.expectation).toEqual({
		configured: true,
		editRevision: null,
	});
	await reconcile("restored-fixture-connection");
	expect((await stub.getEvaluationDefinition(runId))?.expectation).toEqual({
		configured: true,
		editRevision: expect.stringMatching(/^[0-9a-f]{32}$/),
	});
	await runInDurableObject(stub, (_instance, { storage }) => {
		const row = storage.sql
			.exec<{ expectation: string }>(
				"SELECT expectation FROM evaluation_drafts WHERE run_id = ?",
				runId,
			)
			.one();
		expect(JSON.parse(row.expectation)).toEqual(expectation);
		storage.sql.exec(
			"UPDATE runs SET conversation_id = NULL, starting_revision = NULL WHERE conversation_id = ?",
			conversation,
		);
		expect(
			storage.sql.exec("SELECT expectation FROM evaluation_drafts WHERE run_id = ?", runId).one(),
		).toEqual({ expectation: null });
	});
	expect((await stub.getEvaluationDefinition(runId))?.expectation).toBeNull();
	await stub.removeEvaluationDraft(runId);
	expect(await stub.getEvaluationDefinition(runId)).toBeNull();
});

it("fails closed on an unrecognized recorded policy", async () => {
	const stub = registry();
	const { conversation } = await prepare(stub, await definition(stub));
	const { runId } = await begin(stub, conversation);
	await stub.recordRunStartingRevision(runId, revision, runtimePolicy);
	expect((await save(stub, runId))?.status).toBe("pinnable");
	await runInDurableObject(stub, (_instance, { storage }) => {
		storage.sql.exec(
			"UPDATE runs SET evaluation_setup = json_set(evaluation_setup, '$.manifest.runnerPolicy', 'unsupported') WHERE id = ?",
			runId,
		);
	});
	expect(await stub.getEvaluationSetup(runId)).toEqual({
		status: "blocked",
		reason: "policy-mismatch",
	});
});

it("leaves a run usable when the numeric instruction pin no longer resolves", async () => {
	const stub = registry();
	const input = await definition(stub);
	const { conversation } = await prepare(stub, input);
	await runInDurableObject(stub, (_instance, { storage }) => {
		storage.sql.exec("DELETE FROM asset_versions WHERE asset_id = ?", input.instructions.assetId);
	});
	const { runId } = await begin(stub, conversation);
	expect(await save(stub, runId)).toEqual({
		status: "blocked",
		reason: "instructions-unavailable",
	});
});

it("requires a trusted initial checkout for an otherwise supported run", async () => {
	const stub = registry();
	const { conversation } = await prepare(stub, await definition(stub));
	const { runId } = await begin(stub, conversation);
	expect(await save(stub, runId)).toEqual({ status: "blocked", reason: "checkout-missing" });
});
