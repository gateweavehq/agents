/**
 * Reading a workspace's code for someone with no GitHub access of their own (AGT-324). Every call
 * runs the whole check again, in this order, and each refusal of access has the same words
 * whether the repository exists or not:
 *
 * 1. the person is a member of the workspace (D1);
 * 2. the repository is a GitHub repository the workspace's installation still reaches, opened
 *    for MCP, and the member has a grant of their own on it (the registry, `codeAccess`);
 * 3. whoever opened it is still an owner or admin of the workspace;
 * 4. a token of the installation for that one repository, read-only, with no fallback to the
 *    installation's own token: if GitHub will not mint it, the call fails.
 *
 * A member's subject is their membership row's id, so one who leaves and comes back is a new
 * member with no grants.
 */
import {
	type FileRead,
	fileAt,
	GitHubError,
	readPathProblem,
	resolveRef,
} from "@gateweave/agents-github";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../auth";
import { hasConsent } from "../auth/grants";
import { MCP_CODE_SCOPE, MCP_SCOPE } from "../auth/scopes";
import { schema } from "../db";
import { github } from "../github/config";
import { registryFor } from "../registry";
import { toRole } from "../workspaces";
import {
	CODE_ANSWER_BYTES,
	type CodeAuditDeps,
	type CodeReader,
	observeCodeRead,
} from "./code-audit";
import { codeAuditDeps } from "./code-audit-d1";
import { type CodeAccess, linesOf, type ReadFileInput, UNTRUSTED_SOURCE } from "./code-tools";

interface CodeMembership {
	memberId: string;
	workspaceId: string;
	slug: string;
	jurisdiction: string | null;
}

async function membershipsOf(userId: string, slug?: string): Promise<CodeMembership[]> {
	const where = eq(schema.member.userId, userId);
	return db
		.select({
			memberId: schema.member.id,
			workspaceId: schema.organization.id,
			slug: schema.organization.slug,
			jurisdiction: schema.workspaceLocation.jurisdiction,
		})
		.from(schema.member)
		.innerJoin(schema.organization, eq(schema.member.organizationId, schema.organization.id))
		.leftJoin(
			schema.workspaceLocation,
			eq(schema.workspaceLocation.workspaceId, schema.member.organizationId),
		)
		.where(slug === undefined ? where : and(where, eq(schema.organization.slug, slug)))
		.orderBy(schema.organization.slug)
		.all();
}

/**
 * The user ids among `userIds` that are still an owner or admin of the workspace. Matched through
 * `json_each`, since D1 binds at most 100 parameters to a query, and on whole role entries, since
 * Better Auth keeps several roles as a list such as `owner,admin`.
 */
async function authoritiesIn(workspaceId: string, userIds: string[]): Promise<Set<string>> {
	if (userIds.length === 0) return new Set();
	const rows = await db
		.select({ userId: schema.member.userId, role: schema.member.role })
		.from(schema.member)
		.where(
			and(
				eq(schema.member.organizationId, workspaceId),
				sql`${schema.member.userId} in (select value from json_each(${JSON.stringify([...new Set(userIds)])}))`,
			),
		)
		.all();
	return new Set(
		rows.filter((row) => toRole(row.role ?? "member") !== "member").map((row) => row.userId),
	);
}

const subjectOf = (membership: CodeMembership) => `member:${membership.memberId}`;
const registryOf = (membership: CodeMembership) =>
	registryFor({ workspaceId: membership.workspaceId, jurisdiction: membership.jurisdiction });

/** The repository named `owner/name` that this member may read, with whoever opened it still able to. */
async function readable(membership: CodeMembership, repository: string) {
	const registry = registryOf(membership);
	const listed = await registry.codeRepositories(subjectOf(membership));
	const found = listed.find(
		(entry) => `${entry.owner}/${entry.name}`.toLowerCase() === repository.toLowerCase(),
	);
	if (!found) return null;
	// Asked by id too, as every read will be, so the answer is about this repository alone.
	const access = await registry.codeAccess(found.repositoryId, subjectOf(membership));
	if (!access) return null;
	const authority = await authoritiesIn(membership.workspaceId, [access.openedBy]);
	return authority.has(access.openedBy) ? access : null;
}

