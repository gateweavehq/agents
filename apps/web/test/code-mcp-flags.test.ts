import {
	Client,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { authApi, MemoryProvider } from "./mcp-client";

// CODE_MCP alone offers file reads; the pull request tools wait for CODE_MCP_PULLS as well, as
// they have activation checks of their own (AGT-359). code-mcp.test.ts runs with both flags.

const origin = "https://agents-code-flags.test";
let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin, { settings: { CODE_MCP: "1" } });
});

afterAll(async () => {
	await agents?.dispose();
});

async function connect(cookie: string, scope: string) {
	const provider = new MemoryProvider();
	const transport = () =>
		new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
			authProvider: provider,
			fetch: agents.fetch,
		});
	const client = new Client({ name: "code-flags-test", version: "1.0.0" });
	await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
	const authorize = provider.authorizationUrl;
	if (!authorize) throw new Error("The client was never sent to authorize");
	authorize.searchParams.set("scope", scope);
	const toConsent = await agents.fetch(authorize, {
		headers: { cookie, accept: "application/json" },
	});
	const consent = new URL(((await toConsent.json()) as { url: string }).url, origin);
	const decision = await authApi(agents, origin, "/oauth2/consent", cookie, {
		accept: true,
		oauth_query: consent.search.slice(1),
	});
	const callback = new URL(((await decision.json()) as { url: string }).url);
	await transport().finishAuth(callback.searchParams);
	await client.connect(transport());
	return client;
}

describe("the code tools' flags", () => {
	it("offers file reads without the pull request tools when only CODE_MCP is set", async () => {
		const reader = await signUp(agents, origin, "code-flags");
		const client = await connect(reader.headers.cookie, "openid offline_access agents agents:code");
		const names = (await client.listTools()).tools.map((tool) => tool.name);
		expect(names).toEqual(expect.arrayContaining(["list_code_repositories", "read_file"]));
		expect(names).not.toContain("read_pull_request");
		expect(names).not.toContain("read_pull_request_diff");
		await client.close();
	});
});
