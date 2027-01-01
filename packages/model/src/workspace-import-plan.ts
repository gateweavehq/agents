/**
 * What an import of a checked workspace export applies (docs/workspace-export.md): the agents run
 * by Gateweave, their teams, setups, and the library's instructions, prompts, MCP servers and
 * environment sets. Records arrive parsed by `WorkspaceImportCheck`; this keeps only those it
 * needs, and no more text than its limit. No value of an environment variable is passed on.
 */

import { ENV_FILE } from "./inputs";
import { INSTRUCTION_KINDS } from "./vocabulary";
import { WORKSPACE_IMPORT_LIMITS, WorkspaceImportProblem } from "./workspace-import";
import { longerThan, WORKSPACE_IMPORT_SETTING_NAME } from "./workspace-import-lengths";

export const WORKSPACE_IMPORT_APPLY_LIMITS = {
	/** Characters of the library files that are taken over, all versions together. */
	text: 8 * 1024 * 1024,
	agents: 1000,
	/** Library items of any kind. */
	assets: 2000,
	teams: 500,
	setups: 500,
} as const;

/**
 * What one import reads and takes, in words, for the pages before a file is chosen. The numbers are
 * those the check and the import hold to.
 */
export function workspaceImportLimitsText(): string {
	const n = (value: number) => value.toLocaleString("en-US");
	const { fileBytes, records } = WORKSPACE_IMPORT_LIMITS;
	const { agents, teams, setups } = WORKSPACE_IMPORT_APPLY_LIMITS;
	return `One import reads a file of up to ${fileBytes / (1024 * 1024)} MB and ${n(records)} records, and takes up to ${n(agents)} agents made in the app, ${n(teams)} teams and ${n(setups)} setups.`;
}

export interface ImportedInstructions {
	id: string;
	kind: (typeof INSTRUCTION_KINDS)[number];
	name: string;
	/** Oldest first; `text` is null for a version that is not one file of kept text. */
	versions: { version: number; text: string | null }[];
}

export interface ImportedServer {
	id: string;
	name: string;
	/** Oldest first; `file` is null for a version that is not one file of kept text. */
	versions: { version: number; file: { path: string; content: string } | null }[];
}

export interface ImportedEnvironment {
	id: string;
	name: string;
	/** The current version; the names are null when the file holds no readable copy of it. */
	version: number;
	names: { variables: string[]; secrets: string[] } | null;
}

export interface ImportedAgent {
	id: string;
	name: string;
	description: string | null;
	/** Found in a repository: it comes back with a scan, not from the file. */
	fromRepository: boolean;
	definition: {
		provider: string;
		model: string;
		instructions: { assetId: string; version: number } | null;
		sandbox: boolean;
		engine: string;
		memory: boolean;
		/** Settings the import does not take over, to be set again by a person. */
		leftOff: string[];
	} | null;
}

export interface ImportedTeam {
	id: string;
	name: string;
	description: string | null;
	lead: string;
	members: { kind: "agent" | "team"; id: string }[];
	edges: { from: string; to: string; kind: string }[];
}

export interface ImportedSetup {
	id: string;
	name: string;
	description: string | null;
	runtimes: unknown[];
	pins: { assetId: string; version: number }[];
}

export interface ImportContent {
	instructions: ImportedInstructions[];
	agents: ImportedAgent[];
	mcpServers: ImportedServer[];
	environmentSets: ImportedEnvironment[];
	teams: ImportedTeam[];
	setups: ImportedSetup[];
	/** Library items of a kind no import takes over yet. */
	otherAssets: { id: string; kind: string; name: string }[];
}

export const WORKSPACE_IMPORT_PARTS = [
	"instructions",
	"environmentSets",
	"mcpServers",
	"agents",
	"teams",
	"setups",
] as const;
export type WorkspaceImportPart = (typeof WORKSPACE_IMPORT_PARTS)[number];

/** What an import would do, or did. Names are the file's own. */
export interface WorkspaceImportPlan {
	/** `already`: this workspace holds records of this import, so nothing is created again. */
	state: "new" | "already" | "in_use";
	create: Record<WorkspaceImportPart, string[]>;
	exists: Record<WorkspaceImportPart, string[]>;
	cannot: { type: WorkspaceImportPart | "library"; name: string; why: string }[];
	leftOff: { type: WorkspaceImportPart; name: string; settings: string[] }[];
}

type Data = Record<string, unknown>;

