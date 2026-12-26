/**
 * Who may read a repository's code over MCP (AGT-324). Membership is never enough: someone with
 * sharing authority opens the repository, then an owner or admin names each member or agent that
 * may read it. The app checks who may do either, as it does for checks (`checks.ts`); this holds
 * what they decided, and forgets it whenever the connection stops reaching the repository, so a
 * repository that comes back starts closed, with no readers.
 */

import { matching, pipe, string } from "@gateweave/agents-model/schema";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import * as v from "valibot";
import { agents, codeReaders, repositories } from "./db/schema";
import type { Db } from "./state";

/**
 * A member or an agent of the workspace, as `member:<id>` or `agent:<id>`. An agent subject is
 * this registry's agent of that id, never another principal: its grants end when the agent is
 * removed, scanned away or its repository goes, because a restored agent keeps its id.
 */
export const codeReaderSubject = pipe(
	string(),
	matching(/^(member|agent):[A-Za-z0-9_-]{1,100}$/),
	v.brand("CodeReaderSubject"),
);
export type CodeReaderSubject = v.InferOutput<typeof codeReaderSubject>;

/** What a reader may reach: enough to mint a token for this repository alone and name it. */
export interface CodeAccess {
	repositoryId: string;
	/** GitHub's id for the repository, for a token that reaches it and nothing else. */
	externalId: string;
	/** The installation reaching it now, which is also the one it was opened under. */
	installationId: string;
	owner: string;
	name: string;
	defaultBranch: string;
	/** Changes with every grant, so a cursor or snapshot made under an earlier one is refused. */
	grantId: string;
	/** Who opened the repository, whose authority the app checks again on every read. */
	openedBy: string;
}

/** Whether a repository's code is open, for the page where it is opened and readers named. */
export interface CodeReading {
	/** The installation that reaches it, whose linker has the authority to open it. */
	installationId: string;
	openedAt: number | null;
	openedBy: string | null;
}

export interface CodeReader {
	subject: CodeReaderSubject;
	grantedBy: string;
	grantedAt: number;
}

/** Limits a query to GitHub repositories the connection still reaches. */
const reachable = (repositoryId: string) =>
	and(
		eq(repositories.id, repositoryId),
		eq(repositories.provider, "github"),
		isNotNull(repositories.installationId),
		isNull(repositories.removedAt),
	);

const AGENT_PREFIX = "agent:";

/** True for a member subject, which the app vouches for, or an agent the registry still runs. */
function knownSubject(db: Db, subject: CodeReaderSubject): boolean {
	if (!subject.startsWith(AGENT_PREFIX)) return true;
	const agent = db
		.select({ repositoryId: agents.repositoryId, repositoryRemovedAt: repositories.removedAt })
		.from(agents)
		.leftJoin(repositories, eq(repositories.id, agents.repositoryId))
		.where(and(eq(agents.id, subject.slice(AGENT_PREFIX.length)), isNull(agents.removedAt)))
		.get();
	if (!agent) return false;
	return agent.repositoryId === null || agent.repositoryRemovedAt === null;
}

/**
 * The refusal when a repository is reached through another installation than the one whose
 * sharing authority the app checked: inventory moved it in between, so the app must check again.
 */
export const CODE_INSTALLATION_CHANGED =
	"This repository's GitHub installation changed. Reload the page and try again.";

/** Refuses a write the app authorized for another installation than the one reaching it now. */
function requireInstallation(found: { installationId: string | null }, expected: string): void {
	if (found.installationId !== expected) throw new Error(CODE_INSTALLATION_CHANGED);
}

/**
 * Opens a repository's code to the readers that will be named. Null when the workspace has no
 * such GitHub repository. Opening an open repository again keeps who opened it first. Throws
 * `CODE_INSTALLATION_CHANGED` when `installationId`, the one whose authority the app checked, no
 * longer reaches it.
 */
