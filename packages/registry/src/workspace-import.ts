/**
 * The registry's part of applying a checked workspace export (docs/workspace-export.md). It only
 * creates. The same code answers the dry run, inside a transaction that is rolled back, so what a
 * person confirms is what happens. Ids are derived from the workspace and the file's own ids, so
 * the same file finds what it made before and makes nothing twice.
 */
import {
	agentDefinitionInput,
	envSetInput,
	type ImportContent,
	type ImportedServer,
	libraryEditInput,
	mcpServerEditInput,
	mcpServerInput,
	newTeamInput,
	setupInput,
	setupPins,
	teamGraphInput,
	WORKSPACE_IMPORT_PARTS,
	type WorkspaceImportPart,
	type WorkspaceImportPlan,
	writtenAssetInput,
} from "@gateweave/agents-model";
import { eq } from "drizzle-orm";
import * as v from "valibot";
import { agents, assets, setups, teams } from "./db/schema";
import { AgentError, createAgent } from "./definitions";
import { createEnvSet, EnvironmentError } from "./environment";
import { stateDigest } from "./hash";
import { emptyForImport } from "./import-config";
import { createLibraryAsset, editLibraryAsset, LibraryError, writtenFileName } from "./library";
import { createMcpServer, editMcpServer, McpServerError, storedServer } from "./mcp-servers";
import { pauseAgent } from "./queries";
import { createSetup, SetupError, setSetupAssets } from "./setups";
import type { Db } from "./state";
import { createTeam, setTeamGraph, TeamError } from "./teams";