/** The record types this takes something from; the rest wait for a later version. */
export const WORKSPACE_IMPORT_APPLIED_TYPES = [
	"asset",
	"asset_version",
	"blob",
	"agent",
	"agent_definition",
	"agent_asset",
	"team",
	"team_member",
	"team_edge",
	"setup",
	"setup_asset",
] as const;

interface LibraryFile {
	path: string;
	blob: string;
}

/** The variables' and secrets' names of an `environment.json`; the values go no further. */
function environmentNames(text: string | null) {
	try {
		const { variables, secrets } = JSON.parse(text ?? "") as Data;
		if (!variables || typeof variables !== "object" || !Array.isArray(secrets)) return null;
		return { variables: Object.keys(variables), secrets: secrets.map(String) };
	} catch {
		return null;
	}
}

/** Refuses the file for a variable or header name, read from a library file, that is too long. */
export function checkSettingNames(kind: "environment set" | "MCP server", names: Iterable<string>) {
	for (const name of names) {
		if (!longerThan(name, WORKSPACE_IMPORT_SETTING_NAME)) continue;
		const what = kind === "MCP server" ? "a header or variable name" : "a variable or secret name";
		throw new WorkspaceImportProblem(
			"malformed",
			`In the library, ${what} of an ${kind} is longer than ${WORKSPACE_IMPORT_SETTING_NAME} characters`,
		);
	}
}

export class ImportContentCollector {
	#assets = new Map<string, { kind: string; name: string; version: number }>();
	#versions: { assetId: string; version: number; files: LibraryFile[] }[] = [];
	#wanted = new Set<string>();
	#blobs = new Map<string, string | null>();
	#agents = new Map<string, ImportedAgent>();
	#definitions: Data[] = [];
	#servers = new Set<string>();
	#teams = new Map<string, ImportedTeam>();
	#members: Data[] = [];
	#edges: Data[] = [];
	#setups = new Map<string, ImportedSetup>();
	#pins: Data[] = [];
	#text = 0;

	constructor(
		readonly limits: {
			[K in keyof typeof WORKSPACE_IMPORT_APPLY_LIMITS]: number;
		} = WORKSPACE_IMPORT_APPLY_LIMITS,
	) {}

