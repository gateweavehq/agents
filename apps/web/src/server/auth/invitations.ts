import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";

// An invitation counts only while whoever sent it may still invite.

export const INVITER_GONE = {
	code: "INVITER_CANNOT_INVITE",
	message:
		"Whoever sent this invitation can no longer invite people to this workspace. Ask an admin for a new one.",
};

export const INVITER_NOT_OWNER = {
	code: INVITER_GONE.code,
	message:
		"Whoever sent this invitation can no longer invite an owner to this workspace. Ask an owner for a new one.",
};

const rolesOf = (role: string) => role.split(",").map((r) => r.trim());

/** Owners and admins invite. Better Auth stores roles as a comma-separated list. */
export function canInvite(role: string) {
	return rolesOf(role).some((r) => r === "owner" || r === "admin");
}

/** Whether a member with `role` may invite someone as `invited`: only an owner invites an owner. */
export function mayInviteAs(role: string, invited: string | null | undefined) {
	return (
		canInvite(role) &&
		(!rolesOf(invited ?? "").includes("owner") || rolesOf(role).includes("owner"))
	);
}

async function roleIn(db: Database, organizationId: string, userId: string) {
	const row = await db
		.select({ role: schema.member.role })
		.from(schema.member)
		.where(and(eq(schema.member.organizationId, organizationId), eq(schema.member.userId, userId)))
		.get();
	return row?.role;
}

export async function mayStillInvite(
	db: Database,
	organizationId: string,
	userId: string,
	invited?: string | null,
) {
	const role = await roleIn(db, organizationId, userId);
	return role !== undefined && mayInviteAs(role, invited);
}

/**
 * Ends the pending invitations this person sent here and may no longer send: all of them, or,
 * for an admin, the ones that invite an owner. With an address, only the ones to it.
 */
export async function endInvitationsOf(
	db: Database,
	organizationId: string,
	inviterId: string,
	email?: string,
) {
	const role = await roleIn(db, organizationId, inviterId);
	if (role !== undefined && mayInviteAs(role, "owner")) return;
	const asOwner = sql`',' || replace(${schema.invitation.role}, ' ', '') || ',' LIKE '%,owner,%'`;
	await db
		.update(schema.invitation)
		.set({ status: "canceled" })
		.where(
			and(
				eq(schema.invitation.organizationId, organizationId),
				eq(schema.invitation.inviterId, inviterId),
				eq(schema.invitation.status, "pending"),
				role !== undefined && canInvite(role) ? asOwner : undefined,
				email === undefined ? undefined : eq(sql`lower(${schema.invitation.email})`, email),
			),
		);
}

/** Ends an older invitation to this address that no longer counts, so a new one can be made. */
export async function endUncountedInvitations(db: Database, organizationId: string, email: string) {
	const pending = await db
		.select({ inviterId: schema.invitation.inviterId })
		.from(schema.invitation)
		.where(
			and(
				eq(schema.invitation.organizationId, organizationId),
				eq(schema.invitation.status, "pending"),
				eq(sql`lower(${schema.invitation.email})`, email),
			),
		);
	for (const { inviterId } of pending) {
		await endInvitationsOf(db, organizationId, inviterId, email);
	}
}
