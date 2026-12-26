import {
	matching,
	maxLength,
	minLength,
	pipe,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import { createServerFn } from "@tanstack/react-start";
import type { AuditDetail } from "#/lib/audit-events";
import { zodShapedValidator } from "./validator";

/**
 * A repository's "Readable over MCP" switch and its code readers (AGT-324), on its page. Only
 * owners and admins see or change them. Opening a repository and naming a reader take sharing
 * authority: the person who connected the repository's GitHub installation, while still an owner
 * or admin (`server/code-readers.ts`). Closing it and removing a reader take any owner or admin,
 * since that only narrows who reads. Off in the demo.
 */

const id = pipe(string(), minLength(1), maxLength(64));
const subject = pipe(string(), matching(/^(member|agent):[A-Za-z0-9_-]{1,100}$/));
const target = { slug: pipe(string(), minLength(1)), repositoryId: id };
export const codeReaderTargetInput = strictObject(target);
export const codeReaderSubjectInput = strictObject({ ...target, subject });

export interface CodeReaderEntry {
	subject: string;
	kind: "member" | "agent";
	name: string;
	grantedAt: number;
}

export interface CodeReadingState {
	open: boolean;
	openedAt: number | null;
	/** The name of whoever opened it, as the deployment knows them now. */
	openedBy: string | null;
	/** Whether the person asking may open it and name readers. */
	mayShare: boolean;
	/** Whether this deployment offers the code tools at all (`CODE_MCP`). */
	offered: boolean;
	readers: CodeReaderEntry[];
	/** Members and agents who could be named, and are not yet. Empty while closed. */
	candidates: Omit<CodeReaderEntry, "grantedAt">[];
}

/** An owner or admin of the workspace, its registry and what records a change in its log. */
async function managerOf(slug: string) {
	const { demoEnabled, OFF_IN_DEMO } = await import("#/server/demo/mode");
	if (demoEnabled()) throw new Error(OFF_IN_DEMO);
	const { currentMember } = await import("#/server/access");
	const { isAdmin } = await import("#/lib/roles");
	const member = await currentMember(slug);
	if (!member || !isAdmin(member.membership.role)) throw new Error("Only admins can do this");
	const [{ registryFor }, { auditFor }, { db }] = await Promise.all([
		import("#/server/registry"),
		import("#/server/audit"),
		import("#/server/auth"),
	]);
	return {
		db,
		registry: registryFor(member.membership),
		audit: auditFor(member),
		userId: member.user.id,
		workspaceId: member.membership.workspaceId,
	};
}

type Manager = Awaited<ReturnType<typeof managerOf>>;

/** The repository's name and whether it can be read over MCP at all, or a refusal. */
async function repositoryOf(manager: Manager, repositoryId: string) {
	const [detail, reading] = await Promise.all([
		manager.registry.getRepository(repositoryId),
		manager.registry.codeReading(repositoryId),
	]);
	if (!detail || !reading) throw new Error("Repository not found");
	const { owner, name } = detail.repository;
	return { label: `${owner}/${name}`, reading };
}

async function requireSharingAuthority(manager: Manager, installationId: string) {
	const { hasSharingAuthority } = await import("#/server/code-readers");
	if (
		!(await hasSharingAuthority(manager.db, manager.workspaceId, manager.userId, installationId))
	) {
		throw new Error(
			"Only the person who connected this repository's GitHub installation, while an owner or admin, can open it or name readers",
		);
	}
}

/** Members of the workspace by membership row, with their user ids and names. */
async function membersOf(manager: Manager) {
	const [{ schema }, { eq }] = await Promise.all([import("#/server/db"), import("drizzle-orm")]);
	return manager.db
		.select({ id: schema.member.id, userId: schema.member.userId, name: schema.user.name })
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.where(eq(schema.member.organizationId, manager.workspaceId))
		.orderBy(schema.user.name)
		.all();
}

/**
 * The switch and the readers of one repository, for an owner or admin; null for anyone else, and
 * for a repository MCP can never read (not GitHub, or no installation reaches it). A reader whose
 * membership row is gone, as after leaving or deleting their account, is forgotten here.
 */
export const getCodeReading = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(codeReaderTargetInput))
	.handler(async ({ data }): Promise<CodeReadingState | null> => {
		// The demo, a member who is not an owner or admin, or no member at all: nothing to show.
		const manager = await managerOf(data.slug).catch(() => null);
		if (!manager) return null;
		const reading = await manager.registry.codeReading(data.repositoryId);
		if (!reading) return null;
		const [{ departedSubjects, hasSharingAuthority }, { env }] = await Promise.all([
			import("#/server/code-readers"),
			import("cloudflare:workers"),
		]);
		const [granted, members, agents, mayShare] = await Promise.all([
			manager.registry.codeReaders(data.repositoryId),
			membersOf(manager),
			manager.registry.listAgents(),
			hasSharingAuthority(manager.db, manager.workspaceId, manager.userId, reading.installationId),
		]);
		const departed = new Set(
			await departedSubjects(
				manager.db,
				manager.workspaceId,
				granted.map((reader) => reader.subject),
			),
		);
		await Promise.all([...departed].map((gone) => manager.registry.forgetCodeReader(gone)));

		const named = new Map<string, Omit<CodeReaderEntry, "grantedAt">>();
		for (const row of members) {
			named.set(`member:${row.id}`, {
				subject: `member:${row.id}`,
				kind: "member",
				name: row.name,
			});
		}
		for (const agent of agents) {
			named.set(`agent:${agent.id}`, {
				subject: `agent:${agent.id}`,
				kind: "agent",
				name: agent.name,
			});
		}
		const readers = granted.flatMap((reader): CodeReaderEntry[] => {
			if (departed.has(reader.subject)) return [];
			const entry = named.get(reader.subject);
			// An agent the registry no longer runs reads nothing; it is not listed either.
			return entry ? [{ ...entry, grantedAt: reader.grantedAt }] : [];
		});
		const current = new Set(readers.map((reader) => reader.subject));
		const open = reading.openedAt !== null;
		const opener = reading.openedBy
			? (members.find((row) => row.userId === reading.openedBy)?.name ?? null)
			: null;
		return {
			open,
			openedAt: reading.openedAt,
			openedBy: opener,
			mayShare,
			offered: env.CODE_MCP === "1",
			readers,
			candidates: open ? [...named.values()].filter((entry) => !current.has(entry.subject)) : [],
		};
	});

