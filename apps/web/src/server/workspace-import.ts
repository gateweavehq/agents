/**
 * The check of a workspace export before it is imported (docs/workspace-export.md). The owner of
 * an empty workspace sends the file; it is read as it arrives, nothing is written or kept, and
 * the answer says what would come in. Behind the same setting as the export.
 */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
	WORKSPACE_IMPORT_LIMITS,
	WorkspaceImportCheck,
	type WorkspaceImportLimits,
	WorkspaceImportProblem,
} from "@gateweave/agents-model";
import { eq } from "drizzle-orm";
import { db, getAuth } from "./auth";
import { schema } from "./db";
import { appOrigin } from "./origin";
import { consumeStrictly } from "./rate-limit";
import { registryFor } from "./registry";
import { exportEnabled } from "./workspace-export-switch";
import { findMembership } from "./workspaces";

/** Each check reads a whole file. */
const CHECK_LIMIT = [
	{ window: 60 * 60, max: 20 },
	{ window: 24 * 60 * 60, max: 60 },
];

export async function checkImport(request: Request, slug: string): Promise<Response> {
	if (!exportEnabled()) return refuse(404, "not_found", "Not found");
	if (request.headers.get("origin") !== appOrigin()) {
		return refuse(403, "origin", "Not from this app");
	}
	const session = await getAuth().api.getSession({ headers: request.headers });
	if (!session) return refuse(401, "signed_out", "Sign in to import a workspace");
	const membership = await findMembership(db, slug, session.user.id);
	if (!membership) return refuse(404, "not_found", "Not found");
	if (membership.role !== "owner") {
		return refuse(403, "not_owner", "Only the workspace's owner can import into it");
	}
	const limit = await consumeStrictly(`workspace-import:${membership.workspaceId}`, CHECK_LIMIT);
	if (!limit.allowed) {
		return refuse(429, "limit", "Too many files were checked. Try again later.", {
			"retry-after": String(limit.retryAfter),
		});
	}
	if (!(await registryFor(membership).emptyForImport())) {
		return refuse(
			409,
			"not_empty",
			"A file can only be imported into a workspace with nothing in it",
		);
	}
	if (!request.body) return refuse(400, "not_an_export", "No file was sent");
	try {
		const check = await readFile(request.body);
		return answer(200, {
			ok: true,
			report: check.report(await memberEmails(membership.workspaceId, session.user.id)),
		});
	} catch (error) {
		if (!(error instanceof WorkspaceImportProblem)) throw error;
		return refuse(error.code === "too_large" ? 413 : 422, error.code, error.message);
	}
}

/**
 * The members a `person` record may stand for: those whose address is verified, and the person
 * importing. An unverified address is only what someone typed when signing up.
 */
async function memberEmails(workspaceId: string, importer: string) {
	const rows = await db
		.select({
			id: schema.user.id,
			email: schema.user.email,
			verified: schema.user.emailVerified,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.where(eq(schema.member.organizationId, workspaceId))
		.all();
	return rows.filter((row) => row.verified || row.id === importer).map((row) => row.email);
}

/**
 * Feeds the file to the check a line at a time, holding no more of it than the line under way,
 * and compares the manifest's hash with the bytes that came before it.
 */
export async function readFile(
	body: ReadableStream<Uint8Array>,
	limits: WorkspaceImportLimits = WORKSPACE_IMPORT_LIMITS,
): Promise<WorkspaceImportCheck> {
	const check = new WorkspaceImportCheck(limits);
	const hash = createHash("sha256");
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	let parts: Uint8Array[] = [];
	let held = 0;
	let total = 0;
	const hold = (part: Uint8Array) => {
		held += part.length;
		if (held > limits.lineBytes) {
			throw new WorkspaceImportProblem("too_large", "A line of the file is too long");
		}
		parts.push(part);
	};
	const take = (ended: boolean) => {
		const bytes = Buffer.concat(parts);
		parts = [];
		held = 0;
		let text: string;
		try {
			text = decoder.decode(bytes);
		} catch {
			throw new WorkspaceImportProblem("malformed", "The file is not UTF-8 text");
		}
		const end = check.line(text);
		if (!end) {
			hash.update(bytes);
			if (ended) hash.update("\n");
		} else if (end.sha256 !== hash.digest("hex")) {
			throw new WorkspaceImportProblem("manifest", "The file was changed or is not whole");
		}
	};

	for await (const chunk of body) {
		total += chunk.length;
		if (total > limits.fileBytes) {
			throw new WorkspaceImportProblem("too_large", "The file is too large");
		}
		let from = 0;
		for (let to = chunk.indexOf(10); to !== -1; to = chunk.indexOf(10, from)) {
			hold(chunk.subarray(from, to));
			take(true);
			from = to + 1;
		}
		if (from < chunk.length) hold(chunk.subarray(from));
	}
	if (held > 0) take(false);
	return check;
}

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
	return Response.json(body, {
		status,
		headers: { "cache-control": "private, no-store", ...headers },
	});
}

function refuse(status: number, code: string, message: string, headers?: Record<string, string>) {
	return answer(status, { ok: false, problem: { code, message } }, headers);
}
