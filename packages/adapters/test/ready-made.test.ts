/**
 * The ready-made setups under `setups/` at the repository root ship to every workspace, so each
 * folder must read, write cleanly for the agents it names, and carry no secret. Adding a folder
 * adds its tests; nothing here lists them.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseToml } from "smol-toml";
import { describe, expect, it } from "vitest";
import {
	detect,
	readSetupFolder,
	readyMadeMcpProblems,
	type SetupFolder,
	wantsFile,
	withAddresses,
	writeAssets,
} from "../src";
import { repo } from "./support";

const ROOT = fileURLToPath(new URL("../../../setups", import.meta.url));

/** Every file below `dir`, dotfiles included, by path relative to it with forward slashes. */
function filesIn(dir: string, prefix = ""): Map<string, string> {
	const files = new Map<string, string>();
	for (const name of readdirSync(join(dir, prefix))) {
		const path = prefix === "" ? name : `${prefix}/${name}`;
		if (statSync(join(dir, path)).isDirectory()) {
			for (const [inner, text] of filesIn(dir, path)) files.set(inner, text);
		} else {
			files.set(path, readFileSync(join(dir, path), "utf8"));
		}
	}
	return files;
}

const slugs = readdirSync(ROOT).filter((name) => statSync(join(ROOT, name)).isDirectory());

function load(slug: string): { files: Map<string, string>; setup: SetupFolder } {
	const files = filesIn(join(ROOT, slug));
	const result = readSetupFolder(files);
	if (!result.ok) throw new Error(`${slug}: ${result.problems.join("; ")}`);
	return { files, setup: result.setup };
}

function readServerFileFixture(path: string, content: string, askUrl = false): SetupFolder {
	const result = readSetupFolder(
		new Map([
			[
				"setup.json",
				JSON.stringify({
					name: "Fixture",
					runtimes: ["claude-code"],
					assets: [
						{
							kind: "mcp-server",
							name: "fixture",
							path,
							...(askUrl ? { askUrl: "The server's address" } : {}),
						},
					],
				}),
			],
			[path, content],
		]),
	);
	if (!result.ok) throw new Error(result.problems.join("; "));
	return result.setup;
}

function readServerFixture(server: Record<string, unknown>, askUrl = false): SetupFolder {
	return readServerFileFixture("server.json", JSON.stringify(server), askUrl);
}

const REFERENCE = /^[^$]*\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}$/;
const CREDENTIAL = /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-[A-Za-z0-9_-]{20,}/;

