import { WorkerEntrypoint } from "cloudflare:workers";
import { mappedRelease, readReleaseScope, releaseLinkSettings } from "@gateweave/agents-registry";
import { eq } from "drizzle-orm";
import { db } from "./auth";
import { schema } from "./db";
import { registryFor } from "./registry";

/** A named service binding is the access to this read, as for Backup. */
export class ReleaseLinks extends WorkerEntrypoint<Cloudflare.Env> {
	async acknowledged(workspaceId: string, releaseKey: string): Promise<boolean> {
		const settings = releaseLinkSettings(this.env, readReleaseScope(this.env.AGENTS_RELEASE_PILOT));
		if (!settings || !mappedRelease(settings, workspaceId, releaseKey)) return false;
		const workspace = await db
			.select({
				workspaceId: schema.organization.id,
				jurisdiction: schema.workspaceLocation.jurisdiction,
			})
			.from(schema.organization)
			.leftJoin(
				schema.workspaceLocation,
				eq(schema.workspaceLocation.workspaceId, schema.organization.id),
			)
			.where(eq(schema.organization.id, workspaceId))
			.get();
		return workspace
			? registryFor(workspace).releaseLinkAcknowledged(workspaceId, releaseKey)
			: false;
	}
}
