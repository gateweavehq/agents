import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type {
	DetectedAgent,
	DetectedAsset,
	RepositoryInput,
	ScanResult,
} from "@gateweave/agents-model";
import { describe, expect, it, vi } from "vitest";
import { MAX_KEPT_FILE_BYTES, MOVING_MESSAGE, moveWorkspace, type RegistryDO } from "../src";

/** `git hash-object` of "hello\n". */
const HELLO_BLOB = "ce013625030ba8dba906f756967f9e9ca394464a";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

/**
 * Calls the object directly rather than over RPC, for calls expected to throw: the test pool
 * reports an exception thrown inside a Durable Object as unhandled even when the caller catches it.
 */
const inside = <T>(stub: ReturnType<typeof registry>, fn: (instance: RegistryDO) => T) =>
	runInDurableObject(stub, (instance: RegistryDO) => fn(instance));

function github(
	externalId: string,
	name = `repo-${externalId}`,
	installationId = "100",
): RepositoryInput {
	return {
		provider: "github",
		externalId,
		installationId,
		owner: "acme",
		name,
		defaultBranch: "main",
		private: true,
	};
}

function instructions(path: string, content: string): DetectedAsset {
	const name = path.split("/").at(-1) ?? path;
	return {
		kind: "instructions",
		key: path,
		name,
		description: null,
		path,
		files: [{ path: name, content }],
		metadata: {},
	};
}

function skill(path: string, files: DetectedAsset["files"]): DetectedAsset {
	return {
		kind: "skill",
		key: path,
		name: path.split("/").at(-1) ?? path,
		description: "Reviews a change",
		path,
		files,
		metadata: { "allowed-tools": ["Read", "Grep"] },
	};
}

function claude(assets: string[], overrides: Partial<DetectedAgent> = {}): DetectedAgent {
	return {
		runtime: "claude-code",
		key: "main",
		name: "Claude Code",
		description: null,
		model: null,
		path: null,
		metadata: {},
		assets,
		...overrides,
	};
}

function scan(overrides: Partial<ScanResult> = {}): ScanResult {
	return {
		commit: COMMIT_A,
		scannedAt: 1_000,
		agents: [claude(["CLAUDE.md"])],
		assets: [instructions("CLAUDE.md", "hello\n")],
		problems: [],
		files: [],
		...overrides,
	};
}

describe("projects", () => {
	it("are created, renamed, given repositories and deleted", async () => {
		const stub = registry();
		const project = await stub.createProject({ name: "  Checkout  ", description: "" });
		expect(project).toMatchObject({ name: "Checkout", description: null, repositoryIds: [] });

		const [web, api] = await stub.syncRepositories([github("1", "web"), github("2", "api")]);
		const updated = await stub.setProjectRepositories(project.id, [
			web ?? "",
			api ?? "",
			"no-such-repository",
		]);
		// Missing repositories are skipped; the rest come in owner and name order.
		expect(updated?.repositoryIds).toEqual([api, web]);

		const renamed = await stub.updateProject(project.id, { name: "Payments" });
		expect(renamed).toMatchObject({ name: "Payments", repositoryIds: [api, web] });
		expect((await stub.listRepositories()).map((r) => r.projectIds)).toEqual([
			[project.id],
			[project.id],
		]);

		expect(await stub.deleteProject(project.id)).toBe(true);
		expect(await stub.listProjects()).toEqual([]);
		expect((await stub.listRepositories()).map((r) => r.projectIds)).toEqual([[], []]);
		expect(await stub.deleteProject(project.id)).toBe(false);
		expect(await stub.updateProject(project.id, { name: "Gone" })).toBeNull();
	});

	it("are described with their repositories and the agents in them", async () => {
		const stub = registry();
		const [web = "", api = "", other = ""] = await stub.syncRepositories([
			github("1", "web"),
			github("2", "api"),
			github("3", "other"),
		]);
		await stub.applyScan(web, scan());
		await stub.applyScan(other, scan());
		const project = await stub.createProject({ name: "Checkout", description: null });
		await stub.setProjectRepositories(project.id, [web, api]);

		const detail = await stub.getProject(project.id);
		expect(detail?.project.name).toBe("Checkout");
		expect(detail?.repositories.map((r) => r.name)).toEqual(["api", "web"]);
		// Only the agents of its own repositories, not those of `other`.
		expect(detail?.agents.map((agent) => agent.repositoryId)).toEqual([web]);

		// A repository GitHub no longer lists leaves the project with its agents.
		await stub.reconcileInstallation("100", [github("2", "api"), github("3", "other")]);
		const after = await stub.getProject(project.id);
		expect(after?.repositories.map((r) => r.name)).toEqual(["api"]);
		expect(after?.agents).toEqual([]);
		expect(await stub.getProject("no-such-project")).toBeNull();
	});

	it("refuses a project without a name", async () => {
		await inside(registry(), (instance) => {
			expect(() => instance.createProject({ name: " ", description: null })).toThrow();
		});
	});
});

