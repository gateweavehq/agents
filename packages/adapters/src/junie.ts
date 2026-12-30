/**
 * JetBrains Junie CLI. Project formats checked 2026-12-30:
 * https://junie.jetbrains.com/docs/guidelines-and-memory.html
 * https://junie.jetbrains.com/docs/junie-cli-configuration.html
 * https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html
 * https://junie.jetbrains.com/docs/agent-skills.html
 * https://junie.jetbrains.com/docs/junie-cli-subagents.html
 * https://junie.jetbrains.com/docs/custom-slash-commands.html
 *
 * The guideline list suggests a choice between the two AGENTS files. In trusted Git
 * projects Junie 26.12.2 sent both, the playbook and immediate rules to a local
 * fixture. It used the legacy file or directory only when none of those existed.
 * Model profiles, user files and custom external locations are outside this scan.
 */
import type { DetectedAgent, ScanProblem } from "@gateweave/agents-model";
import { addProblem, flatFields, instructionsAsset } from "./assets";
import { type ConfigFile, mcpServerAssets, readConfig, settingsAsset } from "./config";
import { Findings } from "./findings";
import { markdownAsset } from "./markdown";
import { REDACTED } from "./redaction";
import { skillAssets } from "./skills";
import type { Adapter, Detection, RepositoryTree } from "./types";
import { basename, compare, isEnvFile, isPlainObject, str, truncate } from "./util";

const CONFIG = ".junie/config.json";
const MCP = ".junie/mcp/mcp.json";
const LEGACY = ".junie/guidelines.md";
const modern = /^(?:AGENTS|\.junie\/(?:AGENTS|playbook|rules\/[^/]+))\.md$/;
const legacy = /^\.junie\/guidelines\/[^/]+\.md$/;
const command = /^\.junie\/commands\/[^/]+\.md$/;
const subagent = /^(?:\.junie\/agents|\.agents(?!\/skills\/))\/.+\.md$/;
const skill = /^(?:\.junie|\.agents)\/skills\/[^/]+\/.+$/;
const skillFile = /^(?:\.junie|\.agents)\/skills\/[^/]+\/SKILL\.md$/;

function wants(path: string): boolean {
	return (
		!isEnvFile(path) &&
		(path === CONFIG ||
			path === MCP ||
			path === LEGACY ||
			modern.test(path) ||
			legacy.test(path) ||
			command.test(path) ||
			subagent.test(path) ||
			skill.test(path))
	);
}

// A parser error can quote a piece of a secret. Report the file, never the parser's excerpt.
function configAt(tree: RepositoryTree, path: string, problems: ScanProblem[]): ConfigFile | null {
	const config = readConfig(tree, path, "json", []);
	if (!config && tree.has(path))
		addProblem(problems, path, "Cannot read the Junie JSON configuration");
	return config;
}

// Proxies and hook commands may contain inline credentials. Keep just the documented
// scalar defaults and provider names. The shared redactor masks every BYOK value.
function projectSettings(config: ConfigFile) {
	const parsed: Record<string, unknown> = {};
	for (const name of ["model", "effort", "provider"]) {
		const value = str(config.parsed[name]);
		if (value) parsed[name] = value;
	}
	for (const name of ["agent", "skill", "mcp", "command", "model"]) {
		const key = `${name}-default-locations`;
		if (typeof config.parsed[key] === "boolean") parsed[key] = config.parsed[key];
	}
	if (isPlainObject(config.parsed.byok)) parsed.byok = config.parsed.byok;
	return settingsAsset({ ...config, parsed });
}