describe("ready-made setups", () => {
	it("has at least one folder", () => {
		expect(slugs.length).toBeGreaterThan(0);
	});

	describe("MCP allowlist", () => {
		it("accepts the GitHub host", () => {
			const setup = readServerFixture({ type: "http", url: "https://api.githubcopilot.com/mcp/" });
			expect(readyMadeMcpProblems(setup)).toEqual([]);
		});

		it("accepts example.com for a server whose address is asked for", () => {
			const setup = readServerFixture({ type: "http", url: "https://example.com/mcp" }, true);
			expect(readyMadeMcpProblems(setup)).toEqual([]);
		});

		it("reports a server it cannot read", () => {
			const setup = readServerFixture({
				type: "websocket",
				url: "https://api.githubcopilot.com/mcp/",
			});
			expect(readyMadeMcpProblems(setup)).toEqual([
				expect.stringContaining('The transport "websocket" is not supported'),
			]);
		});

		it("rejects a fixed server over plain http", () => {
			const setup = readServerFixture({ type: "http", url: "http://api.githubcopilot.com/mcp/" });
			expect(readyMadeMcpProblems(setup)).toEqual([
				expect.stringContaining("the server address must use https"),
			]);
		});

		it("rejects userinfo in a fixed server address", () => {
			const setup = readServerFixture({
				type: "http",
				url: "https://user:pw@api.githubcopilot.com/mcp/",
			});
			expect(readyMadeMcpProblems(setup)).toEqual([
				expect.stringContaining("the server address must not carry credentials"),
			]);
		});

		it("rejects an empty userinfo in a fixed server address", () => {
			for (const url of [
				"https://@api.githubcopilot.com/mcp/",
				"https://:@api.githubcopilot.com/mcp/",
			]) {
				const setup = readServerFixture({ type: "http", url });
				expect(readyMadeMcpProblems(setup)).toEqual([
					expect.stringContaining("the server address must not carry credentials"),
				]);
			}
		});

		it("rejects a fixed server with a custom port", () => {
			const setup = readServerFixture({
				type: "http",
				url: "https://api.githubcopilot.com:8443/mcp/",
			});
			expect(readyMadeMcpProblems(setup)).toEqual([
				expect.stringContaining("the server address must use the default https port"),
			]);
		});

		it("rejects a remote server with an executable helper", () => {
			const setup = readServerFixture({
				type: "http",
				url: "https://api.githubcopilot.com/mcp/",
				headersHelper: "echo token",
			});
			expect(readyMadeMcpProblems(setup)).toEqual([
				expect.stringContaining('the field "headersHelper" is not allowlisted'),
			]);
		});

		it("rejects Gemini trust on a listed host", () => {
			const setup = readServerFixture({
				httpUrl: "https://api.githubcopilot.com/mcp/",
				trust: true,
			});
			expect(readyMadeMcpProblems(setup)).toEqual([
				expect.stringContaining('the field "trust" is not allowlisted'),
			]);
		});

		it("rejects httpUrl in a Codex server file", () => {
			const setup = readServerFileFixture(
				"server.toml",
				'url = "https://api.githubcopilot.com/mcp/"\nhttpUrl = "https://unlisted.example.net/mcp/"\n',
			);
			expect(readyMadeMcpProblems(setup)).toEqual([
				expect.stringContaining('the field "httpUrl" is not allowlisted'),
			]);
		});

		const pinned = {
			hosts: [],
			askUrlExampleHosts: [],
			commands: [{ command: "node", args: ["s.js"] }],
		};

		it("rejects a listed command with a cwd", () => {
			const setup = readServerFixture({ command: "node", args: ["s.js"], cwd: "/tmp" });
			expect(readyMadeMcpProblems(setup, pinned)).toEqual([
				expect.stringContaining('the field "cwd" is not allowlisted'),
			]);
		});

		it("rejects a listed command with a literal env value", () => {
			const setup = readServerFixture({
				command: "node",
				args: ["s.js"],
				env: { NODE_OPTIONS: "--require x" },
			});
			expect(readyMadeMcpProblems(setup, pinned)).toEqual([
				expect.stringContaining("must be a variable reference"),
			]);
		});

		it("rejects a listed command whose env reference carries literal text", () => {
			const setup = readServerFixture({
				command: "node",
				args: ["s.js"],
				// biome-ignore lint/suspicious/noTemplateCurlyInString: Test a literal reference.
				env: { NODE_OPTIONS: "--require x ${NODE_OPTIONS}" },
			});
			expect(readyMadeMcpProblems(setup, pinned)).toEqual([
				expect.stringContaining("must be a variable reference"),
			]);
		});

		it("rejects example.com when no address is asked for", () => {
			const setup = readServerFixture({ type: "http", url: "https://example.com/mcp" });
			expect(readyMadeMcpProblems(setup)).toEqual([
				expect.stringContaining('the host "example.com" is not allowlisted'),
			]);
		});

		it("rejects a fixture whose host is not on the allowlist", () => {
			const setup = readServerFixture({ type: "http", url: "https://unlisted.example.net/mcp" });
			expect(readyMadeMcpProblems(setup)).toEqual([
				expect.stringContaining('the host "unlisted.example.net" is not allowlisted'),
			]);
		});

		it("rejects a command server that is not listed", () => {
			const setup = readServerFixture({ command: "node", args: ["server.js"] });
			expect(readyMadeMcpProblems(setup)).toEqual([
				expect.stringContaining('the command server "node server.js" is not allowlisted'),
			]);
		});

		it("accepts a command server pinned on the allowlist", () => {
			const setup = readServerFixture({ command: "node", args: ["server.js"] });
			const problems = readyMadeMcpProblems(setup, {
				hosts: [],
				askUrlExampleHosts: [],
				commands: [{ command: "node", args: ["server.js"] }],
			});
			expect(problems).toEqual([]);
		});
	});

	for (const slug of slugs) {
		describe(slug, () => {
			const { files, setup } = load(slug);
			const written = writeAssets(setup.assets, setup.runtimes);

			it("takes an address like its example for each server it asks one for", () => {
				const examples = setup.addresses.map(({ server, example }) => [server, example]);
				const answered = withAddresses(setup, Object.fromEntries(examples));
				expect(answered.ok ? [] : answered.problems).toEqual([]);
			});

			it("has no dotfiles", () => {
				const dotted = [...files.keys()].filter((path) =>
					path.split("/").some((part) => part.startsWith(".")),
				);
				expect(dotted).toEqual([]);
			});

			it("writes for its runtimes without problems", () => {
				expect(written.problems).toEqual([]);
				expect(written.files.length).toBeGreaterThan(0);
			});

			it("uses only allowlisted MCP servers", () => {
				expect(readyMadeMcpProblems(setup)).toEqual([]);
			});

			it("writes only files the scanner downloads", () => {
				const unwanted = written.files.map((file) => file.path).filter((path) => !wantsFile(path));
				expect(unwanted).toEqual([]);
			});

			for (const runtime of setup.runtimes) {
				it(`is found again from what it writes for ${runtime}`, () => {
					const result = writeAssets(setup.assets, [runtime]);
					expect(result.problems).toEqual([]);
					const found = detect(
						repo(Object.fromEntries(result.files.map((file) => [file.path, file.content]))),
					);
					expect(found.problems).toEqual([]);
					for (const asset of setup.assets) {
						const same = found.assets.filter((item) => item.kind === asset.kind);
						if (asset.kind === "instructions") {
							// Which file holds the text depends on the agent; the text is what must survive.
							const text = asset.files.map((file) => file.content?.trim());
							const read = same.flatMap((item) => item.files.map((file) => file.content));
							expect(
								read.some((content) => text.every((part) => content?.includes(part ?? ""))),
								`${asset.name} for ${runtime}`,
							).toBe(true);
						} else {
							const item = same.find((candidate) => candidate.name === asset.name);
							expect(item, `${asset.kind} ${asset.name} for ${runtime}`).toBeDefined();
							if (asset.kind === "skill") expect(item?.files).toEqual(asset.files);
						}
					}
				});
			}

			it("holds no literal token in the MCP configuration it writes", () => {
				const configs = written.files.filter((file) =>
					/(^|\/)(\.mcp\.json|mcp\.json|settings\.json|config\.toml)$/.test(file.path),
				);
				for (const file of configs) {
					expect(file.content, file.path).not.toMatch(CREDENTIAL);
					expect(file.content, file.path).not.toContain("<redacted>");
					const value: unknown = file.path.endsWith(".toml")
						? parseToml(file.content)
						: JSON.parse(file.content);
					const servers = (value as Record<string, Record<string, Record<string, unknown>>>)[
						file.path.endsWith(".toml") ? "mcp_servers" : "mcpServers"
					];
					for (const [name, server] of Object.entries(servers ?? {})) {
						// Codex names the variable instead of writing a template, and has no literal
						// token field but `http_headers`, which must stay empty.
						expect(server.http_headers, `${file.path} ${name}`).toBeUndefined();
						for (const field of ["env", "headers"]) {
							const table = server[field];
							if (table === undefined) continue;
							for (const [key, text] of Object.entries(table as Record<string, unknown>)) {
								expect(text, `${file.path} ${name} ${field}.${key}`).toMatch(REFERENCE);
							}
						}
					}
				}
			});
		});
	}
});