describe("repositories", () => {
	it("keep their id across renames, removal and return", async () => {
		const stub = registry();
		const project = await stub.createProject({ name: "Site", description: null });
		const [id] = await stub.syncRepositories([github("42", "site")]);
		await stub.setProjectRepositories(project.id, [id ?? ""]);
		await stub.applyScan(id ?? "", scan());

		expect(await stub.syncRepositories([github("42", "website")])).toEqual([id]);
		expect((await stub.listRepositories())[0]).toMatchObject({ id, name: "website" });

		await stub.removeInstallation("100");
		expect(await stub.listRepositories()).toEqual([]);
		expect(await stub.getRepository(id ?? "")).toBeNull();
		expect(await stub.overview()).toEqual({ projects: 1, repositories: 0, agents: 0, assets: 0 });
		expect((await stub.listProjects())[0]?.repositoryIds).toEqual([]);
		expect(await stub.applyScan(id ?? "", scan({ scannedAt: 2_000 }))).toBe("not_found");

		// When the connection reaches it again, everything it held comes back.
		expect(await stub.syncRepositories([github("42", "website")])).toEqual([id]);
		expect(await stub.overview()).toEqual({ projects: 1, repositories: 1, agents: 1, assets: 1 });
		expect((await stub.listProjects())[0]?.repositoryIds).toEqual([id]);
	});

	it("follow their installation's list", async () => {
		const stub = registry();
		const [web, api] = await stub.reconcileInstallation("100", [
			github("1", "web"),
			github("2", "api"),
		]);
		const [other] = await stub.syncRepositories([github("3", "other", "200")]);

		// GitHub no longer lists api for installation 100; the other installation is untouched.
		expect(await stub.reconcileInstallation("100", [github("1", "web")])).toEqual([web]);
		expect((await stub.listRepositories()).map((r) => r.id).sort()).toEqual([web, other].sort());

		// A repository transferred to an account where installation 200 reaches it keeps its id,
		// and installation 100 losing it does not remove it.
		expect(await stub.syncRepositories([github("1", "web", "200")])).toEqual([web]);
		await stub.reconcileInstallation("100", []);
		const listed = await stub.listRepositories();
		expect(listed.map((r) => [r.id, r.installationId]).sort()).toEqual(
			[
				[web, "200"],
				[other, "200"],
			].sort(),
		);

		// Uninstalling one takes its repositories alone.
		const [back] = await stub.reconcileInstallation("100", [github("2", "api")]);
		expect(back).toBe(api);
		await stub.removeInstallation("200");
		expect((await stub.listRepositories()).map((r) => r.id)).toEqual([api]);
	});

	it("refuses repositories of another installation in a reconcile", async () => {
		await inside(registry(), async (instance) => {
			await expect(
				instance.reconcileInstallation("100", [github("1", "web", "200")]),
			).rejects.toThrow();
		});
	});

	it.each([true, false])(
		"retires delayed installation inventory when the second connection synced = %s",
		async (secondSynced) => {
			const stub = registry();
			await stub.reconcileInstallation("100", [github("1", "first")], "fixture-first");
			await stub.removeInstallation("100", "fixture-first");
			if (secondSynced) {
				await stub.reconcileInstallation("100", [github("2", "second")], "fixture-second");
			}
			await stub.removeInstallation("100", "fixture-second");

			const delayedToken = secondSynced ? "fixture-first" : "fixture-second";
			const stale = await stub.reconcileInstallation("100", [github("9", "stale")], delayedToken);
			const current = await stub.reconcileInstallation(
				"100",
				[github("3", "current")],
				"fixture-third",
			);
			const names = (await stub.listRepositories()).map((repository) => repository.name);
			expect({ ignored: stale.length === 0, currentSynced: current.length === 1, names }).toEqual({
				ignored: true,
				currentSynced: true,
				names: ["current"],
			});
		},
	);

	it("applies only the latest reserved inventory and permits a retry after a failed read", async () => {
		const stub = registry();
		const older = await stub.reserveInstallationInventory("100", "active");
		const newer = await stub.reserveInstallationInventory("100", "active");
		expect(older).not.toBeNull();
		expect(newer).not.toBeNull();
		expect(
			await stub.reconcileInstallation("100", [github("1", "old")], "active", older ?? ""),
		).toEqual([]);
		expect((await stub.listRepositories()).map((repository) => repository.name)).toEqual([]);
		const retry = await stub.reserveInstallationInventory("100", "active");
		expect(
			await stub.reconcileInstallation("100", [github("2", "current")], "active", newer ?? ""),
		).toEqual([]);
		expect(
			await stub.reconcileInstallation("100", [github("3", "retry")], "active", retry ?? ""),
		).toHaveLength(1);
		expect((await stub.listRepositories()).map((repository) => repository.name)).toEqual(["retry"]);
	});

	it("consumes a reserved inventory after accepting its snapshot", async () => {
		const stub = registry();
		const first = await stub.reserveInstallationInventory("100", "active");
		expect(first).not.toBeNull();
		const [repositoryId] = await stub.reconcileInstallation(
			"100",
			[github("1", "first")],
			"active",
			first ?? "",
		);
		expect(repositoryId).toBeDefined();
		expect(
			await stub.reconcileInstallation("100", [github("2", "replay")], "active", first ?? ""),
		).toEqual([]);
		expect((await stub.listRepositories()).map(({ id, name }) => ({ id, name }))).toEqual([
			{ id: repositoryId, name: "first" },
		]);

		const next = await stub.reserveInstallationInventory("100", "active");
		expect(next).not.toBeNull();
		expect(next).not.toBe(first);
		expect(
			await stub.reconcileInstallation("100", [github("3", "next")], "active", next ?? ""),
		).toHaveLength(1);
		expect((await stub.listRepositories()).map((repository) => repository.name)).toEqual(["next"]);
	});

	it("keeps a reservation when reconciliation rolls back", async () => {
		const stub = registry();
		const generation = await stub.reserveInstallationInventory("100", "active");
		expect(generation).not.toBeNull();
		const [repositoryId] = await stub.syncRepositories([github("1", "original")]);
		const failed = await runInDurableObject(stub, async (instance: RegistryDO, state) => {
			state.storage.sql.exec(
				"CREATE TRIGGER reject_inventory BEFORE INSERT ON repositories WHEN NEW.external_id = '2' BEGIN SELECT RAISE(ABORT, 'synthetic inventory failure'); END",
			);
			try {
				try {
					await instance.reconcileInstallation(
						"100",
						[github("1", "changed"), github("2", "new")],
						"active",
						generation ?? "",
					);
					return false;
				} catch (error) {
					expect(String(error)).toContain("synthetic inventory failure");
					return true;
				}
			} finally {
				state.storage.sql.exec("DROP TRIGGER reject_inventory");
			}
		});
		expect(failed).toBe(true);
		expect((await stub.listRepositories()).map(({ id, name }) => ({ id, name }))).toEqual([
			{ id: repositoryId, name: "original" },
		]);
		expect(
			await stub.reconcileInstallation(
				"100",
				[github("1", "changed"), github("2", "new")],
				"active",
				generation ?? "",
			),
		).toHaveLength(2);
		expect((await stub.listRepositories()).map((repository) => repository.name)).toEqual([
			"changed",
			"new",
		]);
	});

	it("refuses connection writes while an empty registry is moving", async () => {
		const source = registry();
		const token = crypto.randomUUID();
		expect(await source.moveOut(token, "eu")).toMatchObject({ frozen: true });
		const failures = await inside(source, async (instance) => {
			const record = (operation: Promise<unknown>) =>
				operation.then(
					() => "accepted",
					(error: Error) => error.message,
				);
			return [
				await record(instance.reconcileInstallation("100", [], "fixture-first")),
				await record(instance.removeInstallation("200", "fixture-second")),
			];
		});
		await source.moveThaw(token);
		expect(failures).toEqual([MOVING_MESSAGE, MOVING_MESSAGE]);
	});

	it("keeps retired connections through a move and leaves the live connection on stale unlink", async () => {
		const source = registry();
		const destination = registry();
		await source.reconcileInstallation("100", [github("1", "first")], "first");
		await source.removeInstallation("100", "first");
		const [current] = await source.reconcileInstallation(
			"100",
			[github("2", "current")],
			"current",
		);
		const workKey = `check-evidence-status-work:2:${COMMIT_A}`;
		const work = {
			externalId: "2",
			head: COMMIT_A,
			repositoryId: current,
			installationId: "100",
			lifetime: await runInDurableObject(source, (_instance: RegistryDO, state) =>
				state.storage.kv.get<string>("check-evidence-installation:100"),
			),
			owner: "acme",
			name: "current",
			attempts: 0,
			nextAt: Date.now() + 60_000,
			version: crypto.randomUUID(),
			hints: [7],
			overflow: false,
		};
		await runInDurableObject(source, (_instance: RegistryDO, state) =>
			state.storage.kv.put(workKey, work),
		);
		await source.removeInstallation("100", "first");
		await runInDurableObject(source, (_instance: RegistryDO, state) =>
			expect(state.storage.kv.get(workKey)).toEqual(work),
		);
		expect((await source.listRepositories()).map((repository) => repository.name)).toEqual([
			"current",
		]);
		await moveWorkspace(
			{
				registry: { from: source, to: destination },
				conversation: () => {
					throw new Error("This workspace has no conversations.");
				},
				from: "",
				to: "eu",
				record: async () => {},
			},
			{ retryMs: 1 },
		);
		expect(await destination.reconcileInstallation("100", [github("9", "stale")], "first")).toEqual(
			[],
		);
		expect(
			await destination.reconcileInstallation("100", [github("2", "current")], "current"),
		).toHaveLength(1);
		expect((await destination.listRepositories()).map((repository) => repository.name)).toEqual([
			"current",
		]);
		await runInDurableObject(destination, (_instance: RegistryDO, state) =>
			expect(state.storage.kv.get(workKey)).toEqual(work),
		);
	});

	it("does not retarget queued work when repository access is restored under a new name", async () => {
		const stub = registry();
		const [repositoryId] = await stub.reconcileInstallation(
			"100",
			[github("1", "original")],
			"active",
		);
		const workKey = `check-evidence-status-work:1:${COMMIT_A}`;
		const work = {
			externalId: "1",
			head: COMMIT_A,
			repositoryId,
			installationId: "100",
			lifetime: "",
			owner: "acme",
			name: "original",
			attempts: 0,
			nextAt: Date.now() + 60_000,
			version: crypto.randomUUID(),
			hints: [7],
			overflow: false,
		};
		const after = await runInDurableObject(stub, async (instance: RegistryDO, state) => {
			state.storage.kv.put(workKey, work);
			await instance.reconcileInstallation("100", [], "active");
			await instance.reconcileInstallation("100", [github("1", "renamed")], "active");
			return state.storage.kv.get(workKey);
		});
		expect((await stub.listRepositories()).map((repository) => repository.name)).toEqual([
			"renamed",
		]);
		if (after !== undefined) expect(after).toEqual(work);
	});
});

describe("scan requests", () => {
	/** The time the registry's alarm is set for, or null when nothing waits. */
	const alarmOf = (stub: ReturnType<typeof registry>) =>
		runInDurableObject(stub, (_instance: RegistryDO, state) => state.storage.getAlarm());

	/** Runs the alarm now, unless it already ran, and waits for the scan to record its error. */
	async function scanError(stub: ReturnType<typeof registry>, id: string) {
		await runDurableObjectAlarm(stub);
		let error: string | null | undefined;
		await vi.waitFor(async () => {
			error = (await stub.getRepository(id))?.repository.scanError;
			expect(error).not.toBeNull();
		});
		return error;
	}

	it("are queued for new repositories, and record why they cannot run on this server", async () => {
		const stub = registry();
		const [web = ""] = await stub.reconcileInstallation("100", [github("1", "web")]);

		// The test worker has no GitHub App, so the scan cannot read anything, and trying again
		// would not help.
		expect(await scanError(stub, web)).toBe("GitHub is not set up on this server");
		const repository = (await stub.getRepository(web))?.repository;
		expect(repository?.scannedCommit).toBeNull();
		expect(repository?.scanPending).toBe(false);
		expect(await alarmOf(stub)).toBeNull();
	});

	it("are not queued again for repositories already scanned, unless their branch changed", async () => {
		const stub = registry();
		const [web = ""] = await stub.syncRepositories([github("1", "web")]);
		await stub.applyScan(web, scan());

		await stub.reconcileInstallation("100", [github("1", "web")]);
		expect(await alarmOf(stub)).toBeNull();

		await stub.reconcileInstallation("100", [{ ...github("1", "web"), defaultBranch: "trunk" }]);
		expect(await scanError(stub, web)).toBe("GitHub is not set up on this server");
	});

	it("are made by the provider's id, for live repositories only", async () => {
		const stub = registry();
		await stub.syncRepositories([github("1", "web")]);

		expect(await stub.requestScanOf("github", "1")).toBe(true);
		expect(await stub.requestScanOf("github", "2")).toBe(false);
		await stub.reconcileInstallation("100", []);
		expect(await stub.requestScanOf("github", "1")).toBe(false);
	});

	it("show on the repository while they wait", async () => {
		await inside(registry(), async (instance) => {
			const [web = ""] = instance.syncRepositories([github("1", "web")]);
			expect(instance.getRepository(web)?.repository.scanPending).toBe(false);
			// One call, so the alarm cannot run in between.
			expect(await instance.requestScans([web], true)).toBe(1);
			expect(instance.listRepositories()[0]?.scanPending).toBe(true);
		});
	});
});

