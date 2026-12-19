/**
 * Who may read a repository's code over MCP (AGT-324), in the registry. Membership is never
 * enough: a repository is opened, then each reader is named, and every way the connection stops
 * reaching the repository forgets both.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { RepositoryInput } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";
import type { RegistryDO } from "../src";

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

const ADA = "member:ada";
const BOB = "member:bob";
const BOT = "agent:reviewer";

async function opened(stub: Stub) {
	const [web = "", api = ""] = await stub.syncRepositories([
		github("1", "web"),
		github("2", "api"),
	]);
	expect(await stub.openCodeReading(web, "owner-1")).toEqual({ repository: "acme/web" });
	return { web, api };
}

describe("code readers", () => {
	it("a member reads nothing until the repository is opened and they are named", async () => {
		const stub = registry();
		const [web = ""] = await stub.syncRepositories([github("1", "web")]);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		// No grant on a closed repository.
		expect(await stub.grantCodeReader(web, ADA, "owner-1")).toBeNull();
		expect(await stub.openCodeReading(web, "owner-1")).toEqual({ repository: "acme/web" });
		// Opened, still nobody reads it.
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeRepositories(ADA)).toEqual([]);

		const granted = await stub.grantCodeReader(web, ADA, "owner-1");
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
		await stub.openCodeReading(api, "owner-1");
		await stub.grantCodeReader(web, ADA, "owner-1");
		await stub.grantCodeReader(api, BOT, "owner-1");
		expect((await stub.codeRepositories(ADA)).map(({ name }) => name)).toEqual(["web"]);
		expect((await stub.codeRepositories(BOT)).map(({ name }) => name)).toEqual(["api"]);
	});

	it("granting again keeps the grant; revoking and granting again makes a new one", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		const first = await stub.grantCodeReader(web, ADA, "owner-1");
		expect(await stub.grantCodeReader(web, ADA, "admin-2")).toEqual(first);
		expect(await stub.revokeCodeReader(web, ADA)).toBe(true);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.revokeCodeReader(web, ADA)).toBe(false);
		const second = await stub.grantCodeReader(web, ADA, "owner-1");
		expect(second?.grantId).not.toBe(first?.grantId);
		expect((await stub.codeAccess(web, ADA))?.grantId).toBe(second?.grantId);
	});

	it("a reader who leaves loses only their own grants, and returns with none", async () => {
		const stub = registry();
		const { web, api } = await opened(stub);
		await stub.openCodeReading(api, "owner-1");
		await stub.grantCodeReader(web, ADA, "owner-1");
		await stub.grantCodeReader(api, ADA, "owner-1");
		await stub.grantCodeReader(web, BOB, "owner-1");
		expect(await stub.forgetCodeReader(ADA)).toBe(2);
		expect(await stub.codeRepositories(ADA)).toEqual([]);
		expect(await stub.codeAccess(web, BOB)).not.toBeNull();
		expect((await stub.codeReaders(web)).map(({ subject }) => subject)).toEqual([BOB]);
	});

	it("closing forgets every reader; opening again starts with none", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		await stub.grantCodeReader(web, ADA, "owner-1");
		expect(await stub.closeCodeReading(web)).toBe(true);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.closeCodeReading(web)).toBe(false);
		await stub.openCodeReading(web, "owner-1");
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
	});

	it("a repository the installation stops reaching comes back closed, with no readers", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		await stub.grantCodeReader(web, ADA, "owner-1");
		// GitHub's list no longer has it.
		await stub.reconcileInstallation("100", [github("2", "api")]);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		// Back in the list: still closed, still nobody.
		await stub.reconcileInstallation("100", [github("1", "web"), github("2", "api")]);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
		expect(await stub.grantCodeReader(web, ADA, "owner-1")).toBeNull();
	});

	it("an installation removed and linked again does not bring access back", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		await stub.grantCodeReader(web, ADA, "owner-1");
		await stub.removeInstallation("100");
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		await stub.syncRepositories([github("1", "web")]);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
	});

	it("a repository reached through another installation starts closed", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		await stub.grantCodeReader(web, ADA, "owner-1");
		await stub.syncRepositories([github("1", "web", "200")]);
		expect(await stub.codeAccess(web, ADA)).toBeNull();
		expect(await stub.codeReaders(web)).toEqual([]);
	});

	it("never opens a repository the workspace does not have, and refuses a malformed reader", async () => {
		const stub = registry();
		const { web } = await opened(stub);
		expect(await stub.openCodeReading("no-such-repository", "owner-1")).toBeNull();
		for (const subject of [
			"ada",
			"user:ada",
			"member:",
			"member:a b",
			`member:${"a".repeat(101)}`,
		]) {
			const message = await inside(stub, (instance) => {
				try {
					instance.grantCodeReader(web, subject, "owner-1");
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
		await one.grantCodeReader(web, ADA, "owner-1");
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
			expect(await stub.grantCodeReader(repositoryId, ADA, "owner-1")).toBeNull();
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
	});
});
