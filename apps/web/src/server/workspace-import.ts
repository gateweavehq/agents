/**
 * The import of a workspace export (docs/workspace-export.md). An owner or admin of an empty
 * workspace sends the file; it is read as it arrives and nothing of it is kept. Without
 * `confirm` this is a dry run: the answer says what would come in, and gives the token that
 * confirms it. Sent again with `?confirm=`, the same file is applied, if neither it nor the
 * workspace changed. Behind the same setting as the export.
 */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readMcpConnection } from "@gateweave/agents-adapters";
import {
	checkSettingNames,
	type ImportContent,
	ImportContentCollector,
	WORKSPACE_IMPORT_APPLIED_TYPES,
	WORKSPACE_IMPORT_LIMITS,
	WORKSPACE_IMPORT_PARTS,
	WorkspaceImportCheck,
	type WorkspaceImportLimits,
	WorkspaceImportProblem,
} from "@gateweave/agents-model";
import { eq } from "drizzle-orm";
import { isAdmin } from "#/lib/roles";
import { recordAudit } from "./audit";
import { db, getAuth } from "./auth";
import { schema } from "./db";
import { appOrigin } from "./origin";
import { consumeStrictly } from "./rate-limit";
import { registryFor } from "./registry";
import { exportEnabled } from "./workspace-export-switch";
import { findMembership } from "./workspaces";

const NOT_EMPTY = "A file can only be imported into a workspace with nothing in it";
const CHANGED = "The file or the workspace changed since the dry run. Run it again.";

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
	if (!isAdmin(membership.role)) {
		return refuse(403, "not_admin", "Only owners and admins can import into a workspace");
	}
	const limit = await consumeStrictly(`workspace-import:${membership.workspaceId}`, CHECK_LIMIT);
	if (!limit.allowed) {
		return refuse(429, "limit", "Too many files were checked. Try again later.", {
			"retry-after": String(limit.retryAfter),
		});
	}
	if (!request.body) return refuse(400, "not_an_export", "No file was sent");
	const confirm = new URL(request.url).searchParams.get("confirm") ?? undefined;
	try {
		const collected = new ImportContentCollector();
		const { check, sha256 } = await readFile(request.body, WORKSPACE_IMPORT_LIMITS, collected.take);
		const report = check.report(await memberEmails(membership.workspaceId, session.user.id));
		const content = collected.content();
		checkServerNames(content);
		const asked = {
			content,
			seed: membership.workspaceId,
			by: session.user.id,
			sha256,
		};
		const registry = registryFor(membership);
		const dryRun = await registry.importWorkspace(asked);
		const { plan } = dryRun;
		if (plan.state === "in_use") return refuse(409, "not_empty", NOT_EMPTY);
		const later = Object.fromEntries(
			Object.entries(report.comesIn).filter(
				([type]) =>
					type !== "person" &&
					!(WORKSPACE_IMPORT_APPLIED_TYPES as readonly string[]).includes(type),
			),
		);
		const told = { ok: true, report, plan, later };
		if (confirm === undefined || plan.state === "already") {
			return answer(200, { ...told, confirm: dryRun.confirm, applied: false });
		}
		if (confirm !== dryRun.confirm) return refuse(409, "changed", CHANGED);
		// The file took a while to arrive: the person may have left or lost the role meanwhile.
		const still = await findMembership(db, slug, session.user.id);
		if (!still || !isAdmin(still.role)) {
			return refuse(403, "not_admin", "Only owners and admins can import into a workspace");
		}
		// Written first, as for the export: if it cannot be, nothing comes in.
		await recordAudit(db, membership.workspaceId, session.user.id, {
			action: "workspace.imported",
			target: { type: "workspace", id: membership.workspaceId, label: membership.workspaceName },
			detail: {
				sha256,
				...Object.fromEntries(
					WORKSPACE_IMPORT_PARTS.map((part) => [part, plan.create[part].length]),
				),
			},
		});
		const done = await registry.importWorkspace({ ...asked, confirm });
		if (!done.applied) return refuse(409, "changed", CHANGED);
		return answer(200, { ...told, plan: done.plan, applied: true });
	} catch (error) {
		if (!(error instanceof WorkspaceImportProblem)) throw error;
		return refuse(error.code === "too_large" ? 413 : 422, error.code, error.message);
	}
}

/** The header and variable names inside the MCP servers' files, which only an adapter reads. */
function checkServerNames({ mcpServers }: ImportContent) {
	for (const { versions } of mcpServers) {
		for (const { file } of versions) {
			const read = file && readMcpConnection([file]);
			if (!read?.ok) continue;
			const { connection } = read;
			const settings = connection.transport === "stdio" ? connection.env : connection.headers;
			checkSettingNames(
				"MCP server",
				settings.map(({ name }) => name),
			);
		}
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
	onRecord?: (type: string, data: Record<string, unknown>) => void,
): Promise<{ check: WorkspaceImportCheck; sha256: string }> {
	const check = new WorkspaceImportCheck(limits, onRecord);
	/** The manifest's own, once it was found true: it stands for the whole file. */
	let sha256 = "";
	const hash = createHash("sha256");
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	let parts: Uint8Array[] = [];
	let held = 0;
	let total = 0;
	let wholeLines = 0;
	const hold = (part: Uint8Array) => {
		held += part.length;
		if (held > limits.lineBytes) {
			throw new WorkspaceImportProblem(
				"too_large",
				`A line of the file is longer than ${limits.lineBytes / (1024 * 1024)} MB, the most one import reads`,
			);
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
		} else {
			sha256 = end.sha256;
		}
	};

	for await (const chunk of body) {
		total += chunk.length;
		if (total > limits.fileBytes) {
			throw new WorkspaceImportProblem(
				"too_large",
				`The file is larger than ${limits.fileBytes / (1024 * 1024)} MB, the most one import reads`,
			);
		}
		let from = 0;
		for (let to = chunk.indexOf(10); to !== -1; to = chunk.indexOf(10, from)) {
			hold(chunk.subarray(from, to));
			take(true);
			wholeLines++;
			from = to + 1;
		}
		if (from < chunk.length) hold(chunk.subarray(from));
	}
	if (held > 0) {
		// After whole lines, a last one with no line break after it was cut off, as a download that
		// stopped is. Without any whole line before it, the file is simply not an export.
		try {
			take(false);
		} catch (error) {
			if (wholeLines > 0 && error instanceof WorkspaceImportProblem && error.code === "malformed") {
				throw new WorkspaceImportProblem(
					"manifest",
					"The file ends in the middle of a line, so it is not whole. It may have stopped while downloading: download the workspace again.",
				);
			}
			throw error;
		}
	}
	return { check, sha256 };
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