describe("applyScan", () => {
	it("records the agents and assets found, and which agent reads what", async () => {
		const stub = registry();
		const [id = ""] = await stub.syncRepositories([github("1")]);
		const found = scan({
			agents: [
				claude(["CLAUDE.md", "AGENTS.md", ".claude/skills/review"]),
				{
					runtime: "codex",
					key: "main",
					name: "Codex",
					description: null,
					model: "gpt-5",
					path: null,
					metadata: {},
					assets: ["AGENTS.md"],
				},
			],
			assets: [
				instructions("CLAUDE.md", "hello\n"),
				instructions("AGENTS.md", "# Agents\n"),
				skill(".claude/skills/review", [
					{ path: "SKILL.md", content: "---\nname: review\n---\n" },
					{ path: "scripts/check.sh", content: "#!/bin/sh\n" },
				]),
			],
			problems: [{ path: ".claude/settings.json", message: "Not valid JSON" }],
		});

		expect(await stub.applyScan(id, found)).toBe("applied");

		const detail = await stub.getRepository(id);
		expect(detail?.repository).toMatchObject({
			scannedCommit: COMMIT_A,
			scannedAt: 1_000,
			runtimes: ["claude-code", "codex"],
			problems: [{ path: ".claude/settings.json", message: "Not valid JSON" }],
		});
		const assetId = (key: string) => detail?.assets.find((asset) => asset.key === key)?.id;
		const byRuntime = new Map(detail?.agents.map((agent) => [agent.runtime, agent]));
		expect(byRuntime.get("claude-code")?.assetIds.sort()).toEqual(
			[assetId("CLAUDE.md"), assetId("AGENTS.md"), assetId(".claude/skills/review")].sort(),
		);
		expect(byRuntime.get("codex")?.assetIds).toEqual([assetId("AGENTS.md")]);
		expect(await stub.overview()).toEqual({ projects: 0, repositories: 1, agents: 2, assets: 3 });
		expect((await stub.listAgents()).map((agent) => agent.name)).toEqual(["Claude Code", "Codex"]);

		const version = await stub.getAssetVersion(assetId("CLAUDE.md") ?? "");
		expect(version).toMatchObject({
			version: 1,
			commit: COMMIT_A,
			files: [{ path: "CLAUDE.md", blob: HELLO_BLOB, size: 6, content: "hello\n" }],
		});
	});

	it("adds a version only when an asset's files change", async () => {
		const stub = registry();
		const [id = ""] = await stub.syncRepositories([github("1")]);
		await stub.applyScan(id, scan());
		const [first] = (await stub.getRepository(id))?.assets ?? [];

		await stub.applyScan(id, scan({ commit: COMMIT_B, scannedAt: 2_000 }));
		const [same] = (await stub.getRepository(id))?.assets ?? [];
		expect(same).toEqual(first);

		await stub.applyScan(
			id,
			scan({ commit: COMMIT_B, scannedAt: 3_000, assets: [instructions("CLAUDE.md", "bye\n")] }),
		);
		const [changed] = (await stub.getRepository(id))?.assets ?? [];
		expect(changed).toMatchObject({ id: first?.id, version: 2 });
		expect(changed?.hash).not.toBe(first?.hash);
		expect((await stub.getAssetVersion(first?.id ?? ""))?.files[0]?.content).toBe("bye\n");
		expect((await stub.getAssetVersion(first?.id ?? "", 1))?.files[0]?.content).toBe("hello\n");
	});

	it("marks what a scan no longer finds as removed, and brings it back with its id", async () => {
		const stub = registry();
		const [id = ""] = await stub.syncRepositories([github("1")]);
		await stub.applyScan(id, scan());
		const before = await stub.getRepository(id);

		await stub.applyScan(id, scan({ scannedAt: 2_000, agents: [], assets: [] }));
		const empty = await stub.getRepository(id);
		expect(empty?.agents).toEqual([]);
		expect(empty?.assets).toEqual([]);
		expect(empty?.repository.runtimes).toEqual([]);
		expect(await stub.overview()).toMatchObject({ agents: 0, assets: 0 });

		await stub.applyScan(id, scan({ scannedAt: 3_000 }));
		const after = await stub.getRepository(id);
		expect(after?.agents.map((agent) => [agent.id, agent.assetIds])).toEqual(
			before?.agents.map((agent) => [agent.id, agent.assetIds]),
		);
		expect(after?.assets.map((asset) => [asset.id, asset.version])).toEqual(
			before?.assets.map((asset) => [asset.id, asset.version]),
		);
	});

	it("ignores a scan older than the last one applied", async () => {
		const stub = registry();
		const [id = ""] = await stub.syncRepositories([github("1")]);
		await stub.applyScan(id, scan({ commit: COMMIT_B, scannedAt: 2_000 }));

		expect(await stub.applyScan(id, scan({ scannedAt: 1_000, agents: [], assets: [] }))).toBe(
			"stale",
		);
		const detail = await stub.getRepository(id);
		expect(detail?.repository.scannedCommit).toBe(COMMIT_B);
		expect(detail?.agents).toHaveLength(1);
	});

	it("gives the same skill the same hash in every repository, wherever it sits", async () => {
		const stub = registry();
		const [a = "", b = ""] = await stub.syncRepositories([github("1"), github("2")]);
		const files = [
			{ path: "SKILL.md", content: "---\nname: review\n---\n" },
			{ path: "scripts/check.sh", content: "#!/bin/sh\n" },
		];
		const review = (path: string, list = files) =>
			scan({ agents: [claude([path])], assets: [skill(path, list)] });

		await stub.applyScan(a, review(".claude/skills/review"));
		await stub.applyScan(b, review(".claude/skills/code-review", [...files].reverse()));
		const hashA = (await stub.getRepository(a))?.assets[0]?.hash;
		const hashB = (await stub.getRepository(b))?.assets[0]?.hash;
		expect(hashA).toBe(hashB);

		const drifted = [files[0], { path: "scripts/check.sh", content: "#!/bin/bash\n" }];
		await stub.applyScan(
			b,
			scan({
				scannedAt: 2_000,
				agents: [claude([".claude/skills/code-review"])],
				assets: [
					skill(
						".claude/skills/code-review",
						drifted.filter((file) => !!file),
					),
				],
			}),
		);
		expect((await stub.getRepository(b))?.assets[0]?.hash).not.toBe(hashA);
	});

	it("keeps large and binary files by blob and size, and their text once a scan brings it", async () => {
		const stub = registry();
		const [id = ""] = await stub.syncRepositories([github("1")]);
		const large = "x".repeat(MAX_KEPT_FILE_BYTES + 1);
		await stub.applyScan(
			id,
			scan({
				agents: [claude([".claude/skills/brand"])],
				assets: [
					skill(".claude/skills/brand", [
						{ path: "SKILL.md", content: large },
						{ path: "hello.txt", blob: HELLO_BLOB, size: 6 },
					]),
				],
			}),
		);
		const assetId = (await stub.getRepository(id))?.assets[0]?.id ?? "";
		expect((await stub.getAssetVersion(assetId))?.files).toEqual([
			{ path: "SKILL.md", blob: expect.any(String), size: large.length, content: null },
			{ path: "hello.txt", blob: HELLO_BLOB, size: 6, content: null },
		]);

		// The same blob, now with its text, in another asset.
		await stub.applyScan(id, scan({ scannedAt: 2_000 }));
		await stub.applyScan(
			id,
			scan({
				scannedAt: 3_000,
				agents: [claude([".claude/skills/brand"])],
				assets: [
					skill(".claude/skills/brand", [
						{ path: "SKILL.md", content: large },
						{ path: "hello.txt", blob: HELLO_BLOB, size: 6 },
					]),
				],
			}),
		);
		const files = (await stub.getAssetVersion(assetId))?.files;
		expect(files?.find((file) => file.path === "hello.txt")?.content).toBe("hello\n");
	});

	it("refuses a scan whose content does not match its blob id, and changes nothing", async () => {
		const stub = registry();
		const [id = ""] = await stub.syncRepositories([github("1")]);
		const forged = instructions("CLAUDE.md", "goodbye\n");
		forged.files = [{ path: "CLAUDE.md", content: "goodbye\n", blob: HELLO_BLOB }];

		await inside(stub, (instance) => {
			// The first asset is written before the second fails, and must be rolled back with it.
			const assets = [instructions("AGENTS.md", "# Agents\n"), forged];
			expect(() => instance.applyScan(id, scan({ assets }))).toThrow(/blob id/);
			expect(() => instance.applyScan(id, scan({ agents: [claude(["missing.md"])] }))).toThrow();
		});
		expect(await stub.overview()).toEqual({ projects: 0, repositories: 1, agents: 0, assets: 0 });
		expect((await stub.getRepository(id))?.repository.scannedCommit).toBeNull();
	});

	it("keeps what earlier scans found when one fails, until the next one succeeds", async () => {
		const stub = registry();
		const [id = ""] = await stub.syncRepositories([github("1")]);
		await stub.applyScan(id, scan());

		expect(await stub.recordScanError(id, "GitHub rate limit")).toBe(true);
		const failed = await stub.getRepository(id);
		expect(failed?.repository.scanError).toBe("GitHub rate limit");
		expect(failed?.agents).toHaveLength(1);

		await stub.applyScan(id, scan({ scannedAt: 2_000 }));
		expect((await stub.getRepository(id))?.repository.scanError).toBeNull();
		expect(await stub.recordScanError("no-such-repository", "x")).toBe(false);
	});
});