function servers(tree: RepositoryTree, found: Findings) {
	const config = configAt(tree, MCP, found.problems);
	if (!config) return;
	const table = config.parsed.mcpServers;
	if (!isPlainObject(table)) {
		addProblem(found.problems, MCP, "Expected an mcpServers object");
		return;
	}
	const known: Record<string, unknown> = Object.create(null);
	for (const [name, server] of Object.entries(table)) {
		if (!isPlainObject(server) || !name.trim() || (!str(server.url) && !str(server.command))) {
			addProblem(found.problems, MCP, "Expected a named server with a URL or command");
			continue;
		}
		// Junie allows arbitrary positional arguments and URL path credentials.
		// Preserve transport and variable names without storing executable text.
		known[name] = {
			...(str(server.url) ? { type: "http", url: REDACTED } : { type: "stdio", command: REDACTED }),
			...(isPlainObject(server.env) && { env: server.env }),
			...(isPlainObject(server.headers) && { headers: server.headers }),
		};
	}
	found.readAll(mcpServerAssets(config, known, found.problems));
}

function agentFile(tree: RepositoryTree, path: string, found: Findings): DetectedAgent | null {
	const stem = basename(path).replace(/(?:\.agent)?\.md$/, "");
	const result = markdownAsset(tree, path, "instructions", found.problems, (data) => ({
		name: str(data.name) ?? stem,
		description: str(data.description),
		metadata: flatFields(data, ["name", "description"]),
	}));
	if (!result) return null;
	const { asset, data } = result;
	// The same Markdown file can also be another runtime's instructions.
	asset.key = `${path}#junie-agent`;
	found.assets.push(asset);
	const model = str(data.model);
	return {
		runtime: "junie",
		key: path,
		name: asset.name,
		description: asset.description,
		model: model ? truncate(model, 200) : null,
		path,
		metadata: asset.metadata,
		assets: [asset.key],
	};
}

function detect(tree: RepositoryTree): Detection {
	const found = new Findings();
	const paths = [...tree.keys()].filter(wants).sort(compare);
	const agents: DetectedAgent[] = [];
	// Shared files alone belong to other adapters. A support file without a skill
	// definition does not establish that this project uses Junie.
	if (!paths.some((p) => p.startsWith(".junie/") && (!skill.test(p) || skillFile.test(p)))) {
		return { agents, assets: [], problems: [] };
	}
	const config = configAt(tree, CONFIG, found.problems);
	const enabled = (kind: string) => config?.parsed[`${kind}-default-locations`] !== false;
	let model: string | null = null;
	if (config) {
		const asset = projectSettings(config);
		found.read(asset);
		model = str(asset.metadata.model);
	}
	const current = paths.filter((path) => modern.test(path));
	const instructions = current.length
		? current
		: tree.has(LEGACY)
			? [LEGACY]
			: paths.filter((path) => legacy.test(path));
	for (const path of instructions) found.read(instructionsAsset(tree, path, found.problems));
	if (enabled("mcp")) servers(tree, found);
	for (const path of paths) {
		if (enabled("agent") && subagent.test(path)) {
			const agent = agentFile(tree, path, found);
			if (agent) agents.push(agent);
		}
		if (enabled("command") && command.test(path)) {
			const entry = markdownAsset(tree, path, "prompt", found.problems, (data, body) => ({
				name: basename(path).slice(0, -3),
				description:
					str(data.description) ??
					str(body.split(/\r?\n\s*\r?\n/).find((p) => p.trim() && !p.trimStart().startsWith("#"))),
				metadata: flatFields(data, ["description"]),
			}));
			if (entry) found.read({ ...entry.asset, key: `${path}#junie-command` });
		}
	}
	if (enabled("skill")) {
		// Restrict definitions to immediate children. Keep every supporting file
		// inside a real skill so another adapter sees the identical shared asset.
		const roots = [".junie/skills", ".agents/skills"];
		const skills = new Map(
			[...tree].filter(
				([p]) => skill.test(p) && tree.has(`${p.split("/").slice(0, 3).join("/")}/SKILL.md`),
			),
		);
		found.readAll(skillAssets(skills, roots, found.problems));
	}
	if (found.reads.length || agents.length)
		agents.unshift({
			runtime: "junie",
			key: "main",
			name: "JetBrains Junie",
			description: null,
			model: model ? truncate(model, 200) : null,
			path: null,
			metadata: {},
			assets: [...new Set(found.reads)].sort(compare),
		});
	return { agents, assets: found.assets, problems: found.problems };
}

export const junie: Adapter = { runtime: "junie", wants, detect };
