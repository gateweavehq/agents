import { and, eq } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";

// What a person connected with their own account or token. It stays with the workspace when they
// leave, so the leave and remove dialogs name it.

export interface OwnConnections {
	/** GitLab connections recorded under their name or address. */
	gitlab: string[];
	/** MCP servers they signed in to. */
	mcp: string[];
	/** GitHub Apps they linked on a personal account. */
	github: string[];
}

export interface ConnectionSources {
	gitlabConnections(): Promise<{ account: string; baseUrl: string; createdBy: string }[]>;
	listMcpServers(): Promise<{ asset: { name: string }; oauth: { connectedBy: string } | null }[]>;
}

export async function ownConnections(
	db: Database,
	sources: ConnectionSources,
	workspaceId: string,
	userId: string,
): Promise<OwnConnections> {
	const [members, gitlab, mcp, github] = await Promise.all([
		db
			.select({ id: schema.user.id, name: schema.user.name, email: schema.user.email })
			.from(schema.member)
			.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
			.where(eq(schema.member.organizationId, workspaceId)),
		sources.gitlabConnections(),
		sources.listMcpServers(),
		db
			.select({ login: schema.githubInstallation.accountLogin })
			.from(schema.githubInstallation)
			.where(
				and(
					eq(schema.githubInstallation.workspaceId, workspaceId),
					eq(schema.githubInstallation.linkedBy, userId),
					eq(schema.githubInstallation.accountType, "User"),
				),
			),
	]);
	const person = members.find((member) => member.id === userId);
	// A GitLab connection keeps a name or address, not an id. A name two members share names nobody.
	const sharedName = members.some((member) => member.id !== userId && member.name === person?.name);
	const marks = new Set(
		person ? [person.email, ...(sharedName || !person.name ? [] : [person.name])] : [],
	);
	return {
		gitlab: gitlab
			.filter((connection) => marks.has(connection.createdBy))
			.map((connection) => `${connection.account} on ${new URL(connection.baseUrl).host}`),
		mcp: mcp
			.filter((server) => server.oauth?.connectedBy === userId)
			.map((server) => server.asset.name),
		github: github.map((installation) => installation.login),
	};
}