const REVIEW = ".claude/skills/review";

/** Scans each repository with a `CLAUDE.md` and one review skill whose SKILL.md says `text`. */
async function withReviewSkills(stub: ReturnType<typeof registry>, texts: string[]) {
	const ids = await stub.syncRepositories(texts.map((_, at) => github(String(at + 1))));
	const skills: string[] = [];
	const claudeMds: string[] = [];
	for (const [at, text] of texts.entries()) {
		const id = ids[at] ?? "";
		await stub.applyScan(
			id,
			scan({
				agents: [claude(["CLAUDE.md", REVIEW])],
				assets: [
					instructions("CLAUDE.md", "hello\n"),
					skill(REVIEW, [{ path: "SKILL.md", content: text }]),
				],
			}),
		);
		const assets = (await stub.getRepository(id))?.assets ?? [];
		skills.push(assets.find((a) => a.key === REVIEW)?.id ?? "");
		claudeMds.push(assets.find((a) => a.key === "CLAUDE.md")?.id ?? "");
	}
	return { repositories: ids, skills, claudeMds };
}

describe("library", () => {
	it("keeps a repository's asset as versions, and shows where each one is used", async () => {
		const stub = registry();
		const {
			skills: [web = "", api = "", docs = ""],
		} = await withReviewSkills(stub, ["Review it.\n", "Review it.\n", "Review it well.\n"]);

		const review = await stub.addToLibrary(web, { name: "review" });
		const detail = await stub.getAsset(review);
		expect(detail).toMatchObject({
			asset: { repositoryId: null, kind: "skill", name: "review", path: null, version: 1 },
			repository: null,
		});
		expect(detail?.version.files.map((file) => file.content)).toEqual(["Review it.\n"]);
		expect(detail?.uses.map((use) => [use.asset.id, use.version]).sort()).toEqual(
			[
				[web, 1],
				[api, 1],
			].sort(),
		);
		expect((await stub.getAsset(web))?.library).toEqual([
			{ asset: expect.objectContaining({ id: review }), version: 1 },
		]);
		expect((await stub.getAsset(docs))?.library).toEqual([]);
		// The library's copy is not another repository with the same content.
		expect((await stub.getAsset(web))?.sameContent).toBe(1);

		// The other repository's text becomes version 2, so the first two are behind.
		expect(await stub.addToLibrary(docs, { libraryAssetId: review })).toBe(review);
		expect(await stub.listLibrary()).toEqual([
			{ asset: expect.objectContaining({ id: review, version: 2 }), uses: 3, behind: 2 },
		]);
		expect((await stub.getAsset(docs))?.library).toEqual([
			{ asset: expect.objectContaining({ id: review }), version: 2 },
		]);

		// Copying content the library asset already has adds nothing.
		await stub.addToLibrary(docs, { libraryAssetId: review });
		expect((await stub.getAsset(review))?.versions.map((v) => v.version)).toEqual([2, 1]);
	});

	it("refuses a taken name, another kind and assets that are not in a repository", async () => {
		const stub = registry();
		const {
			repositories: [repository = ""],
			skills: [web = ""],
		} = await withReviewSkills(stub, ["Review it.\n"]);
		const claudeMd =
			(await stub.getRepository(repository))?.assets.find((a) => a.key === "CLAUDE.md")?.id ?? "";
		const review = await stub.addToLibrary(web, { name: "review" });

		await inside(stub, (instance) => {
			expect(() => instance.addToLibrary(web, { name: "review" })).toThrow(/already has/);
			expect(() => instance.addToLibrary(claudeMd, { libraryAssetId: review })).toThrow(
				/cannot become a version/,
			);
			expect(() => instance.addToLibrary(review, { name: "copy" })).toThrow(/not in a repository/);
			expect(() => instance.addToLibrary(web, { libraryAssetId: "no-such-asset" })).toThrow(
				/does not exist/,
			);
		});
		// The same name is free for another kind.
		expect(await stub.addToLibrary(claudeMd, { name: "review" })).not.toBe(review);
	});

	it("frees a name when its asset leaves the library", async () => {
		const stub = registry();
		const {
			skills: [web = ""],
		} = await withReviewSkills(stub, ["Review it.\n"]);
		const review = await stub.addToLibrary(web, { name: "review" });

		expect(await stub.removeFromLibrary(review)).toBe(true);
		expect(await stub.removeFromLibrary(review)).toBe(false);
		expect(await stub.getAsset(review)).toBeNull();
		expect(await stub.listLibrary()).toEqual([]);
		expect((await stub.getAsset(web))?.library).toEqual([]);
		// Repository assets cannot be removed this way.
		expect(await stub.removeFromLibrary(web)).toBe(false);

		expect(await stub.addToLibrary(web, { name: "review" })).not.toBe(review);
	});
});

describe("library, written in the app", () => {
	const REVIEW = ".claude/skills/review";
	const SKILL_MD = "---\nname: review\ndescription: Reviews a change\n---\nReview it.\n";

	it("creates a typed asset whose hash is what a scan of the same file produces", async () => {
		const stub = registry();
		const [web = ""] = await stub.syncRepositories([github("1")]);
		await stub.applyScan(
			web,
			scan({
				agents: [claude(["CLAUDE.md", REVIEW])],
				assets: [
					instructions("CLAUDE.md", "hello\n"),
					skill(REVIEW, [{ path: "SKILL.md", content: SKILL_MD }]),
				],
			}),
		);

		const review = await stub.createLibraryAsset({ kind: "skill", name: "review", text: SKILL_MD });
		const detail = await stub.getAsset(review);
		expect(detail).toMatchObject({
			asset: {
				repositoryId: null,
				kind: "skill",
				name: "review",
				description: "Reviews a change",
				version: 1,
			},
		});
		expect(detail?.version.files.map((f) => [f.path, f.content])).toEqual([["SKILL.md", SKILL_MD]]);
		// The repository's skill has the same file, so the library counts it as a use.
		expect(detail?.uses).toHaveLength(1);

		const rules = await stub.createLibraryAsset({
			kind: "instructions",
			name: "House rules",
			text: "hello\n",
		});
		expect((await stub.getAsset(rules))?.version.files.map((f) => f.path)).toEqual(["AGENTS.md"]);
		// Named after an agent's own file, it is that file, so the repository's CLAUDE.md is a use.
		const claudeMd = await stub.createLibraryAsset({
			kind: "instructions",
			name: "CLAUDE.md",
			text: "hello\n",
		});
		const claudeDetail = await stub.getAsset(claudeMd);
		expect(claudeDetail?.version.files.map((f) => f.path)).toEqual(["CLAUDE.md"]);
		expect(claudeDetail?.uses).toHaveLength(1);
		const prompt = await stub.createLibraryAsset({
			kind: "prompt",
			name: "Fix It",
			text: "Fix.\n",
		});
		expect((await stub.getAsset(prompt))?.version.files.map((f) => f.path)).toEqual(["fix-it.md"]);
	});

	it("refuses a taken name for a kind and text that is too large", async () => {
		const stub = registry();
		await stub.createLibraryAsset({ kind: "prompt", name: "fix", text: "a\n" });
		await inside(stub, (instance) => {
			expect(() =>
				instance.createLibraryAsset({ kind: "prompt", name: "fix", text: "b\n" }),
			).toThrow(/already has a prompt named fix/);
			expect(() =>
				instance.createLibraryAsset({
					kind: "prompt",
					name: "big",
					// Fewer characters than the limit, more bytes.
					text: "é".repeat(MAX_KEPT_FILE_BYTES / 2 + 1),
				}),
			).toThrow(/too large/);
		});
		// The same name is free for another kind.
		await stub.createLibraryAsset({ kind: "instructions", name: "fix", text: "a\n" });
	});

	it("adds a version only when the text changes, and keeps the description in step", async () => {
		const stub = registry();
		const review = await stub.createLibraryAsset({ kind: "skill", name: "review", text: SKILL_MD });
		const edit = (content: string) =>
			stub.editLibraryAsset({ libraryAssetId: review, files: [{ path: "SKILL.md", content }] });

		expect(await edit(SKILL_MD)).toBe(1);
		expect((await stub.getAsset(review))?.versions).toHaveLength(1);

		const next = SKILL_MD.replace("Reviews a change", "Reviews a diff");
		expect(await edit(next)).toBe(2);
		const detail = await stub.getAsset(review);
		expect(detail?.asset).toMatchObject({ version: 2, description: "Reviews a diff" });
		expect(detail?.versions.map((v) => v.version)).toEqual([2, 1]);
		expect((await stub.getAsset(review, 1))?.version.files[0]?.content).toBe(SKILL_MD);

		// A repository that carries the edited text is counted; one with the old text is behind.
		const [web = "", api = ""] = await stub.syncRepositories([github("1"), github("2")]);
		for (const [id, text] of [
			[web, next],
			[api, SKILL_MD],
		] as const) {
			await stub.applyScan(
				id,
				scan({
					agents: [claude([REVIEW])],
					assets: [skill(REVIEW, [{ path: "SKILL.md", content: text }])],
				}),
			);
		}
		expect(await stub.listLibrary()).toEqual([
			{ asset: expect.objectContaining({ id: review, version: 2 }), uses: 2, behind: 1 },
		]);
	});

	it("refuses to edit a repository asset, a missing file or a removed asset", async () => {
		const stub = registry();
		const [web = ""] = await stub.syncRepositories([github("1")]);
		await stub.applyScan(
			web,
			scan({ agents: [claude(["CLAUDE.md"])], assets: [instructions("CLAUDE.md", "hello\n")] }),
		);
		const repositoryAsset = (await stub.getRepository(web))?.assets[0]?.id ?? "";
		const rules = await stub.createLibraryAsset({
			kind: "instructions",
			name: "rules",
			text: "a\n",
		});
		const edit = (libraryAssetId: string, path: string) => ({
			libraryAssetId,
			files: [{ path, content: "x\n" }],
		});
		await inside(stub, (instance) => {
			expect(() => instance.editLibraryAsset(edit(repositoryAsset, "CLAUDE.md"))).toThrow(
				/only library assets/i,
			);
			expect(() => instance.editLibraryAsset(edit(rules, "nope.md"))).toThrow(/no file/i);
		});
		await stub.removeFromLibrary(rules);
		await inside(stub, (instance) => {
			expect(() => instance.editLibraryAsset(edit(rules, "AGENTS.md"))).toThrow(/does not exist/);
		});
	});
});