	#within(count: number, limit: number, what: string) {
		if (count > limit) {
			throw new WorkspaceImportProblem(
				"too_large",
				`The file holds more than ${limit.toLocaleString("en-US")} ${what}, the most one import takes`,
			);
		}
	}

	/** Agents made in the app, which the import creates; one found in a repository comes back with a scan. */
	#appAgents = 0;
	#appDefinitions = 0;

	take = (type: string, data: Data) => {
		if (type === "asset") {
			if (data.repositoryId !== null) return;
			const { kind, name, version } = data as { kind: string; name: string; version: number };
			this.#assets.set(data.id as string, { kind, name, version });
			this.#within(this.#assets.size, this.limits.assets, "library items");
		} else if (type === "asset_version") {
			const asset = this.#assets.get(data.assetId as string);
			if (!asset || !takesFiles(asset.kind)) return;
			// Of an environment set only the current names are taken.
			if (asset.kind === "env-set" && data.version !== asset.version) return;
			const files = data.files as LibraryFile[];
			this.#versions.push({
				assetId: data.assetId as string,
				version: data.version as number,
				files,
			});
			this.#within(this.#versions.length, this.limits.assets * 10, "library versions");
			for (const file of files) this.#wanted.add(file.blob);
		} else if (type === "blob") {
			const id = data.id as string;
			if (!this.#wanted.has(id)) return;
			const content = data.content as string | null;
			this.#text += content?.length ?? 0;
			this.#within(this.#text, this.limits.text, "characters of library files");
			this.#blobs.set(id, content);
		} else if (type === "agent") {
			const fromRepository = data.repositoryId !== null || data.runtime !== "gateweave";
			const known = this.#agents.has(data.id as string);
			this.#agents.set(data.id as string, {
				id: data.id as string,
				name: data.name as string,
				description: data.description as string | null,
				fromRepository,
				definition: null,
			});
			if (!fromRepository && !known) this.#appAgents++;
			this.#within(this.#appAgents, this.limits.agents, "agents made in the app");
		} else if (type === "agent_definition") {
			this.#definitions.push(data);
			// An agent found in a repository comes back with a scan, so its versions do not count.
			if (!this.#agents.get(data.agentId as string)?.fromRepository) this.#appDefinitions++;
			this.#within(this.#appDefinitions, this.limits.agents, "versions of agents made in the app");
		} else if (type === "agent_mcp_server") {
			this.#servers.add(data.agentId as string);
		} else if (type === "team") {
			this.#teams.set(data.id as string, {
				id: data.id as string,
				name: data.name as string,
				description: data.description as string | null,
				lead: data.leadAgentId as string,
				members: [],
				edges: [],
			});
			this.#within(this.#teams.size, this.limits.teams, "teams");
		} else if (type === "team_member") {
			this.#members.push(data);
			this.#within(this.#members.length, this.limits.teams * 100, "team members");
		} else if (type === "team_edge") {
			this.#edges.push(data);
			this.#within(this.#edges.length, this.limits.teams * 100, "team links");
		} else if (type === "setup") {
			this.#setups.set(data.id as string, {
				id: data.id as string,
				name: data.name as string,
				description: data.description as string | null,
				runtimes: data.runtimes as unknown[],
				pins: [],
			});
			this.#within(this.#setups.size, this.limits.setups, "setups");
		} else if (type === "setup_asset") {
			this.#pins.push(data);
			this.#within(this.#pins.length, this.limits.setups * 200, "setup entries");
		}
	};

	/** A version's one file, as the export kept it; null when it is not one file of text. */
	#file(files: LibraryFile[]) {
		const [only, ...others] = files;
		if (!only || others.length > 0) return null;
		const content = this.#blobs.get(only.blob) ?? null;
		return content === null ? null : { path: only.path, content };
	}

	#versionsOf(assetId: string) {
		return this.#versions
			.filter((each) => each.assetId === assetId)
			.sort((a, b) => a.version - b.version)
			.map(({ version, files }) => ({ version, file: this.#file(files) }));
	}

	content(): ImportContent {
		for (const data of this.#definitions) {
			const agent = this.#agents.get(data.agentId as string);
			if (!agent) continue;
			const assetId = data.instructionsAssetId as string | null;
			const version = data.instructionsVersion as number | null;
			const leftOff = [
				data.envSetAssetId !== null && "environment set",
				this.#servers.has(agent.id) && "MCP servers",
				data.repositoryId !== null && "repository",
				(data.anyTarget === true || (data.allowedTargets as unknown[]).length > 0) &&
					"who it may hand work to",
				data.outsideTasks === true && "outside tasks",
				Boolean(data.files) && "work on files without a sandbox",
			].filter((each): each is string => each !== false);
			agent.definition = {
				provider: data.provider as string,
				model: data.model as string,
				instructions: assetId !== null && version !== null ? { assetId, version } : null,
				sandbox: data.sandbox as boolean,
				engine: data.engine as string,
				memory: data.memory as boolean,
				leftOff,
			};
		}
		for (const { teamId, kind, memberId } of this.#members) {
			this.#teams
				.get(teamId as string)
				?.members.push({ kind: kind as "agent" | "team", id: memberId as string });
		}
		for (const { teamId, fromId, toId, kind } of this.#edges) {
			this.#teams
				.get(teamId as string)
				?.edges.push({ from: fromId as string, to: toId as string, kind: kind as string });
		}
		for (const { setupId, assetId, version } of this.#pins) {
			this.#setups
				.get(setupId as string)
				?.pins.push({ assetId: assetId as string, version: version as number });
		}
		const content: ImportContent = {
			instructions: [],
			agents: [...this.#agents.values()],
			mcpServers: [],
			environmentSets: [],
			teams: [...this.#teams.values()],
			setups: [...this.#setups.values()],
			otherAssets: [],
		};
		for (const [id, { kind, name, version }] of this.#assets) {
			const instructions = INSTRUCTION_KINDS.find((each) => each === kind);
			if (instructions) {
				const versions = this.#versionsOf(id).map((each) => ({
					version: each.version,
					text: each.file?.content ?? null,
				}));
				content.instructions.push({ id, kind: instructions, name, versions });
			} else if (kind === "mcp-server") {
				content.mcpServers.push({ id, name, versions: this.#versionsOf(id) });
			} else if (kind === "env-set") {
				const file = this.#versionsOf(id)[0]?.file;
				const names = file?.path === ENV_FILE ? environmentNames(file.content) : null;
				if (names) checkSettingNames("environment set", [...names.variables, ...names.secrets]);
				content.environmentSets.push({ id, name, version, names });
			} else {
				content.otherAssets.push({ id, kind, name });
			}
		}
		return content;
	}
}

/** The library kinds whose files an import reads. */
function takesFiles(kind: string) {
	return (
		kind === "mcp-server" ||
		kind === "env-set" ||
		(INSTRUCTION_KINDS as readonly string[]).includes(kind)
	);
}
