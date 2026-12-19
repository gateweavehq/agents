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
	repositoryPathProblem,
	resolveRef,
} from "@gateweave/agents-github";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../auth";
import { schema } from "../db";
import { github } from "../github/config";
import { registryFor } from "../registry";
import { type CodeAuditDeps, type CodeReader, observeCodeRead } from "./code-audit";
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

/** The user ids among `userIds` that are still an owner or admin of the workspace. */
async function authoritiesIn(workspaceId: string, userIds: string[]): Promise<Set<string>> {
	if (userIds.length === 0) return new Set();
	const rows = await db
		.select({ userId: schema.member.userId })
		.from(schema.member)
		.where(
			and(
				eq(schema.member.organizationId, workspaceId),
				inArray(schema.member.userId, userIds),
				inArray(schema.member.role, ["owner", "admin"]),
			),
		)
		.all();
	return new Set(rows.map((row) => row.userId));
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
						const authority = await authoritiesIn(membership.workspaceId, [
							...new Set(entries.map((entry) => entry.openedBy)),
						]);
						return entries
							.filter((entry) => authority.has(entry.openedBy))
							.map((entry) => ({
								workspace: membership.slug,
								repository: `${entry.owner}/${entry.name}`,
								default_branch: entry.defaultBranch,
							}));
					}),
				);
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
					if (repositoryPathProblem(input.path) !== null) {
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
						const read = await fileAt(token, name, commit, input.path);
						// Asked again before answering: a grant taken away while GitHub answered ends here.
						if (!(await readable(membership, input.repository))) {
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