describe("setups", () => {
	const paths = (detail: { files: { path: string }[] } | null) =>
		detail?.files.map((file) => file.path);

	it("pin library versions and preview what they write until a pin moves", async () => {
		const stub = registry();
		const {
			skills: [web = "", docs = ""],
			claudeMds: [claudeMd = ""],
		} = await withReviewSkills(stub, ["Review it.\n", "Review it well.\n"]);
		const review = await stub.addToLibrary(web, { name: "review" });
		const rules = await stub.addToLibrary(claudeMd, { name: "CLAUDE.md" });

		const setup = await stub.createSetup({
			name: "Reviewers",
			description: "  ",
			runtimes: ["codex", "claude-code", "codex"],
		});
		expect(setup).toMatchObject({ description: null, runtimes: ["claude-code", "codex"] });
		await stub.setSetupAssets(setup.id, [
			{ assetId: review, version: 1 },
			{ assetId: rules, version: 1 },
		]);

		const detail = await stub.getSetup(setup.id);
		expect(
			detail?.assets.map(({ asset, version, removed }) => [asset.id, version, removed]),
		).toEqual([
			[rules, 1, false],
			[review, 1, false],
		]);
		// Claude Code reads its own CLAUDE.md and skill folder; Codex reads the shared one.
		expect(paths(detail)).toEqual([
			".agents/skills/review/SKILL.md",
			".claude/skills/review/SKILL.md",
			"CLAUDE.md",
		]);
		expect(detail?.files[0]?.content).toBe("Review it.\n");
		expect(detail?.problems).toEqual([]);
		expect(await stub.listSetups()).toEqual([
			{ setup: expect.objectContaining({ id: setup.id }), assets: 2, updates: 0 },
		]);

		// A new version in the library is an update, and changes nothing until the pin moves.
		await stub.addToLibrary(docs, { libraryAssetId: review });
		expect((await stub.listSetups())[0]?.updates).toBe(1);
		const behind = await stub.getSetup(setup.id);
		expect(behind?.assets[1]).toMatchObject({ asset: { version: 2 }, version: 1 });
		expect(behind?.files[0]?.content).toBe("Review it.\n");

		await stub.setSetupAssets(setup.id, [
			{ assetId: review, version: 2 },
			{ assetId: rules, version: 1 },
		]);
		expect((await stub.listSetups())[0]?.updates).toBe(0);
		expect((await stub.getSetup(setup.id))?.files[0]?.content).toBe("Review it well.\n");

		// Only Cursor: the Claude Code text is not Cursor's, and the skill goes to the shared folder.
		await stub.updateSetup(setup.id, { name: "Cursor", description: null, runtimes: ["cursor"] });
		expect(paths(await stub.getSetup(setup.id))).toEqual([".agents/skills/review/SKILL.md"]);
	});

	it("refuse pins that are not library versions, and keep one whose asset left", async () => {
		const stub = registry();
		const {
			skills: [web = ""],
		} = await withReviewSkills(stub, ["Review it.\n"]);
		const review = await stub.addToLibrary(web, { name: "review" });
		const runtimes = ["claude-code" as const];
		const setup = await stub.createSetup({ name: "Reviewers", description: null, runtimes });
		await stub.setSetupAssets(setup.id, [{ assetId: review, version: 1 }]);

		await inside(stub, (instance) => {
			expect(() => instance.setSetupAssets(setup.id, [{ assetId: web, version: 1 }])).toThrow(
				/does not exist/,
			);
			expect(() => instance.setSetupAssets(setup.id, [{ assetId: review, version: 9 }])).toThrow(
				/has no version 9/,
			);
			const twice = { assetId: review, version: 1 };
			expect(() => instance.setSetupAssets(setup.id, [twice, twice])).toThrow(/pinned once/);
			expect(() =>
				instance.createSetup({ name: "Nobody", description: null, runtimes: [] }),
			).toThrow(/at least one/);
		});
		// A refused change leaves the pins as they were.
		expect((await stub.getSetup(setup.id))?.assets).toHaveLength(1);

		// Leaving the library does not change what the setup writes.
		await stub.removeFromLibrary(review);
		const kept = await stub.getSetup(setup.id);
		expect(kept?.assets[0]).toMatchObject({ removed: true, version: 1 });
		expect(paths(kept)).toEqual([".claude/skills/review/SKILL.md"]);
		await stub.setSetupAssets(setup.id, [{ assetId: review, version: 1 }]);
		const other = await stub.createSetup({ name: "Other", description: null, runtimes });
		await inside(stub, (instance) => {
			expect(() => instance.setSetupAssets(other.id, [{ assetId: review, version: 1 }])).toThrow(
				/no longer in the library/,
			);
		});

		expect(await stub.setSetupAssets("no-such-setup", [])).toBeNull();
		expect(await stub.getSetup("no-such-setup")).toBeNull();
		expect(await stub.deleteSetup(setup.id)).toBe(true);
		expect(await stub.deleteSetup(setup.id)).toBe(false);
		expect((await stub.listSetups()).map((entry) => entry.setup.name)).toEqual(["Other"]);
	});

	it("are applied only with files to write, through a GitHub App", async () => {
		const stub = registry();
		const {
			repositories: [repository = ""],
			skills: [web = ""],
		} = await withReviewSkills(stub, ["Review it.\n"]);
		const setup = await stub.createSetup({
			name: "Reviewers",
			description: null,
			runtimes: ["claude-code"],
		});
		const refused = (message: string) => ({ status: "refused", message });

		expect(await stub.applySetup("no-such-setup", repository)).toEqual(
			refused("That setup does not exist"),
		);
		expect(await stub.applySetup(setup.id, "no-such-repository")).toEqual(
			refused("That repository does not exist"),
		);
		expect(await stub.applySetup(setup.id, repository)).toEqual(
			refused("This setup writes no files yet"),
		);
		await stub.setSetupAssets(setup.id, [
			{ assetId: await stub.addToLibrary(web, { name: "review" }), version: 1 },
		]);
		// The test worker has no GitHub App.
		expect(await stub.applySetup(setup.id, repository, "https://agents.test/x")).toEqual(
			refused("GitHub is not set up on this server"),
		);
		expect((await stub.getSetup(setup.id))?.applications).toEqual([]);
		expect((await stub.getRepository(repository))?.applications).toEqual([]);
	});
});

