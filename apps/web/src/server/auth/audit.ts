import { booleanLiteral, object, string, unknown } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import type { AuditRecord } from "../audit";

/**
 * Better Auth's changes to who belongs to a workspace, turned into events for its audit log
 * (`server/audit.ts`). Its organization hooks are told whom a change was done to, but not who did
 * it, so the events are made in the after hook, from the session and what the path answered.
 * What a change replaced, a role or a name, is read before it is made. The same as Track's.
 */

/** The paths whose changes the audit log records, and what each answers. */
const answers = {
	"/organization/invite-member": object({
		id: string(),
		email: string(),
		role: string(),
		organizationId: string(),
	}),
	"/organization/cancel-invitation": object({
		id: string(),
		email: string(),
		organizationId: string(),
	}),
	"/organization/accept-invitation": object({
		member: object({ userId: string(), organizationId: string(), role: string() }),
	}),
	"/organization/remove-member": object({
		member: object({ userId: string(), organizationId: string() }),
	}),
	"/organization/update-member-role": object({
		userId: string(),
		organizationId: string(),
		role: string(),
	}),
	"/organization/leave": object({ userId: string(), organizationId: string() }),
	"/organization/update": object({ id: string(), name: string(), slug: string() }),
};

/** A second invitation to the same address: the request says so. */
const resend = object({ resend: booleanLiteral(true) });

/** What `/organization/update` was asked to change, whatever it was changed to. */
const askedChange = object({
	data: object({ name: v.optional(unknown()), slug: v.optional(unknown()) }),
});

export type AuditedPath = keyof typeof answers;

export function isAuditedPath(path: string | undefined): path is AuditedPath {
	return path !== undefined && Object.hasOwn(answers, path);
}

/** What a change replaced, read before it was made. */
export interface Replaced {
	role?: string;
	name?: string;
	slug?: string;
}

export interface WorkspaceRecord {
	workspaceId: string;
	record: AuditRecord;
}

/**
 * The event for what an audited path did, from what it answered: null when it changed nothing,
 * as when it answered with an error.
 */
export function auditRecordOf(
	path: AuditedPath,
	answer: unknown,
	{ body, replaced }: { body?: unknown; replaced?: Replaced | undefined } = {},
): WorkspaceRecord | null {
	const made = (
		workspaceId: string,
		action: AuditRecord["action"],
		target: AuditRecord["target"],
		detail: Record<string, string | boolean> = {},
	): WorkspaceRecord => ({ workspaceId, record: { action, target, detail } });

	switch (path) {
		case "/organization/invite-member": {
			const invitation = v.safeParse(answers[path], answer);
			if (!invitation.success) return null;
			const { id, email, role, organizationId } = invitation.output;
			const resent = v.is(resend, body);
			return made(
				organizationId,
				"invitation.created",
				{ type: "invitation", id, label: email.toLowerCase() },
				{ role, ...(resent && { resent: true }) },
			);
		}
		case "/organization/cancel-invitation": {
			const invitation = v.safeParse(answers[path], answer);
			if (!invitation.success) return null;
			const { id, email, organizationId } = invitation.output;
			return made(organizationId, "invitation.canceled", {
				type: "invitation",
				id,
				label: email.toLowerCase(),
			});
		}
		case "/organization/accept-invitation": {
			const accepted = v.safeParse(answers[path], answer);
			if (!accepted.success) return null;
			const { userId, organizationId, role } = accepted.output.member;
			return made(organizationId, "member.joined", member(userId), { role });
		}
		case "/organization/remove-member": {
			const removed = v.safeParse(answers[path], answer);
			if (!removed.success) return null;
			const { userId, organizationId } = removed.output.member;
			return made(organizationId, "member.removed", member(userId));
		}
		case "/organization/update-member-role": {
			const updated = v.safeParse(answers[path], answer);
			if (!updated.success) return null;
			const { userId, organizationId, role } = updated.output;
			if (replaced?.role === role) return null;
			return made(organizationId, "member.roleChanged", member(userId), {
				...(replaced?.role && { from: replaced.role }),
				to: role,
			});
		}
		case "/organization/leave": {
			const left = v.safeParse(answers[path], answer);
			if (!left.success) return null;
			const { userId, organizationId } = left.output;
			return made(organizationId, "member.left", member(userId));
		}
		case "/organization/update": {
			const workspace = v.safeParse(answers[path], answer);
			if (!workspace.success) return null;
			const { id, name, slug } = workspace.output;
			// Only what the request asked to change, as what it replaced may not be known.
			const asked = v.safeParse(askedChange, body);
			const data = asked.success ? asked.output.data : {};
			const detail: Record<string, string> = {};
			if ("name" in data && replaced?.name !== name) {
				Object.assign(
					detail,
					{ name },
					replaced?.name !== undefined && { previousName: replaced.name },
				);
			}
			if ("slug" in data && replaced?.slug !== slug) {
				Object.assign(
					detail,
					{ slug },
					replaced?.slug !== undefined && { previousSlug: replaced.slug },
				);
			}
			if (Object.keys(detail).length === 0) return null;
			return made(id, "workspace.updated", { type: "workspace", id, label: name }, detail);
		}
	}
}

function member(userId: string): AuditRecord["target"] {
	return { type: "member", id: userId, label: null };
}
