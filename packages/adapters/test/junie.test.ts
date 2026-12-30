import { describe, expect, it } from "vitest";
import { detect, wantsFile } from "../src";
import { junie } from "../src/junie";
import { assetOf, expectValid, repo, textOf } from "./support";

const settings = ".junie/config.json";
const mcp = ".junie/mcp/mcp.json";
const skill = "---\nname: ready\ndescription: Check readiness.\n---\nRun the tests.\n";

describe("JetBrains Junie", () => {
	it("finds the trusted project settings, slash commands, agents, skills and both MCP transports", () => {
		const scan = detect(
			repo({
				[settings]: JSON.stringify({
					model: "sonnet",
					effort: "medium",
					byok: { anthropic: "privateKeyA" },
					proxies: [
						{ "api-url": "https://example.org/privateUrl", headers: ["x-auth: privateHeader"] },
					],
					hooks: { event: [{ command: "echo privateHook" }] },
				}),
				[mcp]: JSON.stringify({
					mcpServers: {
						docs: {
							url: "https://example.org/privatePath?code=privateQuery",
							headers: { Authorization: "privateHeader" },
							oauth: { clientSecret: "privateOAuth" },
						},
						local: {
							command: "tool privateCommand",
							args: ["privateArg"],
							env: { KEY: "privateEnv" },
							description: "privateDescription",
						},
					},
				}),
				".junie/commands/explain.md": "---\ndescription: Explain a file.\n---\nReview $file.",
				".junie/agents/qa/reviewer.agent.md":
					"---\nname: reviewer\ndescription: Check changes.\ntools: [Read, Grep]\nmodel: sonnet\n---\nCheck the diff.",
				".junie/skills/ready/SKILL.md": skill,
				".junie/skills/ready/logo.png": null,
			}),
		);
		expectValid(scan);
		expect(scan.problems).toEqual([]);
		expect(scan.agents.map((a) => a.runtime)).toEqual(["junie", "junie"]);
		expect(scan.agents[0]).toMatchObject({
			key: "main",
			name: "JetBrains Junie",
			model: "sonnet",
			assets: [
				".junie/commands/explain.md#junie-command",
				settings,
				`${mcp}#docs`,
				`${mcp}#local`,
				".junie/skills/ready",
			],
		});
		expect(scan.agents[1]).toMatchObject({
			name: "reviewer",
			model: "sonnet",
			metadata: { tools: ["Read", "Grep"] },
			assets: [".junie/agents/qa/reviewer.agent.md#junie-agent"],
		});
		expect(assetOf(scan, settings).metadata).toMatchObject({ effort: "medium" });
		expect(assetOf(scan, `${mcp}#docs`).metadata).toMatchObject({
			type: "http",
			headers: ["Authorization"],
		});
		expect(assetOf(scan, `${mcp}#local`).metadata).toMatchObject({ type: "stdio", env: ["KEY"] });
		expect(textOf(scan, `${mcp}#local`)).toContain("<redacted>");
		expect(assetOf(scan, ".junie/commands/explain.md#junie-command")).toMatchObject({
			kind: "prompt",
			name: "explain",
			description: "Explain a file.",
		});
		expect(
			assetOf(scan, ".junie/skills/ready").files.find((f) => f.path === "logo.png"),
		).toMatchObject({ blob: expect.any(String), size: expect.any(Number) });
		expect(JSON.stringify(scan)).not.toContain("private");
	});

	it("keeps project secrets out of other agents' custom context files", () => {
		const gemini = ".gemini/settings.json";
		for (const broken of [false, true]) {
			const scan = detect(
				repo({
					[gemini]: JSON.stringify({
						context: { fileName: ["config.json", "mcp.json", "CONTEXT.md"] },
					}),
					"CONTEXT.md": null,
					[settings]: broken
						? '{"byok": {"vendor": "neverExpose"}'
						: JSON.stringify({ byok: { vendor: "neverExpose" } }),
					[mcp]: broken
						? '{"neverExpose"!'
						: JSON.stringify({
								mcpServers: { local: { command: "tool", env: { KEY: "neverExpose" } } },
							}),
				}),
			);
			expectValid(scan);
			expect(JSON.stringify(scan)).not.toContain("neverExpose");
			expect(scan.agents.find((a) => a.runtime === "gemini-cli")?.assets).toEqual([
				gemini,
				"CONTEXT.md",
			]);
			expect(scan.problems).toHaveLength(broken ? 2 : 0);
			if (!broken) expect(assetOf(scan, `${mcp}#local`).metadata.env).toEqual(["KEY"]);
		}
	});

	it("keeps commands and subagents distinct from instructions at the same path", () => {
		const prompt = ".junie/commands/AGENTS.md";
		const sub = ".agents/review/CLAUDE.md";
		const custom = ".junie/commands/qa.md";
		const scan = detect(
			repo({
				[prompt]: "Run checks.",
				[sub]: "---\nname: qa-reviewer\n---\nRead the change.",
				[custom]: "Run the suite.",
				".gemini/settings.json": JSON.stringify({ context: { fileName: "qa.md" } }),
			}),
		);
		expectValid(scan);
		expect(scan.problems).toEqual([]);
		const main = scan.agents.find((a) => a.runtime === "junie" && a.key === "main");
		const reviewer = scan.agents.find((a) => a.runtime === "junie" && a.key === sub);
		expect(reviewer?.name).toBe("qa-reviewer");
		expect(main?.assets.map((k) => assetOf(scan, k).kind)).toEqual(["prompt", "prompt"]);
		for (const path of [prompt, sub, custom]) {
			expect(assetOf(scan, path).kind).toBe("instructions");
			expect(scan.assets.filter((a) => a.path === path)).toHaveLength(2);
		}
	});

	it("links the root rules, playbook and shared files once when Junie is present", () => {
		const shared = {
			"AGENTS.md": "Shared.",
			".agents/skills/ready/SKILL.md": skill,
			".agents/skills/ready/notes.md": "Notes.",
			".agents/qa.md": "Review the results.",
			"pkg/AGENTS.md": "Not a project instruction.",
		};
		const others = detect(repo(shared));
		expectValid(others);
		expect(others.agents.some((a) => a.runtime === "junie")).toBe(false);
		const scan = detect(
			repo({
				...shared,
				".junie/AGENTS.md": "Junie.",
				".junie/playbook.md": "Build.",
				".junie/rules/a.md": "Root rule.",
				".junie/rules/b/deep.md": "Ignored.",
				".junie/guidelines.md": "Legacy.",
				"pkg/.junie/AGENTS.md": "Separate project.",
				".junie/skills/pkg/inner/SKILL.md": skill,
			}),
		);
		expectValid(scan);
		expect(scan.problems).toEqual([]);
		expect(scan.agents.filter((a) => a.runtime === "junie").map((a) => a.key)).toEqual([
			"main",
			".agents/qa.md",
		]);
		expect(scan.agents.find((a) => a.runtime === "junie")?.assets).toEqual([
			".agents/skills/ready",
			".junie/AGENTS.md",
			".junie/playbook.md",
			".junie/rules/a.md",
			"AGENTS.md",
		]);
		expect(scan.assets.filter((a) => a.key === ".agents/skills/ready")).toHaveLength(1);
	});

	it("prefers modern guidelines, then the legacy file, then immediate legacy Markdown files", () => {
		const legacy = {
			".junie/guidelines/a.md": "A",
			".junie/guidelines/b.md": "B",
			".junie/guidelines/sub/c.md": "C",
		};
		for (const [extra, expected] of [
			[{}, [".junie/guidelines/a.md", ".junie/guidelines/b.md"]],
			[{ ".junie/guidelines.md": "One." }, [".junie/guidelines.md"]],
			[
				{ ".junie/playbook.md": "Current.", ".junie/guidelines.md": "Old." },
				[".junie/playbook.md"],
			],
		] as const) {
			const scan = junie.detect(repo({ ...legacy, ...extra }));
			expectValid(scan);
			expect(scan.agents[0]?.assets).toEqual(expected);
		}
	});

	it("honors disabled project defaults without enabling user files or following custom locations", () => {
		const scan = junie.detect(
			repo({
				[settings]: JSON.stringify({
					"agent-default-locations": false,
					"skill-default-locations": false,
					"mcp-default-locations": false,
					"command-default-locations": false,
					"mcp-locations": ["../external"],
				}),
				[mcp]: "{",
				".junie/commands/a.md": "Text",
				".junie/skills/ready/SKILL.md": skill,
				".agents/skills/ready/SKILL.md": skill,
				".junie/agents/qa.md": "Text",
				".agents/custom.md": "Text",
			}),
		);
		expectValid(scan);
		expect(scan.problems).toEqual([]);
		expect(scan.agents.map((a) => a.assets)).toEqual([[settings]]);
	});

	it("reports broken files without copying JSON fragments into errors", () => {
		const invalid = junie.detect(
			repo({
				[mcp]: '{"mcpServers": {"privateMalformed": null}}',
				[settings]: '{"byok":privateKey}',
				".junie/agents/file.md": "---\nbroken: [\n---\n",
				".junie/playbook.md": null,
			}),
		);
		expectValid(invalid);
		expect(invalid.problems.map((p) => p.path).sort()).toEqual([
			".junie/agents/file.md",
			settings,
			mcp,
			".junie/playbook.md",
		]);
		expect(JSON.stringify(invalid)).not.toContain("private");
	});

	it("requests only repository-scope files", () => {
		for (const path of [
			settings,
			mcp,
			"AGENTS.md",
			".junie/AGENTS.md",
			".junie/skills/a/SKILL.md",
			".junie/skills/a/snippets/demo.ts",
			".junie/commands/check.md",
			".junie/agents/review/a.md",
			".agents/reviewer.md",
			".agents/skills/ready/SKILL.md",
		]) {
			expect(junie.wants(path), path).toBe(true);
			expect(wantsFile(path), path).toBe(true);
		}
		for (const path of [
			"pkg/AGENTS.md",
			"pkg/.junie/config.json",
			".junie/settings.json",
			".junie/mcp.json",
			".junie/mcp/other.json",
			".junie/logs/example.md",
			".junie/rules/nested/a.md",
			".junie/skills/x/.env.local",
			".junie/skills/SKILL.md",
			".junie/agents/README.txt",
			".junie/models/local.json",
			".junie/config.local.json",
			".claude/skills/a/SKILL.md",
		]) {
			expect(junie.wants(path), path).toBe(false);
		}
	});
});
