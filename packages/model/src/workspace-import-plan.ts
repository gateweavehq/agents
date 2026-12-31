/**
 * What an import of a checked workspace export applies (docs/workspace-export.md): the agents run
 * by Gateweave and the library instructions and prompts. Records arrive parsed by
 * `WorkspaceImportCheck`; this keeps only those it needs, and no more text than its limit.
 */

import { INSTRUCTION_KINDS } from "./vocabulary";
import { WorkspaceImportProblem } from "./workspace-import";

export const WORKSPACE_IMPORT_APPLY_LIMITS = {
	/** Characters of instructions and prompts, all versions together. */
	text: 8 * 1024 * 1024,
	agents: 1000,
	instructions: 2000,
} as const;

export interface ImportedInstructions {
	id: string;
	kind: (typeof INSTRUCTION_KINDS)[number];
	name: string;
	/** Oldest first; `text` is null for a version that is not one file of kept text. */
	versions: { version: number; text: string | null }[];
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

export interface ImportContent {
	instructions: ImportedInstructions[];
	agents: ImportedAgent[];
}

/** What an import would do, or did. Names are the file's own. */
export interface WorkspaceImportPlan {
	/** `already`: this workspace holds records of this import, so nothing is created again. */
	state: "new" | "already" | "in_use";
	create: { instructions: string[]; agents: string[] };
	exists: { instructions: string[]; agents: string[] };
	cannot: { type: "instructions" | "agent"; name: string; why: string }[];
	leftOff: { agent: string; settings: string[] }[];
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
] as const;

export class ImportContentCollector {
	#assets = new Map<string, { kind: ImportedInstructions["kind"]; name: string }>();
	#versions: { assetId: string; version: number; files: { blob: string }[] }[] = [];
	#wanted = new Set<string>();
	#blobs = new Map<string, string | null>();
	#agents = new Map<string, ImportedAgent>();
	#definitions: Data[] = [];
	#servers = new Set<string>();
	#text = 0;

	constructor(readonly limits = WORKSPACE_IMPORT_APPLY_LIMITS) {}

	#within(count: number, limit: number) {
		if (count > limit) {
			throw new WorkspaceImportProblem("too_large", "The file holds more than one import takes");
		}
	}

	take = (type: string, data: Data) => {
		if (type === "asset") {
			const kind = INSTRUCTION_KINDS.find((each) => each === data.kind);
			if (!kind || data.repositoryId !== null) return;
			this.#assets.set(data.id as string, { kind, name: data.name as string });
			this.#within(this.#assets.size, this.limits.instructions);
		} else if (type === "asset_version") {
			if (!this.#assets.has(data.assetId as string)) return;
			const files = data.files as { blob: string }[];
			this.#versions.push({
				assetId: data.assetId as string,
				version: data.version as number,
				files,
			});
			this.#within(this.#versions.length, this.limits.instructions * 10);
			for (const file of files) this.#wanted.add(file.blob);
		} else if (type === "blob") {
			const id = data.id as string;
			if (!this.#wanted.has(id)) return;
			const content = data.content as string | null;
			this.#text += content?.length ?? 0;
			this.#within(this.#text, this.limits.text);
			this.#blobs.set(id, content);
		} else if (type === "agent") {
			this.#agents.set(data.id as string, {
				id: data.id as string,
				name: data.name as string,
				description: data.description as string | null,
				fromRepository: data.repositoryId !== null || data.runtime !== "gateweave",
				definition: null,
			});
			this.#within(this.#agents.size, this.limits.agents);
		} else if (type === "agent_definition") {
			this.#definitions.push(data);
			this.#within(this.#definitions.length, this.limits.agents);
		} else if (type === "agent_mcp_server") {
			this.#servers.add(data.agentId as string);
		}
	};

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
		return {
			instructions: [...this.#assets].map(([id, asset]) => ({
				id,
				...asset,
				versions: this.#versions
					.filter((each) => each.assetId === id)
					.sort((a, b) => a.version - b.version)
					.map(({ version, files }) => ({
						version,
						text: files.length === 1 ? (this.#blobs.get(files[0]?.blob ?? "") ?? null) : null,
					})),
			})),
			agents: [...this.#agents.values()],
		};
	}
}
