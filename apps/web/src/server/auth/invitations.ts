import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";

// An invitation counts only while whoever sent it may still invite.

export const INVITER_GONE = {
	code: "INVITER_CANNOT_INVITE",
	message:
		"Whoever sent this invitation can no longer invite people to this workspace. Ask an admin for a new one.",
};

/** Owners and admins invite. Better Auth stores roles as a comma-separated list. */
export function canInvite(role: string) {
	return role.split(",").some((r) => r.trim() === "owner" || r.trim() === "admin");
}

export async function mayStillInvite(db: Database, organizationId: string, userId: string) {
	const row = await db
		.select({ role: schema.member.role })
		.from(schema.member)
		.where(and(eq(schema.member.organizationId, organizationId), eq(schema.member.userId, userId)))
		.get();
	return row !== undefined && canInvite(row.role);
}

/**
 * Ends the pending invitations this person sent here, unless they may still invite. With an
 * address, only the ones to it.
 */
export async function endInvitationsOf(
	db: Database,
	organizationId: string,
	inviterId: string,
	email?: string,
) {
	if (await mayStillInvite(db, organizationId, inviterId)) return;
	await db
		.update(schema.invitation)
		.set({ status: "canceled" })
		.where(
			and(
				eq(schema.invitation.organizationId, organizationId),
				eq(schema.invitation.inviterId, inviterId),
				eq(schema.invitation.status, "pending"),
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