/** The new id of a record of the file in this workspace: a UUID made of their hash. */
function importedId(seed: string, type: string, id: string): string {
	const hex = stateDigest(JSON.stringify([seed, type, id]));
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Why one record was refused, in words fit to show; anything else is a fault and is thrown on. */
function reason(error: unknown): string {
	const refusals = [
		AgentError,
		LibraryError,
		McpServerError,
		EnvironmentError,
		TeamError,
		SetupError,
	];
	if (refusals.some((type) => error instanceof type)) return (error as Error).message;
	if (v.isValiError(error)) return error.issues[0].message;
	throw error;
}

/** What a header may say before the variable it names, and still be no secret. */
const HEADER_PREFIXES = ["", "Bearer", "Basic", "Token"];

/**
 * The settings of one version of an MCP server that hold no secret: its address, and the headers
 * that only name a variable. Any other header is named and left out, since its value may be one.
 */
function serverSettings(file: ImportedServer["versions"][number]["file"]) {
	if (!file) return { problem: "A version is not one file of text that was kept" };
	const read = storedServer([file]);
	if ("problem" in read) return { problem: read.problem };
	const { server } = read;
	if (server.transport === "stdio") {
		return { problem: "It runs as a local command: add it again from where it came from" };
	}
	const headers: { name: string; value: string }[] = [];
	const dropped: string[] = [];
	for (const { name, value } of server.headers) {
		const prefix = typeof value === "string" ? null : value.prefix.trim();
		if (typeof value === "string" || prefix === null || !HEADER_PREFIXES.includes(prefix)) {
			dropped.push(name);
		} else {
			headers.push({ name, value: `${prefix} \${${value.variable}}`.trim() });
		}
	}
	return { settings: { transport: server.transport, url: server.url, headers }, dropped };
}

const parts = () =>
	Object.fromEntries(WORKSPACE_IMPORT_PARTS.map((part) => [part, []])) as unknown as Record<
		WorkspaceImportPart,
		string[]
	>;

export function importContent(
	db: Db,
	storage: DurableObjectStorage,
	content: ImportContent,
	{ seed, by, now }: { seed: string; by: string; now: number },
): WorkspaceImportPlan {
	const plan: WorkspaceImportPlan = {
		state: "new",
		create: parts(),
		exists: parts(),
		cannot: [],
		leftOff: [],
	};
	const withIds = <T extends { id: string }>(type: string, each: T[]) =>
		each.map((one) => ({ ...one, newId: importedId(seed, type, one.id) }));
	const instructions = withIds("asset", content.instructions);
	const environmentSets = withIds("asset", content.environmentSets);
	const mcpServers = withIds("asset", content.mcpServers);
	const incoming = withIds("agent", content.agents);
	const incomingTeams = withIds("team", content.teams);
	const incomingSetups = withIds("setup", content.setups);
	// Removed rows count too: what a person removed after an import does not come back.
	for (const [part, table, records] of [
		["instructions", assets, instructions],
		["environmentSets", assets, environmentSets],
		["mcpServers", assets, mcpServers],
		["agents", agents, incoming],
		["teams", teams, incomingTeams],
		["setups", setups, incomingSetups],
	] as const) {
		for (const each of records) {
			if (db.select({ id: table.id }).from(table).where(eq(table.id, each.newId)).get()) {
				plan.exists[part].push(each.name);
			}
		}
	}
	if (Object.values(plan.exists).some((names) => names.length > 0)) {
		return { ...plan, state: "already" };
	}
	if (!emptyForImport(storage.sql, now)) return { ...plan, state: "in_use" };

	/** Makes one record in its own transaction, so one that is refused leaves nothing of itself. */
	const make = (part: WorkspaceImportPart, name: string, write: () => void) => {
		try {
			storage.transactionSync(write);
			plan.create[part].push(name);
			return true;
		} catch (error) {
			plan.cannot.push({ type: part, name, why: reason(error) });
			return false;
		}
	};
	const leaveOff = (type: WorkspaceImportPart, name: string, settings: string[]) => {
		if (settings.length > 0) plan.leftOff.push({ type, name, settings });
	};
	/** Old version of a library item in the file, to the version it has here. */
	const pins = new Map<string, { assetId: string; versions: Map<number, number> }>();

	for (const each of instructions) {
		const versions = new Map<number, number>();
		const made = make("instructions", each.name, () => {
			for (const [at, { version, text }] of each.versions.entries()) {
				if (text === null) {
					throw new LibraryError("A version is not one file of text that was kept");
				}
				const input = v.parse(writtenAssetInput, { kind: each.kind, name: each.name, text });
				if (at === 0) {
					createLibraryAsset(db, input, now, each.newId);
					versions.set(version, 1);
					continue;
				}
				const path = writtenFileName(each.kind, input.name);
				const edit = { libraryAssetId: each.newId, files: [{ path, content: input.text }] };
				versions.set(version, editLibraryAsset(db, v.parse(libraryEditInput, edit), now));
			}
			if (versions.size === 0) throw new LibraryError("The file holds no version of it");
		});
		if (made) pins.set(each.id, { assetId: each.newId, versions });
	}

	for (const each of environmentSets) {
		const made = make("environmentSets", each.name, () => {
			if (!each.names) throw new EnvironmentError("The file holds no readable copy of it");
			const input = v.parse(envSetInput, {
				name: each.name,
				variables: Object.fromEntries(each.names.variables.map((name) => [name, ""])),
				secrets: each.names.secrets,
			});
			createEnvSet(db, input, now, each.newId);
		});
		if (!made) continue;
		pins.set(each.id, { assetId: each.newId, versions: new Map([[each.version, 1]]) });
		const names = [...(each.names?.variables ?? []), ...(each.names?.secrets ?? [])];
		leaveOff(
			"environmentSets",
			each.name,
			names.map((name) => `the value of ${name}`),
		);
	}

	for (const each of mcpServers) {
		const versions = new Map<number, number>();
		const read = each.versions.map((one) => ({ ...one, ...serverSettings(one.file) }));
		const current = read.at(-1);
		const made = make("mcpServers", each.name, () => {
			// What it is now decides; an earlier version that cannot be read is only passed over.
			if (!current?.settings) {
				throw new McpServerError(current?.problem ?? "The file holds no version of it");
			}
			let created = false;
			for (const { version, settings } of read) {
				if (!settings) continue;
				if (!created) {
					const input = v.parse(mcpServerInput, { name: each.name, ...settings });
					createMcpServer(db, input, now, each.newId);
					versions.set(version, 1);
					created = true;
					continue;
				}
				const input = v.parse(mcpServerEditInput, { assetId: each.newId, ...settings });
				versions.set(version, editMcpServer(db, input, now));
			}
		});
		if (!made) continue;
		pins.set(each.id, { assetId: each.newId, versions });
		leaveOff("mcpServers", each.name, [
			"a sign-in or key, if the server asks for one",
			...(current?.dropped ?? []).map((name) => `the header ${name}`),
		]);
	}

	for (const each of content.otherAssets) {
		const why = `A library item of the kind ${each.kind} is not imported yet`;
		plan.cannot.push({ type: "library", name: each.name, why });
	}

	/** Old id of an agent or team that was made, to its id here. */
	const members = new Map<string, string>();
	for (const { id, definition, fromRepository, name, description, newId } of incoming) {
		const refuse = (why: string) => plan.cannot.push({ type: "agents", name, why });
		if (fromRepository) {
			refuse("It was found in a repository: connect the repository and scan it");
			continue;
		}
		if (!definition) {
			refuse("The file holds no definition of it");
			continue;
		}
		const pin = definition.instructions && pins.get(definition.instructions.assetId);
		const version = pin?.versions.get(definition.instructions?.version ?? 0);
		if (definition.instructions && (!pin || version === undefined)) {
			// Without its instructions it would be another agent than the one exported.
			refuse("Its instructions cannot be taken over");
			continue;
		}
		const made = make("agents", name, () => {
			const input = v.parse(agentDefinitionInput, {
				name,
				description,
				provider: definition.provider,
				model: definition.model,
				instructions: pin ? { assetId: pin.assetId, version } : null,
				sandbox: definition.sandbox,
				engine: definition.engine,
				memory: definition.memory,
			});
			createAgent(db, input, now, newId);
			pauseAgent(db, newId, by);
		});
		if (!made) continue;
		members.set(id, newId);
		leaveOff("agents", name, definition.leftOff);
	}

	// A team comes after the teams in it, so each is made whole or not at all.
	let waiting = incomingTeams;
	const ready = (team: (typeof incomingTeams)[number]) =>
		members.has(team.lead) && team.members.every((member) => members.has(member.id));
	for (let next = waiting.filter(ready); next.length > 0; next = waiting.filter(ready)) {
		waiting = waiting.filter((team) => !next.includes(team));
		for (const team of next) {
			const at = (id: string) => members.get(id);
			const made = make("teams", team.name, () => {
				const { name, description } = team;
				const input = v.parse(newTeamInput, { name, description, lead: at(team.lead) });
				createTeam(db, input, now, team.newId);
				const graph = v.parse(teamGraphInput, {
					lead: at(team.lead),
					members: team.members.map(({ kind, id }) => ({ kind, id: at(id) })),
					edges: team.edges.map(({ from, to, kind }) => ({ from: at(from), to: at(to), kind })),
				});
				setTeamGraph(db, team.newId, graph, now);
			});
			if (made) members.set(team.id, team.newId);
		}
	}
	for (const { name } of waiting) {
		const why = "An agent or team in it cannot be taken over";
		plan.cannot.push({ type: "teams", name, why });
	}

	const assetNames = new Map(
		[...instructions, ...environmentSets, ...mcpServers, ...content.otherAssets].map((each) => [
			each.id,
			each.name,
		]),
	);
	for (const setup of incomingSetups) {
		const pinned: { assetId: string; version: number }[] = [];
		const missing: string[] = [];
		for (const { assetId, version } of setup.pins) {
			const pin = pins.get(assetId);
			const here = pin?.versions.get(version);
			if (pin && here !== undefined) pinned.push({ assetId: pin.assetId, version: here });
			else missing.push(assetNames.get(assetId) ?? "an item from a repository");
		}
		const made = make("setups", setup.name, () => {
			const { name, description, runtimes } = setup;
			const input = v.parse(setupInput, { name, description, runtimes });
			createSetup(db, input, now, setup.newId);
			setSetupAssets(db, setup.newId, v.parse(setupPins, pinned), now);
		});
		if (made) leaveOff("setups", setup.name, missing);
	}
	return plan;
}