export function openCodeReading(
	db: Db,
	repositoryId: string,
	installationId: string,
	by: string,
	now: number,
): { repository: string } | null {
	const found = db
		.select({
			owner: repositories.owner,
			name: repositories.name,
			installationId: repositories.installationId,
			openedAt: repositories.codeReadableAt,
		})
		.from(repositories)
		.where(reachable(repositoryId))
		.get();
	if (!found) return null;
	requireInstallation(found, installationId);
	if (found.openedAt === null) {
		db.update(repositories)
			.set({
				codeReadableAt: now,
				codeReadableBy: by,
				codeReadableInstallation: installationId,
				updatedAt: now,
			})
			.where(eq(repositories.id, repositoryId))
			.run();
	}
	return { repository: `${found.owner}/${found.name}` };
}

/** Whether a GitHub repository the connection reaches is open, and by whom. Null otherwise. */
export function codeReadingOf(db: Db, repositoryId: string): CodeReading | null {
	const found = db
		.select({
			installationId: repositories.installationId,
			openedAt: repositories.codeReadableAt,
			openedBy: repositories.codeReadableBy,
		})
		.from(repositories)
		.where(reachable(repositoryId))
		.get();
	if (!found?.installationId) return null;
	return {
		installationId: found.installationId,
		openedAt: found.openedAt,
		openedBy: found.openedBy,
	};
}

/** Closes a repository's code and forgets every reader of it. False when it was not open. */
export function closeCodeReading(db: Db, repositoryId: string, now: number): boolean {
	const closed = db
		.update(repositories)
		.set({
			codeReadableAt: null,
			codeReadableBy: null,
			codeReadableInstallation: null,
			updatedAt: now,
		})
		.where(and(eq(repositories.id, repositoryId), isNotNull(repositories.codeReadableAt)))
		.returning({ id: repositories.id })
		.get();
	db.delete(codeReaders).where(eq(codeReaders.repositoryId, repositoryId)).run();
	return closed !== undefined;
}

/**
 * Lets a member or agent read an open repository's code. Granting someone who already reads it
 * changes nothing, so the cursors they hold stay good; granting again after a revocation makes a
 * new grant. Null when the repository is not open or not reached. Throws
 * `CODE_INSTALLATION_CHANGED` when `installationId`, the one whose authority the app checked, no
 * longer reaches it.
 */
export function grantCodeReader(
	db: Db,
	repositoryId: string,
	installationId: string,
	subject: CodeReaderSubject,
	by: string,
	now: number,
): { grantId: string } | null {
	const open = db
		.select({ installationId: repositories.installationId })
		.from(repositories)
		.where(and(reachable(repositoryId), isNotNull(repositories.codeReadableAt)))
		.get();
	if (!open) return null;
	requireInstallation(open, installationId);
	if (!knownSubject(db, subject)) return null;
	const held = db
		.select({ grantId: codeReaders.grantId })
		.from(codeReaders)
		.where(and(eq(codeReaders.repositoryId, repositoryId), eq(codeReaders.subject, subject)))
		.get();
	if (held) return held;
	const grantId = crypto.randomUUID();
	db.insert(codeReaders)
		.values({ repositoryId, subject, grantId, grantedBy: by, grantedAt: now })
		.run();
	return { grantId };
}

/** Takes one reader's grant on one repository away. False when they had none. */
export function revokeCodeReader(
	db: Db,
	repositoryId: string,
	subject: CodeReaderSubject,
): boolean {
	const gone = db
		.delete(codeReaders)
		.where(and(eq(codeReaders.repositoryId, repositoryId), eq(codeReaders.subject, subject)))
		.returning({ grantId: codeReaders.grantId })
		.get();
	return gone !== undefined;
}

/**
 * Forgets every grant of a member who left or an agent that was deleted, and nobody else's, so
 * one who comes back starts with none. Returns how many there were.
 */
export function forgetCodeReader(db: Db, subject: CodeReaderSubject): number {
	return db
		.delete(codeReaders)
		.where(eq(codeReaders.subject, subject))
		.returning({ grantId: codeReaders.grantId })
		.all().length;
}

/** Forgets every grant held by these agents, when they are removed or their repository goes. */
export function forgetAgentReaders(db: Db, agentIds: readonly string[]): void {
	// Durable Object SQLite binds at most 100 parameters to a statement.
	for (let start = 0; start < agentIds.length; start += 90) {
		const subjects = agentIds.slice(start, start + 90).map((id) => `${AGENT_PREFIX}${id}`);
		db.delete(codeReaders).where(inArray(codeReaders.subject, subjects)).run();
	}
}

