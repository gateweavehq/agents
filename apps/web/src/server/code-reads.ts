/**
 * The audit rows of code read over MCP (AGT-324), as a repository's page lists them. The rows are
 * written by `mcp/code-audit-d1.ts` and pruned after thirty days; this only reads them. They hold
 * no path or content, and the list adds none.
 */
import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import type { CodeRead, CodeReadCursor, CodeReadsPage } from "#/lib/code-reads";
import { type Database, schema } from "./db";

export const CODE_READS_PAGE_SIZE = 50;

/**
 * One page of the reads of one repository in one workspace, the newest first. The next page starts
 * after the last row of this one, not at a count of rows, so a read arriving in between neither
 * repeats a row nor pushes one past the page.
 *
 * A reader is named while their account exists, also after they left the workspace.
 */
export async function readCodeReadsPage(
	db: Database,
	workspaceId: string,
	repositoryId: string,
	before?: CodeReadCursor,
): Promise<CodeReadsPage> {
	const audit = schema.codeMcpAudit;
	const rows = await db
		.select({
			id: audit.id,
			createdAt: audit.createdAt,
			reader: schema.user.name,
			// One query for the whole page, and no second row for a person with two memberships.
			member: sql<number>`exists (select 1 from ${schema.member} where ${schema.member.userId} = ${audit.userId} and ${schema.member.organizationId} = ${audit.workspaceId})`,
			client: schema.oauthClient.name,
			tool: audit.tool,
			pullRequest: audit.pullRequest,
			commit: audit.headSha,
			bytes: audit.bytes,
			outcome: audit.outcome,
			refusal: audit.refusal,
		})
		.from(audit)
		.leftJoin(schema.user, eq(schema.user.id, audit.userId))
		.leftJoin(schema.oauthClient, eq(schema.oauthClient.clientId, audit.clientId))
		.where(
			and(
				eq(audit.workspaceId, workspaceId),
				eq(audit.repositoryId, repositoryId),
				before &&
					or(
						lt(audit.createdAt, before.createdAt),
						and(eq(audit.createdAt, before.createdAt), lt(audit.id, before.id)),
					),
			),
		)
		.orderBy(desc(audit.createdAt), desc(audit.id))
		// One more than a page holds, to know whether there is an older one.
		.limit(CODE_READS_PAGE_SIZE + 1)
		.all();
	const reads = rows.slice(0, CODE_READS_PAGE_SIZE).map(
		(row): CodeRead => ({
			...row,
			member: Boolean(row.member),
			outcome: row.outcome as CodeRead["outcome"],
		}),
	);
	const last = reads.at(-1);
	return {
		reads,
		next:
			rows.length > CODE_READS_PAGE_SIZE && last
				? { createdAt: last.createdAt, id: last.id }
				: null,
	};
}