/** Opens the repository's code to the readers who will be named. Sharing authority only. */
export const openRepositoryCode = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(codeReaderTargetInput))
	.handler(async ({ data }): Promise<void> => {
		const manager = await managerOf(data.slug);
		const { label, reading } = await repositoryOf(manager, data.repositoryId);
		const { openWithAuthority } = await import("#/lib/code-reader-writes");
		const opened = await openWithAuthority({
			reading,
			authorize: (installationId) => requireSharingAuthority(manager, installationId),
			open: (installationId) =>
				manager.registry.openCodeReading(data.repositoryId, manager.userId, installationId),
		});
		if (!opened) return;
		await manager.audit({
			action: "repository.codeOpened",
			target: { type: "repository", id: data.repositoryId, label },
		});
	});

/** Closes the repository's code and forgets every reader. Any owner or admin. */
export const closeRepositoryCode = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(codeReaderTargetInput))
	.handler(async ({ data }): Promise<void> => {
		const manager = await managerOf(data.slug);
		const { label } = await repositoryOf(manager, data.repositoryId);
		const readers = await manager.registry.codeReaders(data.repositoryId);
		if (!(await manager.registry.closeCodeReading(data.repositoryId))) return;
		await manager.audit({
			action: "repository.codeClosed",
			target: { type: "repository", id: data.repositoryId, label },
			detail: { readers: readers.length },
		});
	});

/** What the log says of a reader: a member by their user id, an agent by its name. */
async function readerDetail(manager: Manager, reader: string): Promise<AuditDetail | null> {
	if (reader.startsWith("member:")) {
		const memberId = reader.slice("member:".length);
		const row = (await membersOf(manager)).find((entry) => entry.id === memberId);
		return row ? { reader: "member", member: row.userId } : null;
	}
	const agentId = reader.slice("agent:".length);
	const agent = (await manager.registry.listAgents()).find((entry) => entry.id === agentId);
	return agent ? { reader: "agent", agentName: agent.name } : null;
}

/**
 * Names a member of this workspace, or one of its agents, a reader of the open repository's code.
 * Sharing authority only.
 */
export const addCodeReader = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(codeReaderSubjectInput))
	.handler(async ({ data }): Promise<void> => {
		const manager = await managerOf(data.slug);
		const { label, reading } = await repositoryOf(manager, data.repositoryId);
		const [{ grantWithAuthority, NOT_A_READER }, { presentMembers }] = await Promise.all([
			import("#/lib/code-reader-writes"),
			import("#/server/code-readers"),
		]);
		// What `vouch` saw: the reader as the log names them, and whether they read it already.
		const seen: { detail: AuditDetail | null; held: boolean } = { detail: null, held: false };
		await grantWithAuthority({
			reading,
			subject: data.subject,
			authorize: (installationId) => requireSharingAuthority(manager, installationId),
			// A member is a membership row of this workspace; the registry vouches for agents.
			vouch: async () => {
				seen.detail = await readerDetail(manager, data.subject);
				if (!seen.detail) throw new Error(NOT_A_READER);
				const before = await manager.registry.codeReaders(data.repositoryId);
				seen.held = before.some((reader) => reader.subject === data.subject);
			},
			grant: (installationId) =>
				manager.registry.grantCodeReader(
					data.repositoryId,
					data.subject,
					manager.userId,
					installationId,
				),
			memberPresent: async (memberId) =>
				(await presentMembers(manager.db, manager.workspaceId, [memberId])).has(memberId),
			forget: (gone) => manager.registry.forgetCodeReader(gone),
		});
		const { detail, held } = seen;
		if (held || !detail) return;
		await manager.audit({
			action: "repository.codeReaderAdded",
			target: { type: "repository", id: data.repositoryId, label },
			detail,
		});
	});

/** Takes a reader's grant on this repository away. Any owner or admin. */
export const removeCodeReader = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(codeReaderSubjectInput))
	.handler(async ({ data }): Promise<void> => {
		const manager = await managerOf(data.slug);
		const { label } = await repositoryOf(manager, data.repositoryId);
		const detail = await readerDetail(manager, data.subject);
		if (!(await manager.registry.revokeCodeReader(data.repositoryId, data.subject))) return;
		await manager.audit({
			action: "repository.codeReaderRemoved",
			target: { type: "repository", id: data.repositoryId, label },
			detail: detail ?? { reader: data.subject.startsWith("agent:") ? "agent" : "member" },
		});
	});
