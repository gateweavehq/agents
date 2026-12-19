import { db } from "../auth";
import { schema } from "../db";
import { allowCodeMcpCall } from "../rate-limit";
import type { CodeAuditDeps } from "./code-audit";

/** The deployment's allowances and audit table, for `observeCodeRead`. */
export function codeAuditDeps(): CodeAuditDeps {
	return {
		allow: (reader) => allowCodeMcpCall(reader.clientId, reader.userId, null),
		allowRepository: (reader, repositoryId) =>
			reader.workspaceId
				? allowCodeMcpCall(reader.clientId, reader.userId, {
						workspaceId: reader.workspaceId,
						repositoryId,
					})
				: Promise.resolve(false),
		write: async (row) => {
			await db.insert(schema.codeMcpAudit).values(row).run();
		},
	};
}
