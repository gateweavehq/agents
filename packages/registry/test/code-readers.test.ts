/**
 * Who may read a repository's code over MCP (AGT-324), in the registry. Membership is never
 * enough: a repository is opened, then each reader is named, and every way the connection stops
 * reaching the repository forgets both.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { RepositoryInput, ScanResult } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";
import { CODE_INSTALLATION_CHANGED, type RegistryDO } from "../src";

type Stub = ReturnType<typeof registry>;
const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

const inside = <T>(stub: Stub, fn: (instance: RegistryDO) => T) =>
	runInDurableObject(stub, (instance: RegistryDO) => fn(instance));

function github(externalId: string, name: string, installationId = "100"): RepositoryInput {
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

/** The message a registry call throws inside the object, or "" when it returns. */
const refusal = (stub: Stub, fn: (instance: RegistryDO) => unknown) =>
	inside(stub, (instance) => {
		try {
			fn(instance);
			return "";
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	});

const ADA = "member:ada";
const BOB = "member:bob";

/** Scans one agent into a repository, or none, and names the agent as a reader. */
function scanOf(scannedAt: number, withAgent: boolean): ScanResult {
	return {
		commit: "a".repeat(40),
		scannedAt,
		agents: withAgent
			? [
					{
						runtime: "claude-code",
						key: "main",
						name: "Claude Code",
						description: null,
						model: null,
						path: null,
						metadata: {},
						assets: [],
					},
				]
			: [],
		assets: [],
		problems: [],
		files: [],
	};
}

async function scannedAgent(stub: Stub, repositoryId: string, scannedAt = 1_000): Promise<string> {
	expect(await stub.applyScan(repositoryId, scanOf(scannedAt, true))).toBe("applied");
	const agent = (await stub.listAgents()).find((entry) => entry.repositoryId === repositoryId);
	if (!agent) throw new Error("The scan made no agent");
	return `agent:${agent.id}`;
}

async function opened(stub: Stub) {
	const [web = "", api = ""] = await stub.syncRepositories([
		github("1", "web"),
		github("2", "api"),
	]);
	expect(await stub.openCodeReading(web, "owner-1", "100")).toEqual({ repository: "acme/web" });
	return { web, api };
}

describe("code readers", () => {
	it("a member reads nothing until the repository is opened and they are named", async () => {
		const stub = registry();
		const [web = ""] = await stub.syncRepositories([github("1", "web")]);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		// No grant on a closed repository.
		expect(await stub.grantCodeReader(web, ADA, "owner-1", "100")).toBeNull();
		expect(await stub.openCodeReading(web, "owner-1", "100")).toEqual({ repository: "acme/web" });
		// Opened, still nobody reads it.
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeRepositories(ADA)).toEqual([]);

		const granted = await stub.grantCodeReader(web, ADA, "owner-1", "100");
		expect(granted?.grantId).toMatch(/^[0-9a-f-]{36}$/);
		expect(await stub.codeAccess(web, ADA)).toEqual({
			repositoryId: web,
			externalId: "1",
			installationId: "100",
			owner: "acme",
			name: "web",
			defaultBranch: "main",
			grantId: granted?.grantId,
			openedBy: "owner-1",
		});
		// Only the one named.
		expect(await stub.codeAccess(web, BOB)).toBeNull();
		expect((await stub.codeRepositories(ADA)).map(({ name }) => name)).toEqual(["web"]);
		expect(await stub.codeRepositories(BOB)).toEqual([]);
	});

	it("discovery lists only the repositories granted to that reader", async () => {
		const stub = registry();
		const { web, api } = await opened(stub);
		await stub.openCodeReading(api, "owner-1", "100");
		const BOT = await scannedAgent(stub, web);
		await stub.grantCodeReader(web, ADA, "owner-1", "100");
		await stub.grantCodeReader(api, BOT, "owner-1", "100");
		expect((await stub.codeRepositories(ADA)).map(({ name }) => name)).toEqual(["web"]);
		expect((await stub.codeRepositories(BOT)).map(({ name }) => name)).toEqual(["api"]);
	});

	it("granting again keeps the grant; revoking and granting again makes a new one", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		const first = await stub.grantCodeReader(web, ADA, "owner-1", "100");
		expect(await stub.grantCodeReader(web, ADA, "admin-2", "100")).toEqual(first);
		expect(await stub.revokeCodeReader(web, ADA)).toBe(true);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.revokeCodeReader(web, ADA)).toBe(false);
		const second = await stub.grantCodeReader(web, ADA, "owner-1", "100");
		expect(second?.grantId).not.toBe(first?.grantId);
		expect((await stub.codeAccess(web, ADA))?.grantId).toBe(second?.grantId);
	});

	it("a reader who leaves loses only their own grants, and returns with none", async () => {
		const stub = registry();
		const { web, api } = await opened(stub);
		await stub.openCodeReading(api, "owner-1", "100");
		await stub.grantCodeReader(web, ADA, "owner-1", "100");
		await stub.grantCodeReader(api, ADA, "owner-1", "100");
		await stub.grantCodeReader(web, BOB, "owner-1", "100");
		expect(await stub.forgetCodeReader(ADA)).toBe(2);
		expect(await stub.codeRepositories(ADA)).toEqual([]);
		expect(await stub.codeAccess(web, BOB)).not.toBeNull();
		expect((await stub.codeReaders(web)).map(({ subject }) => subject)).toEqual([BOB]);
	});

	it("says whether a repository is open, by whom and through which installation", async () => {
		const stub = registry();
		const [web = "", api = ""] = await stub.syncRepositories([
			github("1", "web"),
			github("2", "api", "200"),
		]);
		expect(await stub.codeReading(web)).toEqual({
			installationId: "100",
			openedAt: null,
			openedBy: null,
		});
		await stub.openCodeReading(web, "owner-1", "100");
		expect(await stub.codeReading(web)).toEqual({
			installationId: "100",
			openedAt: expect.any(Number),
			openedBy: "owner-1",
		});
		expect((await stub.codeReading(api))?.installationId).toBe("200");
		await stub.closeCodeReading(web);
		expect((await stub.codeReading(web))?.openedBy).toBeNull();
		// A repository MCP can never read has no answer at all.
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec("UPDATE repositories SET installation_id = NULL WHERE id = ?", api);
		});
		expect(await stub.codeReading(api)).toBeNull();
		expect(await stub.codeReading("no-such-repository")).toBeNull();
	});

	it("closing forgets every reader; opening again starts with none", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		await stub.grantCodeReader(web, ADA, "owner-1", "100");
		expect(await stub.closeCodeReading(web)).toBe(true);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.closeCodeReading(web)).toBe(false);
		await stub.openCodeReading(web, "owner-1", "100");
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
	});

	it("a repository the installation stops reaching comes back closed, with no readers", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		await stub.grantCodeReader(web, ADA, "owner-1", "100");
		// GitHub's list no longer has it.
		await stub.reconcileInstallation("100", [github("2", "api")]);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		// Back in the list: still closed, still nobody.
		await stub.reconcileInstallation("100", [github("1", "web"), github("2", "api")]);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
		expect(await stub.grantCodeReader(web, ADA, "owner-1", "100")).toBeNull();
	});

	it("an installation removed and linked again does not bring access back", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		await stub.grantCodeReader(web, ADA, "owner-1", "100");
		await stub.removeInstallation("100");
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		await stub.syncRepositories([github("1", "web")]);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
	});

	it("a repository reached through another installation starts closed", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		await stub.grantCodeReader(web, ADA, "owner-1", "100");
		await stub.syncRepositories([github("1", "web", "200")]);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
	});

	it("refuses to open or grant for an installation that no longer reaches the repository", async () => {
		const stub = registry();
		const [web = ""] = await stub.syncRepositories([github("1", "web")]);
		// Authority was checked for installation 200, but 100 reaches the repository.
		expect(await refusal(stub, (instance) => instance.openCodeReading(web, "owner-1", "200"))).toBe(
			CODE_INSTALLATION_CHANGED,
		);
		expect((await stub.codeReading(web))?.openedAt).toBeNull();

		expect(await stub.openCodeReading(web, "owner-1", "100")).toEqual({ repository: "acme/web" });
		expect(
			await refusal(stub, (instance) => instance.grantCodeReader(web, ADA, "owner-1", "200")),
		).toBe(CODE_INSTALLATION_CHANGED);
		expect(await stub.codeReaders(web)).toEqual([]);

		// Inventory moves it to installation 200 after a check made for 100: closed, and it stays so.
		await stub.syncRepositories([github("1", "web", "200")]);
		expect(await refusal(stub, (instance) => instance.openCodeReading(web, "owner-1", "100"))).toBe(
			CODE_INSTALLATION_CHANGED,
		);
		expect((await stub.codeReading(web))?.openedAt).toBeNull();
		expect(await stub.openCodeReading(web, "owner-1", "200")).toEqual({ repository: "acme/web" });
		expect(
			await refusal(stub, (instance) => instance.grantCodeReader(web, ADA, "owner-1", "100")),
		).toBe(CODE_INSTALLATION_CHANGED);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.grantCodeReader(web, ADA, "owner-1", "200")).not.toBeNull();
	});

	it("never opens a repository the workspace does not have, and refuses a malformed reader", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		expect(await stub.openCodeReading("no-such-repository", "owner-1", "100")).toBeNull();
		for (const subject of [
			"ada",
			"user:ada",
			"member:",
			"member:a b",
			`member:${"a".repeat(101)}`,
		]) {
			const message = await inside(stub, (instance) => {
				try {
					instance.grantCodeReader(web, subject, "owner-1", "100");
					return "";
				} catch (error) {
					return error instanceof Error ? error.message : String(error);
				}
			});
			expect(message, subject).not.toBe("");
		}
	});

	it("a grant in one workspace reaches nothing in another with the same repository", async () => {
		const one = registry();
		const other = registry();
		const { web } = await opened(one);
		await one.grantCodeReader(web, ADA, "owner-1", "100");
		const [elsewhere = ""] = await other.syncRepositories([github("1", "web")]);
		expect(await other.codeAccess(elsewhere, ADA)).toBeNull();
		expect(await other.codeRepositories(ADA)).toEqual([]);
		// The other workspace's id for its own copy means nothing here either.
		expect(await one.codeAccess(elsewhere, ADA)).toBeNull();
	});

	it("leaves every repository that was linked before closed, with no readers", async () => {
		const stub = registry();
		const ids = await stub.syncRepositories([github("1", "web"), github("2", "api")]);
		for (const repositoryId of ids) {
			expect(await stub.codeReaders(repositoryId)).toEqual([]);
			expect(await stub.grantCodeReader(repositoryId, ADA, "owner-1", "100")).toBeNull();
		}
		expect(await stub.codeRepositories(ADA)).toEqual([]);
	});

	it("keeps whether code is open out of the repository list members read", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		const listed = (await stub.listRepositories()).find(({ id }) => id === web);
		expect(listed).toBeDefined();
		expect(Object.keys(listed ?? {})).not.toContain("codeReadableBy");
		expect(Object.keys(listed ?? {})).not.toContain("codeReadableAt");
		expect(Object.keys(listed ?? {})).not.toContain("codeReadableInstallation");
	});

	it("reads only under the installation it was opened under, even if a move left it open", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		await stub.grantCodeReader(web, ADA, "owner-1", "100");
		expect((await stub.codeAccess(web, ADA))?.installationId).toBe("100");
		// Were the row to move to another installation without being closed, as no path does today,
		// the opener's authority over installation 100 would say nothing about the new one.
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec("UPDATE repositories SET installation_id = '200' WHERE id = ?", web);
		});
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeRepositories(ADA)).toEqual([]);
		// Back under the installation it was opened under, the grant reads again.
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec("UPDATE repositories SET installation_id = '100' WHERE id = ?", web);
		});
		expect((await stub.codeAccess(web, ADA))?.installationId).toBe("100");
		// Closing forgets the installation along with the opener.
		expect(await stub.closeCodeReading(web)).toBe(true);
		const [row] = await runInDurableObject(stub, (_instance: RegistryDO, state) =>
			state.storage.sql
				.exec("SELECT code_readable_installation FROM repositories WHERE id = ?", web)
				.toArray(),
		);
		expect(row).toEqual({ code_readable_installation: null });
	});
	it("a GitHub repository with no installation, as early migrations left some, is not reachable", async () => {
		const stub = registry();
		const [web = ""] = await stub.syncRepositories([github("1", "web")]);
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec("UPDATE repositories SET installation_id = NULL WHERE id = ?", web);
		});
		expect(await stub.openCodeReading(web, "owner-1", "100")).toBeNull();
		expect(await stub.grantCodeReader(web, ADA, "owner-1", "100")).toBeNull();
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
	});

	it("an agent subject is a registry agent: no grant for one the registry does not run", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		expect(await stub.grantCodeReader(web, "agent:reviewer", "owner-1", "100")).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
	});

	it("an agent scanned away loses its grants and, restored with the same id, starts with none", async () => {
		const stub = registry();
		const { web, api } = await opened(stub);
		await stub.openCodeReading(api, "owner-1", "100");
		const bot = await scannedAgent(stub, web);
		const first = await stub.grantCodeReader(api, bot, "owner-1", "100");
		expect(first).not.toBeNull();
		await stub.grantCodeReader(api, ADA, "owner-1", "100");

		expect(await stub.applyScan(web, scanOf(2_000, false))).toBe("applied");
		expect(await stub.codeAccess(api, bot)).toBeNull();
		expect(await stub.codeRepositories(bot)).toEqual([]);

		// The scan restores the agent under its old id, without the grant it had.
		expect(await scannedAgent(stub, web, 3_000)).toBe(bot);
		expect(await stub.codeAccess(api, bot)).toBeNull();
		const again = await stub.grantCodeReader(api, bot, "owner-1", "100");
		expect(again?.grantId).not.toBe(first?.grantId);
		// Other readers keep theirs.
		expect(await stub.codeAccess(api, ADA)).not.toBeNull();
	});

	it("an agent whose repository goes loses its grants elsewhere, and keeps none on return", async () => {
		const stub = registry();
		const [web = "", api = ""] = await stub.reconcileInstallation("100", [
			github("1", "web"),
			github("2", "api"),
		]);
		await stub.openCodeReading(api, "owner-1", "100");
		const bot = await scannedAgent(stub, web);
		await stub.grantCodeReader(api, bot, "owner-1", "100");
		await stub.grantCodeReader(api, ADA, "owner-1", "100");

		await stub.reconcileInstallation("100", [github("2", "api")]);
		expect(await stub.codeAccess(api, bot)).toBeNull();
		expect(await stub.codeAccess(api, ADA)).not.toBeNull();

		await stub.reconcileInstallation("100", [github("1", "web"), github("2", "api")]);
		expect(await stub.codeAccess(api, bot)).toBeNull();
		expect((await stub.codeReaders(api)).map(({ subject }) => subject)).toEqual([ADA]);
	});
	it("an agent run by Gateweave loses its grants when it is removed", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		const agent = await stub.createAgent({
			name: "Reviewer",
			description: "  ",
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
		});
		const subject = `agent:${agent.id}`;
		expect(await stub.grantCodeReader(web, subject, "owner-1", "100")).not.toBeNull();
		expect(await stub.codeAccess(web, subject)).not.toBeNull();
		expect(await stub.removeAgent(agent.id)).toBe(true);
		expect(await stub.codeAccess(web, subject)).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
	});
});
