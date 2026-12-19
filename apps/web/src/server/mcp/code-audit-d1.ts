import { db } from "../auth";
import { schema } from "../db";
import { consumeStrictly, spendStrictly } from "../rate-limit";
import type { CodeAuditDeps } from "./code-audit";
import { codeLimits } from "./code-limits";

/** The deployment's limits and audit table, for `observeCodeRead`. */
export function codeAuditDeps(): CodeAuditDeps {
	return {
		limits: codeLimits(consumeStrictly, spendStrictly),
		write: async (row) => {
			await db.insert(schema.codeMcpAudit).values(row).run();
		},
	};
}
