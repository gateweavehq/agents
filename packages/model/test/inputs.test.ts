// biome-ignore-all lint/suspicious/noTemplateCurlyInString: "${VAR}" references are what is under test
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
	agentDefinitionInput,
	agentDefinitionUpdate,
	type DetectedAgent,
	type DetectedAsset,
	isKeyedProvider,
	KEYED_PROVIDERS,
	MODEL_PROVIDERS,
	mcpServerInput,
	parseGatewayUrl,
	providerKeyInput,
	providerMissing,
	providerMissingShort,
	providerPickerNote,
	REPOSITORY_RUNTIMES,
	repositoryPath,
	runPullRequest,
	SETUP_RUNTIMES,
	scanResult,
	setupInput,
	WORKERS_AI_NOT_OFFERED,
	workersAiAccount,
	workersAiBaseUrl,
	workersAiOffered,
} from "../src";

const COMMIT = "a".repeat(40);

function asset(overrides: Partial<DetectedAsset> = {}): DetectedAsset {
	return {
		kind: "instructions",
		key: "CLAUDE.md",
		name: "CLAUDE.md",
		description: null,
		path: "CLAUDE.md",
		files: [{ path: "CLAUDE.md", content: "# Rules\n" }],
		metadata: {},
		...overrides,
	};
}

function agent(overrides: Partial<DetectedAgent> = {}): DetectedAgent {
	return {
		runtime: "claude-code",
		key: "main",
		name: "Claude Code",
		description: null,
		model: null,
		path: null,
		metadata: {},
		assets: ["CLAUDE.md"],
		...overrides,
	};
}

function scan(agents: DetectedAgent[], assets: DetectedAsset[]) {
	return v.safeParse(scanResult, {
		commit: COMMIT,
		scannedAt: 1,
		agents,
		assets,
		problems: [],
		files: [],
	});
}

/** What a Valibot schema gave back, or nothing when it refused. */
const outputOf = <T extends v.GenericSchema>(result: v.SafeParseResult<T>) =>
	result.success ? result.output : undefined;

describe("repositoryPath", () => {
	it("accepts relative paths and refuses anything that leaves the repository", () => {
		for (const path of ["CLAUDE.md", ".claude/skills/review/SKILL.md", ".mcp.json"]) {
			expect(v.safeParse(repositoryPath, path).success, path).toBe(true);
		}
		for (const path of [
			"",
			"/etc/passwd",
			"../secrets",
			"a/../../b",
			"a//b",
			"a/",
			"./a",
			"a\\b",
		]) {
			expect(v.safeParse(repositoryPath, path).success, path).toBe(false);
		}
	});
});

describe("scanResult", () => {
	it("accepts agents that read assets from the same scan", () => {
		expect(scan([agent()], [asset()]).success).toBe(true);
	});

	it("refuses an agent that reads an asset the scan does not have", () => {
		const result = scan([agent({ assets: ["AGENTS.md"] })], [asset()]);
		expect(result.success).toBe(false);
		expect(result.issues?.[0]?.path?.map((step) => step.key)).toEqual(["agents", 0, "assets", 0]);
	});

	it("refuses two assets, two agents or two files with the same key", () => {
		expect(scan([], [asset(), asset()]).success).toBe(false);
		expect(scan([agent(), agent()], [asset()]).success).toBe(false);
		const file = { path: "SKILL.md", content: "x" };
		expect(scan([], [asset({ kind: "skill", files: [file, file] })]).success).toBe(false);
		// The same key under another runtime is another agent.
		expect(scan([agent(), agent({ runtime: "codex" })], [asset()]).success).toBe(true);
	});

	it("takes a file by its blob and size when its content is left out", () => {
		const blob = "b".repeat(40);
		const binary = { path: "logo.png", blob, size: 1200 };
		expect(scan([], [asset({ files: [binary] })]).success).toBe(true);
		expect(scan([], [asset({ files: [{ path: "logo.png", blob }] })]).success).toBe(false);
	});

	it("lists each file it read once, symlinks included", () => {
		const read = (files: unknown[]) =>
			v.safeParse(scanResult, {
				commit: COMMIT,
				scannedAt: 1,
				agents: [],
				assets: [],
				problems: [],
				files,
			});
		const file = {
			path: "AGENTS.md",
			blob: "b".repeat(40),
			size: 6,
			symlink: false,
			content: "hello\n",
		};
		const link = { path: "CLAUDE.md", blob: "c".repeat(40), size: 9, symlink: true };
		expect(read([file, link]).success).toBe(true);
		expect(read([file, { ...file, content: undefined }]).success).toBe(false);
		expect(read([{ ...file, blob: undefined }]).success).toBe(false);
		expect(read([{ ...file, path: "../AGENTS.md" }]).success).toBe(false);
	});
});

