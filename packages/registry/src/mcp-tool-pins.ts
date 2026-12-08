/**
 * Pinned MCP tool definitions. A turn never receives the pinned schemas themselves: it receives
 * only SHA-256 digests of their canonical definitions, computes the same digest of what the
 * server offers now, and offers a tool only when the two match.
 */

import { createHash } from "node:crypto";
import {
	canonicalJson,
	canonicalMcpToolDefinition,
	type McpToolDefinition,
	type McpToolPin,
	type McpToolPinEvent,
	type McpToolPinRef,
	mcpToolChangeCounts,
	mcpToolChanges,
	type TurnMcpToolPin,
} from "@gateweave/agents-model";
import { and, eq } from "drizzle-orm";
import { assets, mcpToolPins, mcpToolPolicy } from "./db/schema";
import { getAssetVersion } from "./queries";
import type { Db } from "./state";

const ROW = 1;

/** The SHA-256 digest of a canonical definition, as registry and runtime compute it. */
export function mcpToolDigest(tool: McpToolDefinition): string {
	return createHash("sha256").update(canonicalMcpToolDefinition(tool)).digest("hex");
}

/** The compact pins a turn enforces. */
export function mcpToolPinRefs(tools: readonly McpToolDefinition[]): McpToolPinRef[] {
	return tools.map((tool) => ({ name: tool.name, digest: mcpToolDigest(tool) }));
}

/** The digest of a whole observed list, which accepting a shown difference is checked against. */
export function mcpToolDefinitionsDigest(tools: readonly McpToolDefinition[]): string {
	return createHash("sha256").update(canonicalJson(tools)).digest("hex");
}

function pinOf(row: typeof mcpToolPins.$inferSelect): McpToolPin {
	return {
		version: row.version,
		tools: row.tools,
		acceptedAt: row.acceptedAt,
		acceptedBy: row.acceptedBy,
		pending:
			row.pendingTools === null || row.pendingAt === null
				? null
				: { tools: row.pendingTools, checkedAt: row.pendingAt },
	};
}

function pinRow(db: Db, assetId: string, version: number) {
	return db
		.select()
		.from(mcpToolPins)
		.where(and(eq(mcpToolPins.assetId, assetId), eq(mcpToolPins.version, version)))
		.get();
}

/** Every pin of a server, by version, as the MCP page shows them. */
export function listMcpToolPins(db: Db, assetId: string): McpToolPin[] {
	return db
		.select()
		.from(mcpToolPins)
		.where(eq(mcpToolPins.assetId, assetId))
		.all()
		.map(pinOf)
		.sort((a, b) => a.version - b.version);
}

/** The pin of one server version for a turn; null tools before the first successful observation. */
export function turnMcpToolPin(db: Db, assetId: string, version: number): TurnMcpToolPin {
	const row = pinRow(db, assetId, version);
	return {
		assetId,
		version,
		tools: row ? mcpToolPinRefs(row.tools) : null,
	};
}

/** The workspace policy; no row is the safe default of waiting for an owner or admin. */
export function getMcpToolPolicy(db: Db) {
	const row = db.select().from(mcpToolPolicy).where(eq(mcpToolPolicy.id, ROW)).get();
	return row
		? { autoAccept: row.autoAccept, setBy: row.setBy, setAt: row.setAt }
		: { autoAccept: false, setBy: "", setAt: 0 };
}

/** Saves the workspace policy. */
export function setMcpToolPolicy(db: Db, autoAccept: boolean, setBy: string, now: number) {
	const row = { id: ROW, autoAccept, setBy, setAt: now };
	db.insert(mcpToolPolicy)
		.values(row)
		.onConflictDoUpdate({ target: mcpToolPolicy.id, set: row })
		.run();
	return getMcpToolPolicy(db);
}

export interface McpToolObservationOutcome {
	pin: McpToolPin;
	refs: McpToolPinRef[];
	events: McpToolPinEvent[];
	state: "pinned" | "unchanged" | "held" | "autoAccepted";
}

/**
 * Reconciles one successful observation with the accepted pin. The first observation is the
 * baseline trusted by adding the server; later differences wait, unless the workspace says they
 * may be accepted automatically. An observation that matches the pin again clears a pending one.
 */