/** Whether this membership row is still the person's, in that workspace. */
async function stillMember(userId: string, membership: CodeMembership): Promise<boolean> {
	const row = await db
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(
			and(
				eq(schema.member.id, membership.memberId),
				eq(schema.member.userId, userId),
				eq(schema.member.organizationId, membership.workspaceId),
			),
		)
		.get();
	return row !== undefined;
}

/**
 * Asked last, just before an answer leaves: is everything a read stood on still so? The exact
 * approval the token names, the very membership row the read began with, the same repository
 * (same GitHub id and installation) under the same grant, and its opener still an owner or
 * admin. Anything that changed while GitHub answered ends the read here.
 */
async function stillReadable(
	reader: { userId: string; clientId: string; consentId: string },
	membership: CodeMembership,
	access: {
		repositoryId: string;
		externalId: string;
		installationId: string;
		grantId: string;
		openedBy: string;
	},
): Promise<boolean> {
	const [consented, member, now] = await Promise.all([
		hasConsent(db, reader.userId, reader.consentId, [MCP_SCOPE, MCP_CODE_SCOPE], reader.clientId),
		stillMember(reader.userId, membership),
		registryOf(membership).codeAccess(access.repositoryId, subjectOf(membership)),
	]);
	if (!consented || !member || !now) return false;
	if (
		now.repositoryId !== access.repositoryId ||
		now.externalId !== access.externalId ||
		now.installationId !== access.installationId ||
		now.grantId !== access.grantId ||
		now.openedBy !== access.openedBy
	) {
		return false;
	}
	return (await authoritiesIn(membership.workspaceId, [now.openedBy])).has(now.openedBy);
}