describe("mcpServerInput", () => {
	const server = (fields: Record<string, unknown>) =>
		v.safeParse(mcpServerInput, {
			name: "acme",
			transport: "http",
			url: "https://mcp.acme.dev/mcp",
			...fields,
		});
	const refusal = (fields: Record<string, unknown>) => {
		const parsed = server(fields);
		return parsed.success ? null : parsed.issues[0]?.message;
	};

	it("takes an https address, or a plain one on the machine itself", () => {
		expect(
			v.parse(mcpServerInput, {
				name: "acme",
				transport: "http",
				url: " https://MCP.acme.dev/mcp ",
			}).url,
		).toBe("https://mcp.acme.dev/mcp");
		expect(server({ url: "http://localhost:8787/mcp" }).success).toBe(true);
		expect(server({ url: "http://127.0.0.1/mcp" }).success).toBe(true);
		expect(refusal({ url: "http://mcp.acme.dev/mcp" })).toBe("The URL must start with https://");
		expect(refusal({ url: "http://localhost.acme.dev/mcp" })).toBe(
			"The URL must start with https://",
		);
		expect(refusal({ url: "ftp://mcp.acme.dev" })).toBe(
			"Enter the server's full URL, starting with https://",
		);
		expect(refusal({ url: "mcp.acme.dev" })).toBe(
			"Enter the server's full URL, starting with https://",
		);
	});

	it("keeps credentials and settings out of the address", () => {
		const message = "Send credentials and settings as headers, not in the URL";
		expect(refusal({ url: "https://mcp.acme.dev/mcp?token=abc" })).toBe(message);
		expect(refusal({ url: "https://ada:secret@mcp.acme.dev/mcp" })).toBe(message);
		expect(refusal({ url: "https://mcp.acme.dev/mcp#key" })).toBe(message);
	});

	it("takes headers that name a variable, never a value", () => {
		expect(
			server({ headers: [{ name: "Authorization", value: "Bearer ${ACME_TOKEN}" }] }).success,
		).toBe(true);
		const named = "A header's value names a variable, as in Bearer ${API_TOKEN}";
		expect(refusal({ headers: [{ name: "Authorization", value: "Bearer sk-live-123" }] })).toBe(
			named,
		);
		expect(refusal({ headers: [{ name: "X-Team", value: "${team}" }] })).toBe(named);
		expect(refusal({ headers: [{ name: "X-Team", value: "${A}${B}" }] })).toBe(named);
		expect(
			refusal({
				headers: [
					{ name: "x-team", value: "${A}" },
					{ name: "X-Team", value: "${B}" },
				],
			}),
		).toBe("A header is set twice");
		expect(refusal({ headers: [{ name: "X Team", value: "${A}" }] })).toBe(
			"A header's name has no spaces or symbols",
		);
	});
});

describe("agentDefinitionInput", () => {
	it("keeps creation defaults while a full update requires every field", () => {
		const created = v.parse(agentDefinitionInput, {
			name: "Triage",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
		});
		expect(created.outsideTasks).toBe(false);
		expect(v.safeParse(agentDefinitionUpdate, created).success).toBe(true);
		for (const field of Object.keys(created)) {
			const short = { ...created };
			delete (short as Record<string, unknown>)[field];
			expect(v.safeParse(agentDefinitionUpdate, short).success, field).toBe(false);
		}
		expect(
			v.safeParse(agentDefinitionUpdate, {
				...created,
				mcpServers: [{ assetId: "server", version: 1 }],
			}).success,
		).toBe(false);
	});
	const withTools = (tools: unknown) =>
		v.safeParse(agentDefinitionInput, {
			name: "Triage",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
			mcpServers: [{ assetId: "a", version: 1, tools }],
		});

	it("allows every tool of a server unless a list says otherwise", () => {
		const parsed = v.parse(agentDefinitionInput, {
			name: "Triage",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
			mcpServers: [{ assetId: "a", version: 1 }],
		});
		expect(parsed.mcpServers[0]?.tools).toBeNull();
		expect(outputOf(withTools([" get_issue ", "search_issues"]))?.mcpServers[0]?.tools).toEqual([
			"get_issue",
			"search_issues",
		]);
	});

	it("refuses a tool list that is empty, repeats a tool or has a name no server could give", () => {
		const message = (tools: unknown) => withTools(tools).issues?.[0]?.message;
		expect(message([])).toBe("Choose at least one tool, or allow all of them");
		expect(message(["a", "a"])).toBe("A tool is chosen twice");
		expect(message(["a b"])).toBe("A tool name has no spaces or control characters");
		expect(message(["a\u0000"])).toBe("A tool name has no spaces or control characters");
		expect(message([" "])).toBe("A tool name cannot be empty");
		expect(message(["x".repeat(201)])).toBe("A tool name is too long");
		expect(message(Array.from({ length: 201 }, (_, index) => `tool_${index}`))).toBe(
			"An agent can use up to 200 tools of a server",
		);
	});

	it("pins each MCP server once", () => {
		const parsed = v.safeParse(agentDefinitionInput, {
			name: "Reviewer",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
			mcpServers: [
				{ assetId: "a", version: 1 },
				{ assetId: "a", version: 2 },
			],
		});
		expect(parsed.success ? null : parsed.issues[0]?.message).toBe("An MCP server is chosen twice");
	});
});

