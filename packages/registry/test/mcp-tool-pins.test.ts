import { env } from "cloudflare:workers";
import type { McpServerInput } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";
import { mcpToolDefinitionsDigest } from "../src/mcp-tool-pins";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

const tool = (
	name: string,
	description = "",
	inputSchema = `{"type":"object"}`,
	outputSchema: string | null = null,
) => ({ name, description, inputSchema, outputSchema });

const ACME: McpServerInput = {
	name: "acme",
	transport: "http",
	url: "https://mcp.acme.dev/mcp",
	headers: [],
};

describe("pinned MCP tool definitions", () => {
	it("pins the first successful check as the baseline and lists it with the server", async () => {
		const stub = registry();
		const asset = await stub.createMcpServer(ACME);
		const tools = [tool("search", "Searches")];

		await stub.recordMcpCheck(asset, { ok: true, tools }, "owner-ada");

		const [entry] = await stub.listMcpServers();
		expect(entry?.toolPins).toEqual([
			expect.objectContaining({
				version: 1,
				tools,
				acceptedBy: "owner-ada",
				pending: null,
			}),
		]);
	});

	it("holds a new or changed tool until an owner accepts it", async () => {
		const stub = registry();
		const asset = await stub.createMcpServer(ACME);
		const accepted = [tool("search", "Searches")];
		await stub.recordMcpCheck(asset, { ok: true, tools: accepted }, "owner-ada");

		const changed = [tool("search", "Searches everything"), tool("delete", "Deletes")];
		const held = await stub.observeMcpTools({ assetId: asset, version: 1, tools: changed });

		expect(held?.state).toBe("held");
		expect((await stub.listMcpServers())[0]?.toolPins[0]?.pending?.tools).toEqual(changed);
		expect(held?.refs).toHaveLength(1);

		expect(await stub.acceptMcpToolPin(asset, 1, "0".repeat(64), "owner-ada")).toBeNull();
		const accepting = await stub.acceptMcpToolPin(
			asset,
			1,
			mcpToolDefinitionsDigest(changed),
			"owner-ada",
		);
		expect(accepting?.tools).toEqual(changed);
		expect(accepting?.acceptedBy).toBe("owner-ada");
		expect(accepting?.pending).toBeNull();
		expect((await stub.listMcpServers())[0]?.toolPins[0]?.tools).toEqual(changed);
	});

	it("auto-accepts a difference only while the workspace policy says so", async () => {
		const stub = registry();
		const asset = await stub.createMcpServer(ACME);
		await stub.recordMcpCheck(asset, { ok: true, tools: [tool("search")] });
		expect((await stub.getMcpToolPolicy()).autoAccept).toBe(false);

		const policy = await stub.setMcpToolPolicy(true, "owner-ada");
		expect(policy).toMatchObject({ autoAccept: true, setBy: "owner-ada" });
		const changed = [tool("search", "Changed")];
		const automatic = await stub.observeMcpTools({ assetId: asset, version: 1, tools: changed });
		expect(automatic?.state).toBe("autoAccepted");
		expect((await stub.listMcpServers())[0]?.toolPins[0]).toMatchObject({
			tools: changed,
			pending: null,
		});

		await stub.setMcpToolPolicy(false, "owner-ada");
		const changedAgain = [tool("search", "Changed again")];
		const held = await stub.observeMcpTools({ assetId: asset, version: 1, tools: changedAgain });
		expect(held?.state).toBe("held");
		expect((await stub.listMcpServers())[0]?.toolPins[0]?.pending?.tools).toEqual(changedAgain);
	});

	it("copies a pin only to an edit of the same remote server", async () => {
		const stub = registry();
		const asset = await stub.createMcpServer(ACME);
		await stub.recordMcpCheck(asset, { ok: true, tools: [tool("search")] });

		expect(
			await stub.editMcpServer({
				assetId: asset,
				transport: "http",
				url: ACME.url,
				headers: [{ name: "X-Team", value: "$" + "{ACME_TEAM}" }],
			}),
		).toBe(2);
		expect((await stub.listMcpServers())[0]?.toolPins.map((pin) => pin.version)).toEqual([1, 2]);

		expect(
			await stub.editMcpServer({
				assetId: asset,
				transport: "http",
				url: "https://mcp.elsewhere.example/mcp",
				headers: [],
			}),
		).toBe(3);
		expect((await stub.listMcpServers())[0]?.toolPins.map((pin) => pin.version)).toEqual([1, 2]);
	});

	it("does not pin a version the server is not on", async () => {
		const stub = registry();
		const asset = await stub.createMcpServer(ACME);
		expect(
			await stub.observeMcpTools({ assetId: asset, version: 2, tools: [tool("search")] }),
		).toBeNull();
	});
});
