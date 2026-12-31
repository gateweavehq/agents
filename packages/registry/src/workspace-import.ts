/**
 * The registry's part of applying a checked workspace export (docs/workspace-export.md). It only
 * creates. The same code answers the dry run, inside a transaction that is rolled back, so what a
 * person confirms is what happens. Ids are derived from the workspace and the file's own ids, so
 * the same file finds what it made before and makes nothing twice.
 */
import {
	agentDefinitionInput,
	type ImportContent,
	libraryEditInput,
	type WorkspaceImportPlan,
	writtenAssetInput,
} from "@gateweave/agents-model";
import { eq } from "drizzle-orm";
import * as v from "valibot";
import { agents, assets } from "./db/schema";
import { AgentError, createAgent } from "./definitions";
import { stateDigest } from "./hash";
import { emptyForImport } from "./import-config";
import { createLibraryAsset, editLibraryAsset, LibraryError, writtenFileName } from "./library";
import { pauseAgent } from "./queries";
import type { Db } from "./state";

/** The new id of a record of the file in this workspace: a UUID made of their hash. */
function importedId(seed: string, type: string, id: string): string {
	const hex = stateDigest(JSON.stringify([seed, type, id]));
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Why one record was refused, in words fit to show; anything else is a fault and is thrown on. */
function reason(error: unknown): string {
	if (error instanceof AgentError || error instanceof LibraryError) return error.message;
	if (v.isValiError(error)) return error.issues[0].message;
	throw error;
}

export function importContent(
	db: Db,
	storage: DurableObjectStorage,
	content: ImportContent,
	{ seed, by, now }: { seed: string; by: string; now: number },
): WorkspaceImportPlan {
	const plan: WorkspaceImportPlan = {
		state: "new",
		create: { instructions: [], agents: [] },
		exists: { instructions: [], agents: [] },
		cannot: [],
		leftOff: [],
	};
	const instructions = content.instructions.map((each) => ({
		...each,
		newId: importedId(seed, "asset", each.id),
	}));
	const incoming = content.agents.map((each) => ({
		...each,
		newId: importedId(seed, "agent", each.id),
	}));
	// Removed rows count too: what a person removed after an import does not come back.
	for (const each of instructions) {
		if (db.select({ id: assets.id }).from(assets).where(eq(assets.id, each.newId)).get()) {
			plan.exists.instructions.push(each.name);
		}
	}
	for (const each of incoming) {
		if (db.select({ id: agents.id }).from(agents).where(eq(agents.id, each.newId)).get()) {
			plan.exists.agents.push(each.name);
		}
	}
	if (plan.exists.instructions.length + plan.exists.agents.length > 0) {
		return { ...plan, state: "already" };
	}
	if (!emptyForImport(storage.sql, now)) return { ...plan, state: "in_use" };

	/** Old version of an asset in the file, to the version it has here. */
	const pins = new Map<string, { assetId: string; versions: Map<number, number> }>();
	for (const each of instructions) {
		try {
			// Its own transaction: one that is refused leaves nothing of itself.
			storage.transactionSync(() => {
				const versions = new Map<number, number>();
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
				pins.set(each.id, { assetId: each.newId, versions });
			});
			plan.create.instructions.push(each.name);
		} catch (error) {
			plan.cannot.push({ type: "instructions", name: each.name, why: reason(error) });
		}
	}

	for (const { definition, fromRepository, name, description, newId } of incoming) {
		const refuse = (why: string) => plan.cannot.push({ type: "agent", name, why });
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
		try {
			storage.transactionSync(() => {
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
			plan.create.agents.push(name);
			if (definition.leftOff.length > 0) {
				plan.leftOff.push({ agent: name, settings: definition.leftOff });
			}
		} catch (error) {
			refuse(reason(error));
		}
	}
	return plan;
}