describe("model providers", () => {
	const definition = (provider: string, model: string) =>
		v.safeParse(agentDefinitionInput, {
			name: "Triage",
			description: null,
			provider,
			model,
			instructions: null,
		});

	it("lets an agent use Workers AI, with its own model ids", () => {
		const parsed = definition("workers-ai", "@cf/meta/llama-4-scout-17b-16e-instruct");
		expect(outputOf(parsed)?.provider).toBe("workers-ai");
		expect(outputOf(parsed)?.model).toBe("@cf/meta/llama-4-scout-17b-16e-instruct");
		expect(definition("workers-ai", "@cf/meta/llama 4").success).toBe(false);
		expect(definition("cloudflare", "x").success).toBe(false);
	});

	it("keeps keys to the providers that have them", () => {
		const key = (provider: string) =>
			v.safeParse(providerKeyInput, { provider, key: "sk-abcdefgh" });
		for (const provider of KEYED_PROVIDERS) expect(key(provider).success).toBe(true);
		expect(key("workers-ai").success).toBe(false);
		expect(MODEL_PROVIDERS).toEqual([...KEYED_PROVIDERS, "workers-ai"]);
		expect(KEYED_PROVIDERS.every(isKeyedProvider)).toBe(true);
		expect(isKeyedProvider("workers-ai")).toBe(false);
	});

	it("says what a provider is missing", () => {
		expect(providerMissing("openai")).toBe("The workspace has no OpenAI key");
		expect(providerMissing("workers-ai")).toBe(WORKERS_AI_NOT_OFFERED);
		expect(providerMissingShort("google")).toBe("no Google key yet");
		expect(providerMissingShort("workers-ai")).toBe("not on this server");
		expect(providerPickerNote("anthropic")).toBe(" (no key)");
		expect(providerPickerNote("workers-ai")).toBe(" (not on this server)");
	});
});

describe("Workers AI settings", () => {
	const gateway = "https://gateway.ai.cloudflare.com/v1/abc123/main";

	it("is offered only with the token and an account to charge", () => {
		expect(workersAiOffered({})).toBe(false);
		expect(workersAiOffered({ WORKERS_AI_TOKEN: "t" })).toBe(false);
		expect(workersAiOffered({ CLOUDFLARE_ACCOUNT_ID: "abc123" })).toBe(false);
		expect(workersAiOffered({ WORKERS_AI_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "abc123" })).toBe(false);
		expect(workersAiOffered({ WORKERS_AI_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "abc123" })).toBe(true);
		expect(workersAiOffered({ WORKERS_AI_TOKEN: "t", AI_GATEWAY_URL: gateway })).toBe(true);
		expect(workersAiOffered({ WORKERS_AI_TOKEN: "t", AI_GATEWAY_URL: "https://example.com" })).toBe(
			false,
		);
	});

	it("charges the account named outright, else the gateway's", () => {
		expect(workersAiAccount({ AI_GATEWAY_URL: `${gateway}/` })).toBe("abc123");
		expect(workersAiAccount({ AI_GATEWAY_URL: gateway, CLOUDFLARE_ACCOUNT_ID: " other " })).toBe(
			"other",
		);
		// A named account that is not an id is not replaced by the gateway's.
		expect(workersAiAccount({ AI_GATEWAY_URL: gateway, CLOUDFLARE_ACCOUNT_ID: "a/b" })).toBeNull();
		expect(parseGatewayUrl(`${gateway}//`)).toEqual({ account: "abc123", gateway: "main" });
		expect(parseGatewayUrl("https://gateway.ai.cloudflare.com/v1/abc123")).toBeNull();
		expect(workersAiBaseUrl("abc123")).toBe(
			"https://api.cloudflare.com/client/v4/accounts/abc123/ai/v1",
		);
	});
});