function answer(value: unknown): CallToolResult {
	return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function fileAnswer(
	repository: string,
	ref: string,
	commit: string,
	read: FileRead,
	input: ReadFileInput,
): { result: CallToolResult; bytes: number } {
	switch (read.status) {
		case "text": {
			const part = linesOf(read.text, input.startLine, input.endLine);
			if (part.tooLong) {
				// Refused whole rather than sent in part: nothing of the line is dropped unseen.
				return {
					result: {
						...answer({
							repository,
							ref,
							sha: commit,
							path: read.path,
							line_too_long: {
								line: part.tooLong.line,
								bytes: part.tooLong.bytes,
								limit: CODE_ANSWER_BYTES,
							},
							total_lines: part.totalLines,
							next_start_line: part.nextLine,
						}),
						isError: true,
					},
					bytes: 0,
				};
			}
			return {
				result: answer({
					repository,
					ref,
					sha: commit,
					path: read.path,
					size: read.size,
					start_line: part.startLine,
					end_line: part.endLine,
					total_lines: part.totalLines,
					next_start_line: part.nextLine,
					content: { untrusted: true, source: UNTRUSTED_SOURCE, text: part.text },
				}),
				bytes: new TextEncoder().encode(part.text).length,
			};
		}
		case "binary":
			return {
				result: answer({
					repository,
					ref,
					sha: commit,
					path: read.path,
					size: read.size,
					binary: true,
				}),
				bytes: 0,
			};
		case "too_large":
			return {
				result: {
					...answer({
						repository,
						ref,
						sha: commit,
						path: read.path,
						size: read.size,
						too_large: true,
					}),
					isError: true,
				},
				bytes: 0,
			};
		case "not_a_file":
			return {
				result: {
					...answer({ repository, ref, sha: commit, not_a_file: true }),
					isError: true,
				},
				bytes: 0,
			};
		case "path_too_deep":
			return {
				result: {
					...answer({ repository, ref, sha: commit, path_too_deep: { limit: read.limit } }),
					isError: true,
				},
				bytes: 0,
			};
		case "missing":
			return {
				result: { ...answer({ repository, ref, sha: commit, missing: true }), isError: true },
				bytes: 0,
			};
	}
}

/** What the code tools may do for `userId`, signed in through the OAuth client `clientId`. */
export function codeAccessFor(
	userId: string,
	clientId: string,
	consentId: string,
	deps: CodeAuditDeps = codeAuditDeps(),
): CodeAccess {
	const readerFor = (workspaceId: string | null): CodeReader => ({
		userId,
		clientId,
		consentId,
		workspaceId,
	});
	return {
		async repositories(workspace) {
			const memberships = await membershipsOf(userId, workspace);
			const only = workspace === undefined ? null : (memberships[0]?.workspaceId ?? null);
			return observeCodeRead(deps, readerFor(only), "list_code_repositories", async () => {
				const listed = await Promise.all(
					memberships.map(async (membership) => {
						const entries = await registryOf(membership).codeRepositories(subjectOf(membership));
						// Filtered last, as a read is: the row still theirs, each opener still able to.
						const [member, authority] = await Promise.all([
							stillMember(userId, membership),
							authoritiesIn(membership.workspaceId, [
								...new Set(entries.map((entry) => entry.openedBy)),
							]),
						]);
						if (!member) return [];
						return entries
							.filter((entry) => authority.has(entry.openedBy))
							.map((entry) => ({
								workspace: membership.slug,
								repository: `${entry.owner}/${entry.name}`,
								default_branch: entry.defaultBranch,
							}));
					}),
				);
				// The approval the token names, asked last: without it nothing is listed.
				if (!(await hasConsent(db, userId, consentId, [MCP_SCOPE, MCP_CODE_SCOPE], clientId))) {
					return { kind: "refused", refusal: "access" };
				}
				return {
					kind: "read",
					result: answer({ repositories: listed.flat() }),
					record: { repositoryId: null },
				};
			});
		},

		async readFile(input) {
			const [membership] = await membershipsOf(userId, input.workspace);
			return observeCodeRead(
				deps,
				readerFor(membership?.workspaceId ?? null),
				"read_file",
				async (gate) => {
					if (readPathProblem(input.path) !== null) {
						return { kind: "refused", refusal: "input" };
					}
					if (!membership) return { kind: "refused", refusal: "access" };
					const access = await readable(membership, input.repository);
					if (!access) return { kind: "refused", refusal: "access" };
					const record = { repositoryId: access.repositoryId };
					if (!(await gate(access.repositoryId))) {
						return { kind: "refused", refusal: "limit", record };
					}
					const app = github()?.app;
					if (!app) return { kind: "error", record };
					const name = { owner: access.owner, name: access.name };
					try {
						const token = await app.repositoryToken(access.installationId, access.externalId, {
							contents: "read",
						});
						const commit = await resolveRef(token, name, input.ref);
						if (commit === null) {
							return {
								kind: "read",
								result: {
									...answer({ repository: input.repository, ref: input.ref, unknown_ref: true }),
									isError: true,
								},
								record,
							};
						}
						// A continuation is pinned: the branch may not have moved since its first part.
						if (input.expectedCommit !== undefined && input.expectedCommit !== commit) {
							return {
								kind: "read",
								result: {
									...answer({
										repository: input.repository,
										ref: input.ref,
										sha: commit,
										expected_commit: input.expectedCommit,
										commit_changed: true,
									}),
									isError: true,
								},
								record: { ...record, headSha: commit },
							};
						}
						const read = await fileAt(token, name, commit, input.path);
						// Asked again before answering: whatever changed while GitHub answered ends here.
						if (!(await stillReadable({ userId, clientId, consentId }, membership, access))) {
							return { kind: "refused", refusal: "access", record };
						}
						const repository = `${access.owner}/${access.name}`;
						const { result, bytes } = fileAnswer(repository, input.ref, commit, read, input);
						return { kind: "read", result, record: { ...record, headSha: commit, bytes } };
					} catch (error) {
						const status = error instanceof GitHubError ? error.status : null;
						return { kind: "error", record: { ...record, status } };
					}
				},
			);
		},
	};
}