describe("importSetup", () => {
	const RULES = "Be brief.\n";
	const SKILL_MD = "---\nname: review\ndescription: Reviews a change\n---\nReview it.\n";
	const input = (rules = RULES, skillText = SKILL_MD) => ({
		name: "Baseline",
		description: "Rules and a skill",
		runtimes: ["codex" as const, "claude-code" as const],
		assets: [
			{
				kind: "instructions" as const,
				name: "Working agreements",
				files: [{ path: "AGENTS.md", content: rules }],
			},
			{
				kind: "skill" as const,
				name: "review",
				description: "Reviews a change",
				files: [
					{ path: "SKILL.md", content: skillText },
					{ path: "scripts/check.sh", content: "echo ok\n" },
				],
			},
		],
	});
	const pins = async (stub: ReturnType<typeof registry>, setupId: string) =>
		Object.fromEntries(
			(await stub.getSetup(setupId))?.assets.map(({ asset, version }) => [asset.name, version]) ??
				[],
		);

	it("creates the library assets at version 1 and a setup that pins them", async () => {
		const stub = registry();
		const id = await stub.importSetup(input());
		const detail = await stub.getSetup(id);
		expect(detail?.setup).toMatchObject({
			name: "Baseline",
			description: "Rules and a skill",
			runtimes: ["claude-code", "codex"],
		});
		expect(await pins(stub, id)).toEqual({ "Working agreements": 1, review: 1 });
		expect(detail?.problems).toEqual([]);
		expect(detail?.files.map((file) => file.path)).toEqual([
			".agents/skills/review/SKILL.md",
			".agents/skills/review/scripts/check.sh",
			".claude/skills/review/SKILL.md",
			".claude/skills/review/scripts/check.sh",
			"AGENTS.md",
			"CLAUDE.md",
		]);
		const library = await stub.listLibrary();
		expect(
			library.map((entry) => [entry.asset.kind, entry.asset.name, entry.asset.version]),
		).toEqual(
			expect.arrayContaining([
				["instructions", "Working agreements", 1],
				["skill", "review", 1],
			]),
		);
		expect(library).toHaveLength(2);
	});

	it("reuses assets whose files are already in the library, adding no version", async () => {
		const stub = registry();
		const first = await stub.importSetup(input());
		const second = await stub.importSetup(input());
		expect(second).not.toBe(first);
		expect(await stub.listLibrary()).toHaveLength(2);
		expect(await pins(stub, second)).toEqual(await pins(stub, first));
		for (const { asset } of await stub.listLibrary()) {
			expect((await stub.getAsset(asset.id))?.versions).toHaveLength(1);
		}
		expect(await stub.listSetups()).toHaveLength(2);
	});

	it("adds changed files as a new version of the same asset and leaves older pins alone", async () => {
		const stub = registry();
		const first = await stub.importSetup(input());
		const second = await stub.importSetup(input("Be brief, and kind.\n"));
		expect(await pins(stub, first)).toEqual({ "Working agreements": 1, review: 1 });
		expect(await pins(stub, second)).toEqual({ "Working agreements": 2, review: 1 });
		expect(await stub.listLibrary()).toHaveLength(2);
		// The old text comes back as the old version, not as a third.
		const third = await stub.importSetup(input());
		expect(await pins(stub, third)).toEqual({ "Working agreements": 1, review: 1 });
	});

	it("ignores library assets that were removed, and keeps pins on them", async () => {
		const stub = registry();
		const first = await stub.importSetup(input());
		const asset = (await stub.listLibrary()).find((e) => e.asset.name === "review")?.asset;
		await stub.removeFromLibrary(asset?.id ?? "");
		const second = await stub.importSetup(input());
		expect((await pins(stub, second))?.review).toBe(1);
		expect(
			(await stub.getSetup(second))?.assets.find((a) => a.asset.name === "review")?.asset.id,
		).not.toBe(asset?.id);
		expect((await stub.getSetup(first))?.assets.some((a) => a.removed)).toBe(true);
	});

	it("refuses invalid input and stores nothing when one asset is refused", async () => {
		const stub = registry();
		await inside(stub, (instance) => {
			expect(() => instance.importSetup({ ...input(), runtimes: [] })).toThrow();
			expect(() => instance.importSetup({ ...input(), assets: [] })).toThrow();
			const [rules] = input().assets;
			expect(() => instance.importSetup({ ...input(), assets: [rules, rules] as never })).toThrow(
				/Another instructions is named/,
			);
			expect(() =>
				instance.importSetup({
					...input(),
					assets: [{ ...input().assets[0], files: [{ path: "../x", content: "a" }] }] as never,
				}),
			).toThrow();
			expect(() =>
				instance.importSetup(input(RULES, `${"é".repeat(MAX_KEPT_FILE_BYTES / 2 + 1)}`) as never),
			).toThrow(/too large/);
		});
		expect(await stub.listLibrary()).toEqual([]);
		expect(await stub.listSetups()).toEqual([]);
	});
});

