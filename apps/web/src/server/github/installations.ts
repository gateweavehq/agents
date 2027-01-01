import type { Installation } from "@gateweave/agents-github";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../auth";
import { schema } from "../db";
import { findRegistry } from "../registry";
import { github } from "./config";

export type LinkedInstallation = typeof schema.githubInstallation.$inferSelect;

/** Stands for one linking of the installation: relinking or unlinking it ends the token's meaning. */
export function connectionToken(
	installation: Pick<LinkedInstallation, "connectionNonce" | "createdAt">,
): string {
	return installation.connectionNonce ?? installation.createdAt.toISOString();
}

function sameConnection(a: LinkedInstallation | undefined, b: LinkedInstallation): boolean {
	return a?.workspaceId === b.workspaceId && connectionToken(a) === connectionToken(b);
}

export async function findInstallation(installationId: string) {
	return db
		.select()
		.from(schema.githubInstallation)
		.where(eq(schema.githubInstallation.id, installationId))
		.get();
}

/** Observes the member and this workspace's exact installation from one D1 snapshot. */
export async function findInstallationMember(
	workspaceId: string,
	userId: string,
	installationId: string,
) {
	return db
		.select({
			role: schema.member.role,
			connectionNonce: schema.githubInstallation.connectionNonce,
			createdAt: schema.githubInstallation.createdAt,
		})
		.from(schema.member)
		.leftJoin(
			schema.githubInstallation,
			and(
				eq(schema.githubInstallation.workspaceId, schema.member.organizationId),
				eq(schema.githubInstallation.id, installationId),
			),
		)
		.where(and(eq(schema.member.organizationId, workspaceId), eq(schema.member.userId, userId)))
		.get();
}

export async function listInstallations(workspaceId: string) {
	return db
		.select()
		.from(schema.githubInstallation)
		.where(eq(schema.githubInstallation.workspaceId, workspaceId))
		.orderBy(schema.githubInstallation.accountLogin)
		.all();
}

/** `relinked` when the workspace already had it, as when someone connects it again. */
export type LinkOutcome = "linked" | "relinked" | "taken";

/**
 * Links an installation to a workspace. One already linked to another workspace stays there:
 * moving it would empty that workspace's registry, so it has to be disconnected first.
 */
export async function linkInstallation(
	workspaceId: string,
	installation: Installation,
	userId: string,
): Promise<LinkOutcome> {
	const existing = await findInstallation(installation.id);
	if (existing && existing.workspaceId !== workspaceId) return "taken";
	const now = new Date();
	const fields = {
		accountLogin: installation.account.login,
		accountType: installation.account.type,
		updatedAt: now,
	};
	await db
		.insert(schema.githubInstallation)
		.values({
			id: installation.id,
			workspaceId,
			linkedBy: userId,
			connectionNonce: crypto.randomUUID(),
			createdAt: now,
			...fields,
		})
		.onConflictDoUpdate({ target: schema.githubInstallation.id, set: fields })
		.run();
	return existing ? "relinked" : "linked";
}

/** Brings the workspace's registry in line with the repositories GitHub says the app reaches. */
export async function syncInstallation(installation: LinkedInstallation): Promise<void> {
	const config = github();
	if (!config) return;
	const registry = await findRegistry(db, installation.workspaceId);
	const generation = await registry.reserveInstallationInventory(
		installation.id,
		connectionToken(installation),
	);
	if (!generation) return;
	const repositories = await config.app.repositories(installation.id);
	const current = await findInstallation(installation.id);
	if (!sameConnection(current, installation)) return;
	await registry.reconcileInstallation(
		installation.id,
		repositories,
		connectionToken(installation),
		generation,
	);
	await followAccountRename(config, installation);
}

/** An account renamed on GitHub keeps its installation, so the stored login is read again. */
async function followAccountRename(
	config: NonNullable<ReturnType<typeof github>>,
	linked: LinkedInstallation,
): Promise<void> {
	const { account } = await config.app.installation(linked.id);
	if (account.login === linked.accountLogin) return;
	await db
		.update(schema.githubInstallation)
		.set({ accountLogin: account.login, updatedAt: new Date() })
		.where(
			and(
				eq(schema.githubInstallation.id, linked.id),
				eq(schema.githubInstallation.workspaceId, linked.workspaceId),
			),
		)
		.run();
}

/** Forgets the installation and its repositories. On GitHub, the app stays installed. */
export async function unlinkInstallation(installation: LinkedInstallation): Promise<void> {
	const current = await findInstallation(installation.id);
	if (!sameConnection(current, installation)) return;
	await (await findRegistry(db, installation.workspaceId)).removeInstallation(
		installation.id,
		connectionToken(installation),
	);
	await db
		.delete(schema.githubInstallation)
		.where(
			and(
				eq(schema.githubInstallation.id, installation.id),
				eq(schema.githubInstallation.workspaceId, installation.workspaceId),
				installation.connectionNonce === null
					? isNull(schema.githubInstallation.connectionNonce)
					: eq(schema.githubInstallation.connectionNonce, installation.connectionNonce),
			),
		)
		.run();
}