/**
 * Closes these repositories and forgets their readers, when the connection stops reaching them,
 * and the grants their agents held elsewhere, since those agents come back with the same ids.
 */
export function forgetCodeAccess(db: Db, repositoryIds: readonly string[], now: number): void {
	// Durable Object SQLite binds at most 100 parameters to a statement.
	for (let start = 0; start < repositoryIds.length; start += 90) {
		const ids = repositoryIds.slice(start, start + 90);
		const defined = db
			.select({ id: agents.id })
			.from(agents)
			.where(inArray(agents.repositoryId, ids))
			.all();
		forgetAgentReaders(
			db,
			defined.map(({ id }) => id),
		);
		db.delete(codeReaders).where(inArray(codeReaders.repositoryId, ids)).run();
		db.update(repositories)
			.set({
				codeReadableAt: null,
				codeReadableBy: null,
				codeReadableInstallation: null,
				updatedAt: now,
			})
			.where(and(inArray(repositories.id, ids), isNotNull(repositories.codeReadableAt)))
			.run();
	}
}

/** The readers of a repository, oldest grant first, for the admins who manage them. */
export function codeReadersOf(db: Db, repositoryId: string): CodeReader[] {
	return db
		.select({
			subject: codeReaders.subject,
			grantedBy: codeReaders.grantedBy,
			grantedAt: codeReaders.grantedAt,
		})
		.from(codeReaders)
		.where(eq(codeReaders.repositoryId, repositoryId))
		.orderBy(codeReaders.grantedAt, codeReaders.subject)
		.all()
		.map((row) => ({ ...row, subject: row.subject as CodeReaderSubject }));
}

const accessColumns = {
	repositoryId: repositories.id,
	externalId: repositories.externalId,
	installationId: repositories.installationId,
	owner: repositories.owner,
	name: repositories.name,
	defaultBranch: repositories.defaultBranch,
	grantId: codeReaders.grantId,
	openedBy: repositories.codeReadableBy,
	openedUnder: repositories.codeReadableInstallation,
};

type AccessRow = { [K in keyof typeof accessColumns]: string | null };

function toAccess(row: AccessRow): CodeAccess | null {
	const { installationId, openedBy, openedUnder, grantId, ...rest } = row;
	if (installationId === null || openedBy === null || grantId === null) return null;
	// Reached through another installation than the one it was opened under: its opener's
	// authority was over that one, so nobody reads it until it is opened again.
	if (openedUnder !== installationId) return null;
	const { repositoryId, externalId, owner, name, defaultBranch } = rest;
	if (!repositoryId || !externalId || !owner || !name || !defaultBranch) return null;
	return {
		repositoryId,
		externalId,
		installationId,
		owner,
		name,
		defaultBranch,
		grantId,
		openedBy,
	};
}

/**
 * What a member or agent may read of one repository, or null: not a GitHub repository the
 * connection reaches, not open, opened under another installation, or no grant of theirs. The app asks before every page it reads
 * and again before it answers.
 */
export function codeAccess(
	db: Db,
	repositoryId: string,
	subject: CodeReaderSubject,
): CodeAccess | null {
	const row = db
		.select(accessColumns)
		.from(repositories)
		.innerJoin(
			codeReaders,
			and(eq(codeReaders.repositoryId, repositories.id), eq(codeReaders.subject, subject)),
		)
		.where(and(reachable(repositoryId), isNotNull(repositories.codeReadableAt)))
		.get();
	return row && knownSubject(db, subject) ? toAccess(row) : null;
}

/** Every repository a member or agent may read, by name, for discovery. */
export function codeRepositoriesOf(db: Db, subject: CodeReaderSubject): CodeAccess[] {
	return db
		.select(accessColumns)
		.from(codeReaders)
		.innerJoin(repositories, eq(repositories.id, codeReaders.repositoryId))
		.where(
			and(
				eq(codeReaders.subject, subject),
				eq(repositories.provider, "github"),
				isNotNull(repositories.installationId),
				isNull(repositories.removedAt),
				isNotNull(repositories.codeReadableAt),
			),
		)
		.orderBy(repositories.owner, repositories.name)
		.all()
		.flatMap((row) => (knownSubject(db, subject) ? (toAccess(row) ?? []) : []));
}