describe("pull request check evidence", () => {
	const keysWithPrefix = async (stub: ReturnType<typeof registry>, prefix: string) =>
		runInDurableObject(stub, (_instance: RegistryDO, state) =>
			[...state.storage.kv.list({ prefix })].map(([key]) => key),
		);

	const expireCloseRetention = async (stub: ReturnType<typeof registry>) =>
		runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const entries = [...state.storage.kv.list({ prefix: "pull-request-evidence-retention:" })];
			expect(entries).toHaveLength(1);
			const [key, retention] = entries[0] as [
				string,
				{ repository: string; number: number; expiresAt: number },
			];
			const indexPrefix = "pull-request-evidence-retention-expiry:";
			const indexEntries = [...state.storage.kv.list({ prefix: indexPrefix })];
			expect(indexEntries).toHaveLength(1);
			const [indexKey, indexValue] = indexEntries[0] as [string, string];
			const expiresAt = Date.now() - 1;
			state.storage.kv.put(key, { ...retention, expiresAt });
			state.storage.kv.delete(indexKey);
			state.storage.kv.put(
				`${indexPrefix}${String(expiresAt).padStart(16, "0")}${indexKey.slice(indexPrefix.length + 16)}`,
				indexValue,
			);
			return expiresAt;
		});

	it("keeps missing, cleared and unknown evidence apart for one exact head", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);

		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: null });
		expect(await stub.pullRequestNeedingEvidence("7", 5, COMMIT_A)).toBeNull();

		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({
			owner: "acme",
			name: "site",
			missingWhy: true,
		});
		expect(await stub.pullRequestNeedingEvidence("7", 5, COMMIT_A)).toEqual({
			owner: "acme",
			name: "site",
		});

		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, false);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: false });
		expect(await stub.pullRequestNeedingEvidence("7", 5, COMMIT_A)).toBeNull();
	});

	it("retains independently compared heads and scopes evidence to a repository and PR", async () => {
		const stub = registry();
		const other = registry();
		await stub.syncRepositories([github("7", "site"), github("8", "other")]);
		await other.syncRepositories([github("7", "site")]);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_B, false);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: true });
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({ missingWhy: false });
		expect(await stub.pullRequestEvidence("7", 6, COMMIT_A)).toMatchObject({ missingWhy: null });
		expect(await stub.pullRequestEvidence("8", 5, COMMIT_A)).toMatchObject({ missingWhy: null });
		expect(await other.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: null });

		await stub.recordPullRequestEvidence("7", 6, COMMIT_A, false);
		await stub.recordPullRequestEvidence("8", 5, COMMIT_A, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: true });
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({ missingWhy: false });
	});

	it("keeps evidence through close and reopen, then blocks late records after a merge", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site"), github("8", "other")]);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_B, false);
		await stub.recordPullRequestEvidence("7", 6, COMMIT_A, true);
		await stub.recordPullRequestEvidence("8", 5, COMMIT_A, true);

		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);
		expect(await keysWithPrefix(stub, "pull-request-evidence-retention:")).toHaveLength(1);
		await stub.recordPullRequest("github", "7", 5, "open", 2_000);
		expect(await keysWithPrefix(stub, "pull-request-evidence-retention:")).toHaveLength(0);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: true });
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({ missingWhy: false });
		await stub.recordPullRequest("github", "7", 5, "merged", 3_000);
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: null });
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({ missingWhy: null });
		await stub.removeInstallation("100");
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toBeNull();
		await stub.syncRepositories([github("7", "site"), github("8", "other")]);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_B, false);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: null });
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({ missingWhy: null });
		expect(await stub.pullRequestEvidence("7", 6, COMMIT_A)).toMatchObject({ missingWhy: true });
		expect(await stub.pullRequestEvidence("8", 5, COMMIT_A)).toMatchObject({ missingWhy: true });
	});

	it("expires evidence of an unmerged close and ignores a late comparison", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_B, false);
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);

		await expireCloseRetention(stub);

		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: null });
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: null });
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, false);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_B, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: null });
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toEqual([]);
		expect(await keysWithPrefix(stub, "pull-request-evidence-retention:")).toHaveLength(1);

		await stub.recordPullRequest("github", "7", 5, "open", 2_000);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: null });
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({ missingWhy: null });
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toEqual([]);
		expect(await keysWithPrefix(stub, "pull-request-evidence-retention:")).toEqual([]);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: true });
		await stub.recordPullRequest("github", "7", 5, "merged", 3_000);
		expect(await keysWithPrefix(stub, "pull-request-evidence-retention:")).toEqual([]);
	});

	it("sweeps expired close retention without waiting for a reopen", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);
		await expireCloseRetention(stub);

		await inside(stub, async (instance) => instance.alarm());
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: null });
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toEqual([]);
		const fence = await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const entries = [...state.storage.kv.list({ prefix: "pull-request-evidence-retention:" })];
			expect(entries).toHaveLength(1);
			return entries[0]?.[1] as { sweptAt?: number };
		});
		expect(fence.sweptAt).toEqual(expect.any(Number));
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_B, false);
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toEqual([]);
		expect(await keysWithPrefix(stub, "pull-request-evidence-retention:")).toHaveLength(1);
	});

	it("orders close and reopen redeliveries and readmits evidence after a genuine reopen", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		const staleOpenObservation = await stub.beginPullRequestObservation("github", "7", 5);
		await stub.recordPullRequest("github", "7", 5, "closed", 2_000);
		const readRetention = async () =>
			runInDurableObject(stub, (_instance: RegistryDO, state) => {
				const entries = [...state.storage.kv.list({ prefix: "pull-request-evidence-retention:" })];
				expect(entries).toHaveLength(1);
				return entries[0]?.[1] as { expiresAt: number; sweptAt?: number };
			});
		const original = await readRetention();

		// Older and equal-time opens cannot clear the close; an older close cannot renew it either.
		await stub.recordPullRequest("github", "7", 5, "open", 1_000);
		expect(await readRetention()).toEqual(original);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: true });
		await stub.recordPullRequest(
			"github",
			"7",
			5,
			"open",
			2_000,
			staleOpenObservation ?? undefined,
		);
		expect(await readRetention()).toEqual(original);
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);
		expect(await readRetention()).toEqual(original);

		await expireCloseRetention(stub);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toEqual([]);

		// A strictly newer open first finishes the expired deletion, then lifts the fence.
		await stub.recordPullRequest("github", "7", 5, "open", 3_000);
		expect(await keysWithPrefix(stub, "pull-request-evidence-retention:")).toEqual([]);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: true });
	});

	it("lets the fresher equal-time provider read converge while a stale read cannot win", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		await stub.recordPullRequest("github", "7", 5, "closed", 2_000);
		const readRetention = async () =>
			runInDurableObject(
				stub,
				(_instance: RegistryDO, state) =>
					[...state.storage.kv.list({ prefix: "pull-request-evidence-retention:" })].length,
			);
		expect(await readRetention()).toBe(1);

		// The close and reopen happened inside one provider timestamp second. The close redelivery's
		// provider read started before the reopen's read, so its older admission cannot win after the
		// fresher open read has converged.
		const staleClose = await stub.beginPullRequestObservation("github", "7", 5);
		const freshOpen = await stub.beginPullRequestObservation("github", "7", 5);
		await stub.recordPullRequest("github", "7", 5, "open", 2_000, freshOpen ?? undefined);
		expect(await readRetention()).toBe(0);
		await stub.recordPullRequest("github", "7", 5, "closed", 2_000, staleClose ?? undefined);
		expect(await readRetention()).toBe(0);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_B, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({ missingWhy: true });
	});

	it("arms the durable alarm when a scoped provider observation is admitted", async () => {
		const stub = registry();
		const generation = await stub.reserveInstallationInventory("100", "connection-one");
		await stub.reconcileInstallation(
			"100",
			[github("7", "site")],
			"connection-one",
			generation ?? "",
		);

		await runInDurableObject(stub, async (instance: RegistryDO, state) => {
			state.storage.sql.exec("DELETE FROM scan_requests");
			await state.storage.deleteAlarm();
			const observation = await instance.beginPullRequestObservation(
				"github",
				"7",
				5,
				"connection-one",
			);
			expect(observation).toBe(1);
			const work = state.storage.kv.get<{ nextAt: number; observationVersion?: number }>(
				"pull-request-lifecycle-reconcile:100:7:5",
			);
			expect(work?.observationVersion).toBe(observation);
			expect(await state.storage.getAlarm()).toBe(work?.nextAt);
		});
	});

	it("does not recreate reconciliation after its admitted observation already resolved", async () => {
		const stub = registry();
		const generation = await stub.reserveInstallationInventory("100", "connection-one");
		await stub.reconcileInstallation(
			"100",
			[github("7", "site")],
			"connection-one",
			generation ?? "",
		);
		const observation = await stub.beginPullRequestObservation("github", "7", 5, "connection-one");
		expect(observation).toBe(1);
		await stub.recordPullRequest("github", "7", 5, "open", 1_000, observation ?? undefined);
		expect(await keysWithPrefix(stub, "pull-request-lifecycle-reconcile:")).toEqual([]);

		expect(
			await stub.enqueuePullRequestReconciliation(
				"github",
				"7",
				"100",
				5,
				"connection-one",
				observation ?? 0,
			),
		).toBe(false);
		expect(await keysWithPrefix(stub, "pull-request-lifecycle-reconcile:")).toEqual([]);
		expect(await keysWithPrefix(stub, "pull-request-lifecycle-reconcile-due:")).toEqual([]);
	});

	it("queues lifecycle reconciliation for tracked pull requests when a repository reconnects", async () => {
		const stub = registry();
		await stub.reconcileInstallation("100", [github("7", "site")]);
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);

		// The repository disappears while disconnected, then the next provider inventory brings it
		// back. Synchronizing it queues a scoped reconciliation instead of trusting the stale fence.
		await stub.reconcileInstallation("100", []);
		await stub.reconcileInstallation("100", [github("7", "site")]);
		expect(await keysWithPrefix(stub, "pull-request-lifecycle-reconcile:")).toEqual([
			"pull-request-lifecycle-reconcile:100:7:5",
		]);
	});

	it("does not queue lifecycle reconciliation for an ordinary inventory refresh", async () => {
		const stub = registry();
		await stub.reconcileInstallation("100", [github("7", "site")]);
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);

		await stub.reconcileInstallation("100", [github("7", "site")]);
		expect(await keysWithPrefix(stub, "pull-request-lifecycle-reconcile:")).toEqual([]);

		await stub.recordPullRequest("github", "7", 5, "merged", 2_000);
		await stub.reconcileInstallation("100", []);
		await stub.reconcileInstallation("100", [github("7", "site")]);
		expect(await keysWithPrefix(stub, "pull-request-lifecycle-reconcile:")).toEqual([]);
	});

	it("retires lifecycle reconciliation when its installation is removed", async () => {
		const stub = registry();
		await stub.reconcileInstallation("100", [github("7", "site")]);
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);
		await stub.reconcileInstallation("100", []);
		await stub.reconcileInstallation("100", [github("7", "site")]);
		expect(await keysWithPrefix(stub, "pull-request-lifecycle-reconcile:")).toHaveLength(1);

		await stub.removeInstallation("100");
		expect(await keysWithPrefix(stub, "pull-request-lifecycle-reconcile:")).toEqual([]);
		expect(await keysWithPrefix(stub, "pull-request-lifecycle-reconcile-due:")).toEqual([]);
	});

	it("retries fresh evidence while its expired-close reconciliation is unresolved", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);
		await expireCloseRetention(stub);
		await stub.enqueuePullRequestReconciliation("github", "7", "100", 5);

		// The expired close is still a fence, but the queued provider reconciliation means this fresh
		// comparison must come back through the runtime outbox instead of being acknowledged and lost.
		await inside(stub, (instance) => {
			expect(() => instance.recordPullRequestEvidence("7", 5, COMMIT_B, true)).toThrow(
				"still draining",
			);
		});
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({ missingWhy: null });

		// The reconciling provider read is open. A successful worker removes the scoped row after
		// recording that answer, and the runtime's replay is then admitted.
		await stub.recordPullRequest("github", "7", 5, "open", 2_000);
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const key = "pull-request-lifecycle-reconcile:100:7:5";
			const work = state.storage.kv.get<{ nextAt: number }>(key);
			expect(work).toBeDefined();
			if (work) {
				state.storage.kv.delete(
					`pull-request-lifecycle-reconcile-due:${String(work.nextAt).padStart(16, "0")}:100:7:5`,
				);
			}
			state.storage.kv.delete(key);
		});
		await stub.recordPullRequestEvidence("7", 5, COMMIT_B, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({ missingWhy: true });
	});

	it("retains a suspended reconciliation as unresolved while allowing a signed event to resume it", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);
		await expireCloseRetention(stub);
		await stub.enqueuePullRequestReconciliation("github", "7", "100", 5);
		const key = "pull-request-lifecycle-reconcile:100:7:5";
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const work = state.storage.kv.get<{
				attempts: number;
				nextAt: number;
				version: string;
				suspendedAt?: number;
			}>(key);
			if (!work) throw new Error("Expected reconciliation work");
			state.storage.kv.delete(
				`pull-request-lifecycle-reconcile-due:${String(work.nextAt).padStart(16, "0")}:100:7:5`,
			);
			state.storage.kv.put(key, { ...work, attempts: 5, suspendedAt: Date.now() });
		});

		// Retry suspension stops provider work, but must not erase the unresolved lifecycle fact:
		// fresh evidence behind the expired close remains retriable rather than acknowledged.
		await inside(stub, (instance) => {
			expect(() => instance.recordPullRequestEvidence("7", 5, COMMIT_B, true)).toThrow(
				"still draining",
			);
		});
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({ missingWhy: null });

		// A fresh signed event can resume the same scoped uncertainty without losing its connection
		// to the expired fence.
		await stub.enqueuePullRequestReconciliation("github", "7", "100", 5);
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const work = state.storage.kv.get<{ suspendedAt?: number }>(key);
			expect(work?.suspendedAt).toBeUndefined();
			expect([
				...state.storage.kv.list({ prefix: "pull-request-lifecycle-reconcile-due:" }),
			]).toHaveLength(1);
		});
	});

	it("preserves the first fresh evidence write after a reopen drains a 101-row tail", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		for (let index = 0; index < 101; index += 1) {
			await stub.recordPullRequestEvidence("7", 5, index.toString(16).padStart(40, "0"), true);
		}
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);
		await expireCloseRetention(stub);

		// The ordered reopen starts the bounded drain. The first fresh write finishes the one-row
		// remainder and is kept rather than being acknowledged and dropped with the old tail.
		await stub.recordPullRequest("github", "7", 5, "open", 2_000);
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toHaveLength(1);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: true });
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toEqual([
			`pull-request-evidence:${(await stub.listRepositories())[0]?.id}:5:${COMMIT_A}`,
		]);
		expect(await keysWithPrefix(stub, "pull-request-evidence-retention:")).toEqual([]);
	});

	it("makes a fresh evidence write retriable while a longer reopen tail drains", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		for (let index = 0; index < 201; index += 1) {
			await stub.recordPullRequestEvidence("7", 5, index.toString(16).padStart(40, "0"), true);
		}
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);
		await expireCloseRetention(stub);
		await stub.recordPullRequest("github", "7", 5, "open", 2_000);

		await inside(stub, (instance) => {
			expect(() => instance.recordPullRequestEvidence("7", 5, COMMIT_A, true)).toThrow(
				"still draining",
			);
		});
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toHaveLength(1);
		await stub.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		expect(await stub.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({ missingWhy: true });
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toHaveLength(1);
	});

	it("bounds each retention sweep and finishes a long evidence tail on a later alarm", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		for (let index = 0; index < 101; index += 1) {
			await stub.recordPullRequestEvidence("7", 5, index.toString(16).padStart(40, "0"), true);
		}
		await stub.recordPullRequest("github", "7", 5, "closed", 1_000);
		await expireCloseRetention(stub);

		await inside(stub, async (instance) => instance.alarm());
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toHaveLength(1);
		let fence = await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const entries = [...state.storage.kv.list({ prefix: "pull-request-evidence-retention:" })];
			expect(entries).toHaveLength(1);
			return entries[0]?.[1] as { sweptAt?: number };
		});
		expect(fence.sweptAt).toBeUndefined();
		expect(await keysWithPrefix(stub, "pull-request-evidence-retention-expiry:")).toHaveLength(1);

		await inside(stub, async (instance) => instance.alarm());
		expect(await keysWithPrefix(stub, "pull-request-evidence:")).toEqual([]);
		fence = await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const entries = [...state.storage.kv.list({ prefix: "pull-request-evidence-retention:" })];
			expect(entries).toHaveLength(1);
			return entries[0]?.[1] as { sweptAt?: number };
		});
		expect(fence.sweptAt).toEqual(expect.any(Number));
		expect(await keysWithPrefix(stub, "pull-request-evidence-retention-expiry:")).toEqual([]);
	});

	it("refuses evidence writes on a moving registry and accepts retries on the destination", async () => {
		const source = registry();
		const destination = registry();
		await source.syncRepositories([github("7", "site")]);
		await source.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		await source.recordPullRequest("github", "7", 5, "closed", 1_000);
		const [repository] = await source.listRepositories();
		if (!repository) throw new Error("Expected a repository");
		const statusKey = `check-evidence-status-work:7:${COMMIT_A}`;
		const statusWork = {
			externalId: "7",
			head: COMMIT_A,
			repositoryId: repository.id,
			installationId: "100",
			attempts: 1,
			nextAt: Date.now() + 60_000,
			version: crypto.randomUUID(),
			hints: [5],
			overflow: false,
		};
		await runInDurableObject(source, (_instance: RegistryDO, state) =>
			state.storage.kv.put(statusKey, statusWork),
		);
		const token = crypto.randomUUID();
		const frozen = await source.moveOut(token, "eu");
		expect(frozen).toMatchObject({ frozen: true });
		await inside(source, async (instance) => {
			expect(() => instance.recordPullRequestEvidence("7", 5, COMMIT_B, false)).toThrow(
				MOVING_MESSAGE,
			);
			await expect(instance.recordPullRequest("github", "7", 5, "merged", 2_000)).rejects.toThrow(
				MOVING_MESSAGE,
			);
			await expect(instance.recordPullRequest("github", "7", 5, "closed", 2_000)).rejects.toThrow(
				MOVING_MESSAGE,
			);
		});
		await source.moveThaw(token);
		await moveWorkspace(
			{
				registry: { from: source, to: destination },
				conversation: () => {
					throw new Error("This workspace has no conversations.");
				},
				from: "",
				to: "eu",
				record: async () => {},
			},
			{ retryMs: 1 },
		);
		await runInDurableObject(destination, (_instance: RegistryDO, state) => {
			expect(state.storage.kv.get(statusKey)).toEqual(statusWork);
			expect([
				...state.storage.kv.list({ prefix: "pull-request-evidence-retention:" }),
			]).toHaveLength(1);
			expect([
				...state.storage.kv.list({ prefix: "pull-request-evidence-retention-expiry:" }),
			]).toHaveLength(1);
		});
		expect(await destination.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({
			missingWhy: true,
		});
		await destination.recordPullRequestEvidence("7", 5, COMMIT_B, false);
		expect(await destination.pullRequestEvidence("7", 5, COMMIT_B)).toMatchObject({
			missingWhy: false,
		});
		await destination.recordPullRequest("github", "7", 5, "merged", 3_000);
		await destination.recordPullRequestEvidence("7", 5, COMMIT_A, true);
		expect(await destination.pullRequestEvidence("7", 5, COMMIT_A)).toMatchObject({
			missingWhy: null,
		});
	});
});