export function observeMcpToolDefinitions(
	db: Db,
	input: { assetId: string; version: number; tools: McpToolDefinition[] },
	now: number,
	actorId: string | null = null,
): McpToolObservationOutcome | null {
	const asset = db.select().from(assets).where(eq(assets.id, input.assetId)).get();
	if (!asset || asset.removedAt !== null || asset.kind !== "mcp-server") return null;
	if (!getAssetVersion(db, input.assetId, input.version)) return null;
	const events: McpToolPinEvent[] = [];
	const event = (
		action: McpToolPinEvent["action"],
		tools: number,
		changes: readonly ReturnType<typeof mcpToolChanges>[number][],
		actor: string | null = actorId,
	) => {
		const counts = mcpToolChangeCounts(changes);
		events.push({
			action,
			assetId: input.assetId,
			serverName: asset.name,
			version: input.version,
			actorId: actor,
			tools,
			...counts,
		});
	};
	const finish = (
		row: typeof mcpToolPins.$inferSelect,
		state: McpToolObservationOutcome["state"],
	) => ({
		pin: pinOf(row),
		refs: mcpToolPinRefs(row.tools),
		events,
		state,
	});

	const existing = pinRow(db, input.assetId, input.version);
	if (!existing) {
		const row = {
			assetId: input.assetId,
			version: input.version,
			tools: input.tools,
			acceptedAt: now,
			acceptedBy: actorId,
			pendingTools: null,
			pendingAt: null,
		};
		db.insert(mcpToolPins).values(row).run();
		event(
			"pinned",
			input.tools.length,
			input.tools.map((tool) => ({ kind: "added", name: tool.name, after: tool })),
		);
		return finish({ ...row }, "pinned");
	}

	const changes = mcpToolChanges(existing.tools, input.tools);
	if (changes.length === 0) {
		if (existing.pendingTools !== null) {
			db.update(mcpToolPins)
				.set({ pendingTools: null, pendingAt: null })
				.where(and(eq(mcpToolPins.assetId, input.assetId), eq(mcpToolPins.version, input.version)))
				.run();
			return finish({ ...existing, pendingTools: null, pendingAt: null }, "unchanged");
		}
		return finish(existing, "unchanged");
	}

	if (getMcpToolPolicy(db).autoAccept) {
		const set = {
			tools: input.tools,
			acceptedAt: now,
			acceptedBy: null,
			pendingTools: null,
			pendingAt: null,
		};
		db.update(mcpToolPins)
			.set(set)
			.where(and(eq(mcpToolPins.assetId, input.assetId), eq(mcpToolPins.version, input.version)))
			.run();
		event("autoAccepted", input.tools.length, changes, null);
		return finish({ ...existing, ...set }, "autoAccepted");
	}

	const pendingChanged =
		existing.pendingTools === null || mcpToolChanges(existing.pendingTools, input.tools).length > 0;
	if (pendingChanged) {
		db.update(mcpToolPins)
			.set({ pendingTools: input.tools, pendingAt: now })
			.where(and(eq(mcpToolPins.assetId, input.assetId), eq(mcpToolPins.version, input.version)))
			.run();
		event("held", input.tools.length, changes);
		return finish({ ...existing, pendingTools: input.tools, pendingAt: now }, "held");
	}
	return finish(existing, "held");
}

/** Accepts the waiting observation of one version. Null when there is none. */
export function acceptMcpToolPin(
	db: Db,
	assetId: string,
	version: number,
	pendingDigest: string,
	acceptedBy: string,
	now: number,
): { pin: McpToolPin; event: McpToolPinEvent } | null {
	const existing = pinRow(db, assetId, version);
	if (!existing?.pendingTools || existing.pendingAt === null) return null;
	if (mcpToolDefinitionsDigest(existing.pendingTools) !== pendingDigest) return null;
	const asset = db.select().from(assets).where(eq(assets.id, assetId)).get();
	if (!asset) return null;
	const changes = mcpToolChanges(existing.tools, existing.pendingTools);
	const set = {
		tools: existing.pendingTools,
		acceptedAt: now,
		acceptedBy,
		pendingTools: null,
		pendingAt: null,
	};
	db.update(mcpToolPins)
		.set(set)
		.where(and(eq(mcpToolPins.assetId, assetId), eq(mcpToolPins.version, version)))
		.run();
	const counts = mcpToolChangeCounts(changes);
	return {
		pin: pinOf({ ...existing, ...set }),
		event: {
			action: "accepted",
			assetId,
			serverName: asset.name,
			version,
			actorId: acceptedBy,
			tools: set.tools.length,
			...counts,
		},
	};
}

/** Carries a pin forward when a new server version still reaches the same server. */
export function copyMcpToolPin(
	db: Db,
	assetId: string,
	fromVersion: number,
	toVersion: number,
): void {
	const existing = pinRow(db, assetId, fromVersion);
	if (!existing || pinRow(db, assetId, toVersion)) return;
	db.insert(mcpToolPins)
		.values({
			assetId,
			version: toVersion,
			tools: existing.tools,
			acceptedAt: existing.acceptedAt,
			acceptedBy: existing.acceptedBy,
			pendingTools: existing.pendingTools,
			pendingAt: existing.pendingAt,
		})
		.run();
}
