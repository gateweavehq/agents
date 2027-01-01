import { maxLength, minLength, object, pipe, string } from "@gateweave/agents-model/schema";
import { createServerFn } from "@tanstack/react-start";
import { workspaceSlug, zodShapedValidator } from "#/lib/validator";

export interface GitHubInstallationSummary {
	id: string;
	accountLogin: string;
	accountType: string;
}

/**
 * The workspace's GitHub connection: whether this server has a GitHub App at all, whether the
 * caller may change the connection, and the installations linked. Null for non-members.
 */
export const getGitHubSettings = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }) => {
		const { currentMember } = await import("#/server/access");
		const member = await currentMember(slug);
		if (!member) return null;
		const { github } = await import("#/server/github/config");
		const { listInstallations } = await import("#/server/github/installations");
		const { isAdmin } = await import("#/lib/roles");
		const installations = await listInstallations(member.membership.workspaceId);
		return {
			configured: github() !== null,
			canManage: isAdmin(member.membership.role),
			installations: installations.map(
				({ id, accountLogin, accountType }): GitHubInstallationSummary => ({
					id,
					accountLogin,
					accountType,
				}),
			),
		};
	});

/** What an admin sends to name an installation. */
export const githubDisconnectInput = object({
	slug: workspaceSlug,
	installationId: pipe(string(), minLength(1), maxLength(32)),
});

/** Reads an installation's repositories from GitHub again. Admins only. */
export const refreshGitHub = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(githubDisconnectInput))
	.handler(async ({ data }) => {
		const { currentMember } = await import("#/server/access");
		const { isAdmin } = await import("#/lib/roles");
		const member = await currentMember(data.slug);
		if (!member || !isAdmin(member.membership.role)) throw new Error("Only admins can do this");
		const { findInstallation, syncInstallation } = await import("#/server/github/installations");
		const installation = await findInstallation(data.installationId);
		if (installation?.workspaceId !== member.membership.workspaceId) {
			throw new Error("This workspace has no such installation");
		}
		try {
			await syncInstallation(installation);
		} catch (error) {
			console.error("github: the repositories were not read", error);
			throw new Error("GitHub could not be read. Try again in a few minutes.");
		}
	});

/** Unlinks an installation from the workspace and drops its repositories. Admins only. */
export const disconnectGitHub = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(githubDisconnectInput))
	.handler(async ({ data }) => {
		const { currentMember } = await import("#/server/access");
		const { isAdmin } = await import("#/lib/roles");
		const member = await currentMember(data.slug);
		if (!member || !isAdmin(member.membership.role)) throw new Error("Only admins can do this");
		const { findInstallation, unlinkInstallation } = await import("#/server/github/installations");
		const installation = await findInstallation(data.installationId);
		if (installation?.workspaceId !== member.membership.workspaceId) {
			throw new Error("This workspace has no such installation");
		}
		await unlinkInstallation(installation);
		const { auditFor } = await import("#/server/audit");
		await auditFor(member)({
			action: "github.disconnected",
			target: { type: "github", id: String(installation.id), label: installation.accountLogin },
		});
	});
