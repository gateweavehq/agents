import { maxLength, minLength, object, pipe, string } from "@gateweave/agents-model/schema";
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { workspaceSlug, zodShapedValidator } from "#/lib/validator";
import { invitationLink } from "./invitation-link";
import type { MemberRole } from "./roles";

/** An invitation's id, as an invitation link carries it. */
export const invitationIdInput = pipe(string(), minLength(1), maxLength(128));

const ownConnectionsInput = object({
	slug: workspaceSlug,
	userId: pipe(string(), minLength(1), maxLength(128)),
});

/**
 * The invitation behind an invitation link, and who is signed in, if anyone. Works signed out,
 * so the page can say who invited whom before asking the recipient to sign in.
 */
export const previewInvitation = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(invitationIdInput))
	.handler(async ({ data: invitationId }) => {
		const { getAuth, db, emailEnabled } = await import("#/server/auth");
		const auth = getAuth();
		const { findPendingInvitation } = await import("#/server/workspaces");
		const [invitation, session] = await Promise.all([
			findPendingInvitation(db, invitationId),
			auth.api.getSession({ headers: getRequestHeaders() }),
		]);
		return {
			invitation,
			viewer: session
				? { email: session.user.email, emailVerified: session.user.emailVerified }
				: null,
			// Where the server can email, accepting requires a verified address (see auth config).
			verificationRequired: emailEnabled,
		};
	});

export interface WorkspaceMember {
	/** Better Auth's id for the membership, which its member endpoints take. */
	memberId: string;
	userId: string;
	name: string;
	email: string;
	image: string | null;
	role: MemberRole;
	joinedAt: number;
}

export interface PendingInvitation {
	id: string;
	email: string;
	role: MemberRole;
	expiresAt: number;
	/** The name of whoever sent it. */
	invitedBy: string;
}

/**
 * What a member connected with their own account or token, for the dialog that takes them out of
 * the workspace. For that person, and for owners and admins. Null for anyone else.
 */
export const getOwnConnections = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(ownConnectionsInput))
	.handler(async ({ data }) => {
		const { currentMember } = await import("#/server/access");
		const member = await currentMember(data.slug);
		if (!member) return null;
		const { workspaceId, role } = member.membership;
		if (data.userId !== member.user.id && role === "member") return null;
		const [{ db }, { registryFor }, { ownConnections }] = await Promise.all([
			import("#/server/auth"),
			import("#/server/registry"),
			import("#/server/auth/own-connections"),
		]);
		const registry = registryFor(member.membership);
		return ownConnections(
			db,
			{
				gitlabConnections: async () => registry.gitlabConnections(),
				listMcpServers: async () => registry.listMcpServers(),
			},
			workspaceId,
			data.userId,
		);
	});

/**
 * The members of the workspace with this slug, from D1, which owns membership. Pending
 * invitations come along only for those who can invite. Null if the caller is not a member.
 */
export const getWorkspaceMembers = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }) => {
		const { getAuth, db, emailEnabled } = await import("#/server/auth");
		const auth = getAuth();
		const { findMembership, toRole } = await import("#/server/workspaces");
		const headers = getRequestHeaders();
		const session = await auth.api.getSession({ headers });
		const membership = session && (await findMembership(db, slug, session.user.id));
		if (!membership) return null;

		const organizationId = membership.workspaceId;
		const { members } = await auth.api.listMembers({
			query: { organizationId, limit: 1000 },
			headers,
		});
		const canInvite = membership.role !== "member";
		const invitations = canInvite
			? await auth.api.listInvitations({ query: { organizationId }, headers })
			: [];
		const now = Date.now();

		return {
			emailEnabled,
			// Matches when the server emails an invitation (see sendInvitationEmail).
			inviteByEmail: canInvite && emailEnabled && session.user.emailVerified,
			members: members
				.map(
					(member): WorkspaceMember => ({
						memberId: member.id,
						userId: member.userId,
						name: member.user.name,
						email: member.user.email,
						image: member.user.image ?? null,
						role: toRole(member.role),
						joinedAt: new Date(member.createdAt).getTime(),
					}),
				)
				.sort((a, b) => a.name.localeCompare(b.name)),
			invitations: invitations
				.filter((invitation) => invitation.status === "pending")
				.map(
					(invitation): PendingInvitation => ({
						id: invitation.id,
						email: invitation.email,
						role: toRole(invitation.role ?? "member"),
						expiresAt: new Date(invitation.expiresAt).getTime(),
						invitedBy:
							members.find((member) => member.userId === invitation.inviterId)?.user.name ||
							"A former member",
					}),
				)
				.filter((invitation) => invitation.expiresAt > now)
				.sort((a, b) => a.email.localeCompare(b.email)),
		};
	});

/** The link that opens an invitation from this deployment. Share it with the person it is for. */
export function invitationUrl(invitationId: string): string {
	return invitationLink(window.location.origin, invitationId);
}

export const ROLE_LABELS: Record<MemberRole, string> = {
	owner: "Owner",
	admin: "Admin",
	member: "Member",
};