describe("a run's pull request", () => {
	const pullRequest = {
		repository: "acme/site",
		number: 12,
		url: "https://github.com/acme/site/pull/12",
	};

	it("is a pull request's page on GitHub, which the app links to, and nothing else", () => {
		expect(v.safeParse(runPullRequest, pullRequest).success).toBe(true);
		expect(
			v.safeParse(runPullRequest, {
				...pullRequest,
				repository: "a-b/c.d_e",
				url: "https://github.com/a-b/c.d_e/pull/12",
			}).success,
		).toBe(true);
		for (const url of [
			"https://evil.example/acme/site/pull/12",
			"https://github.com/acme/site/pull/13",
			"http://github.com/acme/site/pull/12",
			"javascript:alert(1)//https://github.com/acme/site/pull/12",
		]) {
			expect(v.safeParse(runPullRequest, { ...pullRequest, url }).success).toBe(false);
		}
		for (const repository of [
			"acme",
			"acme/site/x",
			"acme/../site",
			"acme/..",
			"./site",
			"acme/si te",
			"/site",
		]) {
			const url = `https://github.com/${repository}/pull/12`;
			expect(v.safeParse(runPullRequest, { ...pullRequest, repository, url }).success).toBe(false);
		}
		expect(v.safeParse(runPullRequest, { ...pullRequest, number: 0 }).success).toBe(false);
	});

	it("keeps the branch the run pushed, when it is a ref name and nothing else", () => {
		expect(
			v.safeParse(runPullRequest, { ...pullRequest, branch: "gateweave/conv-1" }).success,
		).toBe(true);
		expect(
			v.safeParse(runPullRequest, { ...pullRequest, branch: "dependabot/npm_and_yarn/x-1.0" })
				.success,
		).toBe(true);
		// The boundary is what `git check-ref-format --branch` decides, checked against it.
		for (const branch of [
			"",
			"x".repeat(256),
			"has space",
			"a..b",
			"tilde~x",
			"caret^x",
			"colon:x",
			"quest?x",
			"star*x",
			"brack[et",
			"back\\slash",
			"a//b",
			"/leading",
			"trailing/",
			"trailing.",
			".hidden",
			"a/.hidden",
			"foo.lock",
			"a/foo.lock",
			"x.lock/y",
			"@{1}",
			"@{",
			"-dash",
			"HEAD",
		]) {
			expect(v.safeParse(runPullRequest, { ...pullRequest, branch }).success).toBe(false);
		}
		for (const branch of [
			"main",
			"gateweave/conv-1",
			"brack]et",
			"a/b/c",
			"x.y",
			"v1.0.0-fixed",
			"@",
			"head",
			"HEAD/topic",
		]) {
			expect(v.safeParse(runPullRequest, { ...pullRequest, branch }).success).toBe(true);
		}
	});
});

describe("agent engines", () => {
	const definition = (fields: Record<string, unknown>) =>
		v.safeParse(agentDefinitionInput, {
			name: "Builder",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
			...fields,
		});

	it("default to Gateweave's own loop, and refuse an unknown one", () => {
		expect(outputOf(definition({}))?.engine).toBe("gateweave");
		expect(outputOf(definition({ engine: "claude-code" }))?.engine).toBe("claude-code");
		expect(outputOf(definition({ engine: "codex" }))?.engine).toBe("codex");
		expect(definition({ engine: "aider" }).success).toBe(false);
	});
});

describe("setupInput", () => {
	const base = { name: "Standard", description: null };

	it("takes only the coding agents setups can write, in their order", () => {
		expect(v.parse(setupInput, { ...base, runtimes: ["cursor", "claude-code"] }).runtimes).toEqual([
			"claude-code",
			"cursor",
		]);
		// The scanner reads Copilot's and Devin's files; setups do not write them yet.
		for (const runtime of REPOSITORY_RUNTIMES.filter(
			(each) => !(SETUP_RUNTIMES as readonly string[]).includes(each),
		)) {
			expect(v.safeParse(setupInput, { ...base, runtimes: [runtime] }).success, runtime).toBe(
				false,
			);
		}
	});
});
