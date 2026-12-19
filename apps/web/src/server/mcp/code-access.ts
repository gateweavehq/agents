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
import { env } from "cloudflare:workers";
import {
	type FileRead,
	fileAt,
	type GitHubApp,
	GitHubError,
	type PullSnapshot,
	pullSnapshot,
	type RepositoryPermission,
	readPathProblem,
	resolveRef,
} from "@gateweave/agents-github";
import type { CodeAccess as RegistryCodeAccess } from "@gateweave/agents-registry";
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
	type CodeReadOutcome,
	type CodeReadRecord,
	observeCodeRead,
} from "./code-audit";
import { codeAuditDeps } from "./code-audit-d1";
import { type CodeTokenBinding, readCodeToken, signCodeToken } from "./code-token";
import {
	type CodeAccess,
	linesOf,
	packPatches,
	type ReadFileInput,
	UNTRUSTED_SOURCE,
} from "./code-tools";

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

/** What one checked call may use: the repository, a token for it alone, and a last check. */
interface Checked {
	membership: CodeMembership;
	access: RegistryCodeAccess;
	name: { owner: string; name: string };
	repository: string;
	token: string;
	record: CodeReadRecord;
}

/** The options a cursor binds, as a short digest: a long filter would not fit a token whole. */
async function optionsDigest(value: unknown): Promise<string> {
	const bytes = new TextEncoder().encode(JSON.stringify(value));
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function failed(value: unknown): CallToolResult {
	return { ...answer(value), isError: true };
}

const untrusted = (text: string) => ({ untrusted: true, source: UNTRUSTED_SOURCE, text });

/** What the code tools may do for `userId`, signed in through the OAuth client `clientId`. */
export function codeAccessFor(
	userId: string,
	clientId: string,
	consentId: string,
	deps: CodeAuditDeps = codeAuditDeps(),
	secret: string = env.BETTER_AUTH_SECRET,
	app: () => GitHubApp | undefined = () => github()?.app,
): CodeAccess {
	const readerFor = (workspaceId: string | null): CodeReader => ({
		userId,
		clientId,
		consentId,
		workspaceId,
	});

	/**
	 * Runs one call on one repository: the allowance, the membership, the reader's access, the
	 * repository's own allowance and a read-only token for it alone, in that order, then `read`.
	 * Anything GitHub throws becomes an error row with its status and nothing else.
	 */
	async function onRepository(
		tool: string,
		workspace: string,
		repository: string,
		permissions: Partial<Record<RepositoryPermission, "read">>,
		read: (checked: Checked) => Promise<CodeReadOutcome>,
		refuseFirst?: () => boolean,
	) {
		const [membership] = await membershipsOf(userId, workspace);
		return observeCodeRead(deps, readerFor(membership?.workspaceId ?? null), tool, async (gate) => {
			if (refuseFirst?.()) return { kind: "refused", refusal: "input" };
			if (!membership) return { kind: "refused", refusal: "access" };
			const access = await readable(membership, repository);
			if (!access) return { kind: "refused", refusal: "access" };
			const record: CodeReadRecord = { repositoryId: access.repositoryId };
			if (!(await gate(access.repositoryId))) return { kind: "refused", refusal: "limit", record };
			const client = app();
			if (!client) return { kind: "error", record };
			try {
				// No fallback: a call GitHub will not give this token to fails.
				const token = await client.repositoryToken(
					access.installationId,
					access.externalId,
					permissions,
				);
				const outcome = await read({
					membership,
					access,
					name: { owner: access.owner, name: access.name },
					repository: `${access.owner}/${access.name}`,
					token,
					record,
				});
				// Asked last, once, for every answer GitHub's replies shaped, an error's included: an
				// unknown ref, a moved head or a new base says something about a private repository.
				if (
					outcome.kind === "read" &&
					!(await stillReadable({ userId, clientId, consentId }, membership, access))
				) {
					return { kind: "refused", refusal: "access", record: outcome.record };
				}
				return outcome;
			} catch (error) {
				const status = error instanceof GitHubError ? error.status : null;
				return { kind: "error", record: { ...record, status } };
			}
		});
	}

	const bindingFor = (
		checked: Checked,
		aud: CodeTokenBinding["aud"],
		pull: { number: number; head: string; base: string },
		opts: string,
	): Omit<CodeTokenBinding, "at"> => ({
		aud,
		uid: userId,
		cid: clientId,
		cons: consentId,
		inst: checked.access.installationId,
		repo: checked.access.repositoryId,
		ext: checked.access.externalId,
		grant: checked.access.grantId,
		pr: pull.number,
		head: pull.head,
		base: pull.base,
		opts,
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

		readFile(input) {
			const either = (input.ref === undefined) !== (input.snapshot === undefined);
			return onRepository(
				"read_file",
				input.workspace,
				input.repository,
				{ contents: "read" },
				async (checked) => {
					let commit: string | null;
					let label: string;
					let pullRequest: number | null = null;
					if (input.snapshot !== undefined) {
						const {
							pr: _pr,
							head: _head,
							base: _base,
							...bound
						} = bindingFor(checked, "read_file", { number: 1, head: "", base: "" }, "");
						const snapshot = await readCodeToken(secret, input.snapshot, bound);
						if (!snapshot) {
							return {
								kind: "read",
								result: failed({ invalid_snapshot: true }),
								record: checked.record,
							};
						}
						commit = snapshot.head;
						label = `pull/${snapshot.pr}`;
						pullRequest = snapshot.pr;
					} else {
						label = input.ref ?? "";
						commit = await resolveRef(checked.token, checked.name, label);
					}
					if (commit === null) {
						return {
							kind: "read",
							result: failed({ repository: checked.repository, ref: label, unknown_ref: true }),
							record: checked.record,
						};
					}
					// A continuation is pinned: the branch may not have moved since its first part.
					if (input.expectedCommit !== undefined && input.expectedCommit !== commit) {
						return {
							kind: "read",
							result: failed({
								repository: checked.repository,
								ref: label,
								sha: commit,
								expected_commit: input.expectedCommit,
								commit_changed: true,
							}),
							record: { ...checked.record, headSha: commit },
						};
					}
					const read = await fileAt(checked.token, checked.name, commit, input.path);
					const { result, bytes } = fileAnswer(checked.repository, label, commit, read, input);
					return {
						kind: "read",
						result,
						record: { ...checked.record, headSha: commit, pullRequest, bytes },
					};
				},
				() =>
					!either ||
					readPathProblem(input.path) !== null ||
					// A snapshot is pinned already; a commit to expect goes with a ref alone.
					(input.snapshot !== undefined && input.expectedCommit !== undefined),
			);
		},

		readPullRequest(input) {
			return onRepository(
				"read_pull_request",
				input.workspace,
				input.repository,
				{ contents: "read", pull_requests: "read" },
				async (checked) => {
					const read = await pullSnapshot(checked.token, checked.name, input.number);
					const record = { ...checked.record, pullRequest: input.number };
					if (read.status === "missing") {
						return {
							kind: "read",
							result: failed({ number: input.number, missing: true }),
							record,
						};
					}
					if (read.status === "head_moved") {
						return {
							kind: "read",
							result: failed({ number: input.number, head_moved: true }),
							record,
						};
					}
					const pull = read.pull;
					const snapshot = await signCodeToken(secret, {
						...bindingFor(checked, "read_file", pull, ""),
						at: 0,
					});
					return {
						kind: "read",
						result: answer(pullAnswer(checked.repository, pull, snapshot)),
						record: { ...record, headSha: pull.head, baseSha: pull.base },
					};
				},
			);
		},

		readPullRequestDiff(input) {
			return onRepository(
				"read_pull_request_diff",
				input.workspace,
				input.repository,
				{ contents: "read", pull_requests: "read" },
				async (checked) => {
					const opts = await optionsDigest(input.paths ?? null);
					const record = {
						...checked.record,
						pullRequest: input.number,
						headSha: input.headSha,
						baseSha: input.baseSha,
					};
					const expected = bindingFor(
						checked,
						"read_pull_request_diff",
						{ number: input.number, head: input.headSha, base: input.baseSha },
						opts,
					);
					let start = 0;
					if (input.cursor !== undefined) {
						const bound = await readCodeToken(secret, input.cursor, expected);
						// Another approval, tool, pull request, commit or set of paths: not this cursor.
						if (!bound) return { kind: "read", result: failed({ invalid_cursor: true }), record };
						start = bound.at;
					}
					const read = await pullSnapshot(checked.token, checked.name, input.number);
					if (read.status === "missing") {
						return {
							kind: "read",
							result: failed({ number: input.number, missing: true }),
							record,
						};
					}
					if (read.status === "head_moved" || read.pull.head !== input.headSha) {
						return {
							kind: "read",
							result: failed({
								number: input.number,
								head_mismatch: true,
								...(read.status === "read" ? { head_sha: read.pull.head } : {}),
							}),
							record,
						};
					}
					const pull = read.pull;
					if (pull.base !== input.baseSha) {
						return {
							kind: "read",
							result: failed({
								number: input.number,
								base_moved: true,
								head_sha: pull.head,
								base_sha: pull.base,
							}),
							record,
						};
					}
					const wanted = input.paths ? new Set(input.paths) : null;
					const files = wanted ? pull.files.filter((file) => wanted.has(file.path)) : pull.files;
					const around = (files: unknown[], next: string | null) => ({
						repository: checked.repository,
						number: pull.number,
						head_sha: pull.head,
						base_sha: pull.base,
						merge_base_sha: pull.mergeBase,
						files,
						next_cursor: next,
						...(pull.filesComplete
							? {}
							: { incomplete: true, incomplete_reason: pull.incompleteReason }),
					});
					// The answer around the list, measured with the longest cursor it could carry.
					const longest = await signCodeToken(secret, { ...expected, at: files.length });
					const envelope = new TextEncoder().encode(JSON.stringify(around([], longest))).length;
					const part = packPatches(files, start, CODE_ANSWER_BYTES, envelope);
					const next =
						part.next === null ? null : await signCodeToken(secret, { ...expected, at: part.next });
					return {
						kind: "read",
						result: answer(around(part.files, next)),
						record: { ...record, bytes: part.bytes },
					};
				},
			);
		},
	};
}

/** A pull request's answer: its files listed, as many as fit, with no patches. */
function pullAnswer(repository: string, pull: PullSnapshot, snapshot: string) {
	const encoder = new TextEncoder();
	const files: unknown[] = [];
	let bytes = encoder.encode(pull.title).length + encoder.encode(pull.body).length;
	for (const file of pull.files) {
		const entry = {
			path: file.path,
			status: file.status,
			additions: file.additions,
			deletions: file.deletions,
			...(file.previousPath === undefined ? {} : { previous_path: file.previousPath }),
			has_patch: file.patch !== undefined,
		};
		bytes += encoder.encode(JSON.stringify(entry)).length;
		if (bytes > 96 * 1024) break;
		files.push(entry);
	}
	return {
		repository,
		number: pull.number,
		state: pull.state,
		draft: pull.draft,
		merged: pull.merged,
		head_sha: pull.head,
		base_sha: pull.base,
		merge_base_sha: pull.mergeBase,
		from_fork: pull.fromFork,
		title: untrusted(pull.title),
		body: untrusted(pull.body),
		changed_files: pull.changedFiles,
		files,
		files_listed: files.length,
		files_complete: pull.filesComplete && files.length === pull.files.length,
		...(pull.incompleteReason === undefined ? {} : { incomplete_reason: pull.incompleteReason }),
		snapshot,
	};
}
