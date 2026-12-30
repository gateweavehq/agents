import {
	Client,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { authApi, MemoryProvider } from "./mcp-client";

const origin = "https://agents-code-consent.test";
const codeScope = "agents:code";
let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin);
});

afterAll(async () => {
	await agents?.dispose();
});

// Better Auth records the scopes the client may request at registration.
// Only the authorization request and the person's consent grant a scope.
describe("optional code access on the operator MCP endpoint", () => {
	it.each([
		{ name: "challenge", requested: undefined, code: false, run: true },
		{ name: "scope omitted from URL", requested: null, code: false, run: true },
		{
			name: "scope omitted from form",
			post: true,
			registered: "openid offline_access agents agents:code",
			requested: null,
			code: false,
			run: true,
		},
		{ name: "read-only", requested: "openid offline_access agents", code: false, run: false },
		{
			name: "explicit",
			requested: "openid offline_access agents agents:code",
			code: true,
			run: false,
		},
	])(
		"keeps consent, tokens and tools in sync for $name",
		async ({ name, registered, requested, post, code, run }) => {
			const cookie = (await signUp(agents, origin, `scope-${name.replaceAll(" ", "-")}`)).headers
				.cookie;
			const provider = new (class extends MemoryProvider {
				override get clientMetadata() {
					return { ...super.clientMetadata, ...(registered && { scope: registered }) };
				}
			})();
			const transport = () =>
				new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
					authProvider: provider,
					fetch: agents.fetch,
				});
			const client = new Client({ name: "scope-test", version: "1.0.0" });
			try {
				await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
				const authorize = provider.authorizationUrl;
				if (!authorize) throw new Error("Missing authorization URL");
				if (requested === null) authorize.searchParams.delete("scope");
				else if (requested) authorize.searchParams.set("scope", requested);
				else expect(authorize.searchParams.get("scope")?.split(" ")).not.toContain(codeScope);
				// On POST only the form counts. A scope in the URL must not add code access.
				const next = post
					? await agents.fetch(`${authorize.origin}${authorize.pathname}?scope=agents:code`, {
							method: "POST",
							headers: {
								cookie,
								origin,
								"content-type": "application/x-www-form-urlencoded",
								accept: "application/json",
							},
							body: authorize.searchParams,
						})
					: await agents.fetch(authorize, { headers: { cookie, accept: "application/json" } });
				expect(next.status).toBe(200);
				const consent = new URL(((await next.json()) as { url: string }).url, origin);
				expect(consent.pathname).toBe("/oauth/consent");
				const rendered = await agents.fetch(consent, { headers: { cookie } });
				expect(rendered.status).toBe(200);
				const html = await rendered.text();
				expect.soft(html.includes("read the source code and pull requests")).toBe(code);
				expect(html.includes("give your agents tasks and read their runs")).toBe(run);

				const decision = await authApi(agents, origin, "/oauth2/consent", cookie, {
					accept: true,
					oauth_query: consent.search.slice(1),
				});
				const callback = new URL(((await decision.json()) as { url: string }).url);
				await transport().finishAuth(callback.searchParams);
				const checkScopes = (scope: string | undefined) => {
					const names = (scope ?? "").split(/\s+/);
					expect(names).toContain("agents");
					expect.soft(names.includes(codeScope)).toBe(code);
					expect(names.includes("agents:run")).toBe(run);
				};
				checkScopes(provider.savedTokens?.scope);
				await client.connect(transport());
				const tools = (await client.listTools()).tools.map((tool) => tool.name);
				expect(tools).toContain("list_workspaces");
				expect(tools.includes("run_agent")).toBe(run);
				expect(tools).not.toContain("list_code_repositories");
				expect(tools).not.toContain("read_file");

				const refresh = await agents.fetch(`${origin}/api/auth/oauth2/token`, {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded", origin },
					body: new URLSearchParams({
						grant_type: "refresh_token",
						// Even a client registered for code cannot add it on refresh.
						...(registered && { scope: "openid offline_access agents agents:run agents:code" }),
						client_id: provider.client?.client_id ?? "",
						refresh_token: provider.savedTokens?.refresh_token ?? "",
						resource: `${origin}/mcp`,
					}),
				});
				expect(refresh.status).toBe(200);
				const refreshed = (await refresh.json()) as NonNullable<typeof provider.savedTokens>;
				checkScopes(refreshed.scope);
				provider.saveTokens(refreshed);
				const renewed = new Client({ name: "renewed", version: "1.0.0" });
				try {
					await renewed.connect(transport());
					const after = (await renewed.listTools()).tools.map((tool) => tool.name);
					expect(after.sort()).toEqual(tools.sort());
				} finally {
					await renewed.close();
				}
				expect(agents.outbound).toEqual([]);
			} finally {
				await client.close();
			}
		},
	);
});