it("keeps a future evidence retry dormant when another alarm runs", async () => {
	const stub = registry();
	await stub.syncRepositories([github("177", "future")]);
	const [repository] = await stub.listRepositories();
	if (!repository) throw new Error("Expected a repository");
	const key = `check-evidence-status-work:177:${COMMIT_A}`;
	const work = {
		externalId: "177",
		head: COMMIT_A,
		repositoryId: repository.id,
		installationId: "100",
		owner: "acme",
		name: "future",
		attempts: 1,
		nextAt: Date.now() + 60_000,
		version: crypto.randomUUID(),
		hints: [5],
		overflow: false,
	};
	await runInDurableObject(stub, async (instance: RegistryDO, state) => {
		state.storage.kv.put(key, work);
		await instance.alarm();
		expect(state.storage.kv.get(key)).toEqual(work);
		state.storage.kv.put(key, { ...work, nextAt: Date.now() - 1 });
		await instance.alarm();
		const retried = state.storage.kv.get<typeof work>(key);
		expect(retried?.attempts).toBe(2);
		expect(retried?.nextAt).toBeGreaterThan(Date.now());
	});
});

it("retires an overflowing status census after a day", async () => {
	const stub = registry();
	await stub.syncRepositories([github("178", "overflow")]);
	const [repository] = await stub.listRepositories();
	if (!repository) throw new Error("Expected a repository");
	const key = `check-evidence-status-work:178:${COMMIT_A}`;
	await runInDurableObject(stub, async (instance: RegistryDO, state) => {
		const work = {
			externalId: "178",
			head: COMMIT_A,
			repositoryId: repository.id,
			installationId: "100",
			owner: "acme",
			name: "overflow",
			attempts: 4,
			nextAt: Date.now() - 1,
			version: crypto.randomUUID(),
			hints: Array.from({ length: 32 }, (_, index) => index + 1),
			overflow: true,
			overflowAt: Date.now() - 86_400_001,
		};
		state.storage.kv.put(key, work);
		await instance.alarm();
		expect(state.storage.kv.get(key)).toBeDefined();
		state.storage.kv.put(`check-evidence-status-ack:178:${COMMIT_A}`, {
			state: "pending",
			description: "Gateweave could not verify all open pull requests for this head",
			context: "gateweave/check-evidence",
			repositoryId: repository.id,
			installationId: "100",
			owner: "acme",
			name: "overflow",
		});
		state.storage.kv.put(key, work);
		await instance.alarm();
		expect(state.storage.kv.get(key)).toBeUndefined();
	});
});

describe("destroy", () => {
	it("describes an asset: its repository, its readers, its versions and its twins", async () => {
		const stub = registry();
		const [web = "", api = ""] = await stub.syncRepositories([
			github("1", "web"),
			github("2", "api"),
		]);
		await stub.applyScan(web, scan());
		await stub.applyScan(api, scan());
		const assetOf = async (id: string) => (await stub.getRepository(id))?.assets[0]?.id ?? "";
		const asset = await assetOf(web);

		const first = await stub.getAsset(asset);
		expect(first?.repository?.id).toBe(web);
		expect(first?.agents.map((agent) => agent.key)).toEqual(["main"]);
		// The same CLAUDE.md is in api.
		expect(first?.sameContent).toBe(1);

		await stub.applyScan(
			web,
			scan({ commit: COMMIT_B, scannedAt: 2_000, assets: [instructions("CLAUDE.md", "bye\n")] }),
		);
		const second = await stub.getAsset(asset);
		expect(second?.version.files[0]?.content).toBe("bye\n");
		expect(second?.versions.map((version) => [version.version, version.commit])).toEqual([
			[2, COMMIT_B],
			[1, COMMIT_A],
		]);
		expect(second?.sameContent).toBe(0);
		expect((await stub.getAsset(asset, 1))?.version.files[0]?.content).toBe("hello\n");
		expect(await stub.getAsset("missing")).toBeNull();
	});

	it("deletes the whole registry", async () => {
		const name = crypto.randomUUID();
		const stub = env.REGISTRY.getByName(name);
		const [id = ""] = await stub.syncRepositories([github("1")]);
		await stub.applyScan(id, scan());
		await stub.createProject({ name: "Site", description: null });

		await stub.destroy();
		const fresh = env.REGISTRY.getByName(name);
		expect(await fresh.overview()).toEqual({ projects: 0, repositories: 0, agents: 0, assets: 0 });
	});
});
