/**
 * Who may open a repository's code to MCP readers and name them (AGT-324), and forgetting the
 * grants of members who are gone. The registry holds what was decided (`code-readers.ts` there);
 * this decides who may decide it, from D1, where installations and memberships live.
 *
 * Sharing authority is the person who connected the repository's GitHub installation to the
 * workspace, while they are still an owner or admin of it. No one else opens a repository: not
 * another admin, and not the owner either. Taking access away (closing, removing a reader) is
 * open to every owner and admin, since it can only narrow who reads.
 */
import { and, eq, sql } from "drizzle-orm";
import { type Database, schema } from "./db";
import { findRegistry } from "./registry";
import { toRole } from "./workspaces";

/** A member's subject in the registry: their membership row, so one who rejoins starts over. */
export const memberSubject = (memberId: string) => `member:${memberId}`;

const MEMBER_PREFIX = "member:";

/**
 * Whether `userId` may open repositories this installation reaches in this workspace: they linked
 * the installation to it and are still an owner or admin. Read from one D1 query, so the link and
 * the role are seen together.
 */
export async function hasSharingAuthority(
	db: Database,
	workspaceId: string,
	userId: string,
	installationId: string,
): Promise<boolean> {
	const row = await db
		.select({ linkedBy: schema.githubInstallation.linkedBy, role: schema.member.role })
		.from(schema.githubInstallation)
		.innerJoin(
			schema.member,
			and(
				eq(schema.member.organizationId, schema.githubInstallation.workspaceId),
				eq(schema.member.userId, userId),
			),
		)
		.where(
			and(
				eq(schema.githubInstallation.id, installationId),
				eq(schema.githubInstallation.workspaceId, workspaceId),
			),
		)
		.get();
	return row !== undefined && row.linkedBy === userId && toRole(row.role) !== "member";
}

/**
 * The ids among `memberIds` that are still membership rows of this workspace. Matched through
 * `json_each`, since D1 binds at most 100 parameters to a query.
 */
export async function presentMembers(
	db: Database,
	workspaceId: string,
	memberIds: readonly string[],
): Promise<Set<string>> {
	if (memberIds.length === 0) return new Set();
	const rows = await db
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(
			and(
				eq(schema.member.organizationId, workspaceId),
				sql`${schema.member.id} in (select value from json_each(${JSON.stringify([...new Set(memberIds)])}))`,
			),
		)
		.all();
	return new Set(rows.map((row) => row.id));
}

/** The member subjects among `subjects` whose membership row is gone from the workspace. */
export async function departedSubjects(
	db: Database,
	workspaceId: string,
	subjects: readonly string[],
): Promise<string[]> {
	const members = subjects.filter((subject) => subject.startsWith(MEMBER_PREFIX));
	const present = await presentMembers(
		db,
		workspaceId,
		members.map((subject) => subject.slice(MEMBER_PREFIX.length)),
	);
	return members.filter((subject) => !present.has(subject.slice(MEMBER_PREFIX.length)));
}

/**
 * Forgets every code grant of a member who was removed or left, and nobody else's. Reads are
 * refused without it, since each one checks the membership row first; this is so a grant does
 * not outlive the person in the registry, or show on the repository page.
 */
export async function forgetDepartedMember(
	db: Database,
	workspaceId: string,
	memberId: string,
): Promise<void> {
	await (await findRegistry(db, workspaceId)).forgetCodeReader(memberSubject(memberId));
}
