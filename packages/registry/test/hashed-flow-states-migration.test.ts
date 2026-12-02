import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { TrackConnectInput } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";
import migrations from "../drizzle/migrations.js";
import type { RegistryDO } from "../src";

/** The migration that ends the flows under way when the states were hashed. */
const TAG = "0054_hashed_flow_states";
const entry = migrations.journal.entries.find(({ tag }) => tag === TAG);
const newest = migrations.journal.entries.at(-1)?.tag;

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());
type Stub = ReturnType<typeof registry>;

const ADA = "user-ada";
const TOKENS = {
	access_token: "acme-access-token",
	refresh_token: "acme-refresh",
	token_type: "Bearer",
};

async function withRepository(stub: Stub) {
	const [id = ""] = await stub.syncRepositories([
		{
			provider: "github",
			externalId: "7",
			installationId: "99",
			owner: "acme",
			name: "site",
			defaultBranch: "main",
			private: true,
		},
	]);
	return id;
}

const work = (repositoryId: string) =>
	({
		purpose: "work",
		trackUrl: "https://track.example.com",
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		engine: "claude-code",
		repositoryId,
	}) as TrackConnectInput;

/**
 * One registry as the deploy finds it: an MCP server with a finished connection (tokens and
 * client sealed) and a flow under way, plus a Track connection under way. The rows' states are
 * plain text, as they were before the states were hashed.
 */
async function asBefore(stub: Stub) {
	await stub.saveProviderKey({ provider: "anthropic", key: "sk-ant-api03-abcdefgh" }, "Ada");
	const server = await stub.createMcpServer({
		name: "acme",
		transport: "http",
		url: "https://mcp.acme.dev/mcp",
		headers: [],
	});
	// A finished connection: tokens and client are sealed, no flow is open on it.
	const first = await stub.mcpOAuthBegin(server, ADA);
	if ("status" in first) throw new Error(first.message);
	await stub.mcpOAuthSave(server, { client: { client_id: "gateweave" }, tokens: TOKENS });
	await stub.mcpOAuthConnected(server, ADA);
	// A second server whose sign-in is under way, and a Track connection under way.
	const other = await stub.createMcpServer({
		name: "other",
		transport: "http",
		url: "https://mcp.other.dev/mcp",
		headers: [],
	});
	const begun = await stub.mcpOAuthBegin(other, ADA);
	if ("status" in begun) throw new Error(begun.message);
	const repositoryId = await withRepository(stub);
	const connecting = await stub.trackConnectBegin(work(repositoryId), ADA);
	if ("status" in connecting) throw new Error(connecting.message);
	// Before the migration the rows held the state itself, never its digest.
	await runInDurableObject(stub, (_instance: RegistryDO, state) => {
		state.storage.sql.exec("update mcp_oauth set state = ? where asset_id = ?", begun.state, other);
		state.storage.sql.exec("update track_connections set state = ?", connecting.state);
	});
	return { server, other, tokens: TOKENS };
}

const rowsOf = (stub: Stub) =>
	runInDurableObject(stub, (_instance, state) => ({
		oauth: state.storage.sql
			.exec(
				"select asset_id, state, state_by, sealed_client is not null as has_client, sealed_tokens is not null as has_tokens from mcp_oauth order by asset_id",
			)
			.toArray(),
		connections: state.storage.sql.exec("select count(*) as n from track_connections").one().n,
		migrations: state.storage.sql.exec("select count(*) as n from __drizzle_migrations").one().n,
	}));

/** Starts the registry afresh, as a deploy does: its constructor migrates. */
async function restart(stub: Stub): Promise<Stub> {
	await runInDurableObject(stub, (_instance: RegistryDO, state) => state.abort("restart")).catch(
		() => {},
	);
	const fresh = env.REGISTRY.get(stub.id);
	await fresh.listProjects();
	return fresh;
}

function expectEnded(rows: Awaited<ReturnType<typeof rowsOf>>, server: string, other: string) {
	// Both flows under way are gone; the finished connection keeps its client and tokens.
	const finished = rows.oauth.find((row) => row.asset_id === server);
	const open = rows.oauth.find((row) => row.asset_id === other);
	expect(open).toMatchObject({ state: null, state_by: null });
	expect(finished).toMatchObject({ has_client: 1, has_tokens: 1 });
	expect(rows.connections).toBe(0);
}

describe("the migration that ends open flows when the states were hashed", () => {
	it.runIf(newest === TAG)("runs when a registry on the schema before it wakes", async () => {
		const stub = registry();
		const { server, other } = await asBefore(stub);

		await runInDurableObject(stub, (_instance, state) => {
			state.storage.sql.exec(
				"DELETE FROM __drizzle_migrations WHERE created_at = ?",
				entry?.when ?? 0,
			);
		});

		const woken = await restart(stub);
		const rows = await rowsOf(woken);
		expectEnded(rows, server, other);
		expect(rows.migrations).toBe(migrations.journal.entries.length);
	});

	it("ends both flows when its statements run on the rows before it", async () => {
		const stub = registry();
		const { server, other } = await asBefore(stub);

		const sql = migrations.migrations[`m${String(entry?.idx).padStart(4, "0")}`] ?? "";
		expect(sql).toContain("mcp_oauth");
		await runInDurableObject(stub, (_instance, state) => {
			for (const statement of sql.split("--> statement-breakpoint")) {
				state.storage.sql.exec(statement);
			}
		});

		expectEnded(await rowsOf(stub), server, other);
	});
});
