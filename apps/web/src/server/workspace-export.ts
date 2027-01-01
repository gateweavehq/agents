/**
 * The download of a workspace's configuration export (docs/workspace-export.md). Owners and admins
 * make it. It is streamed as it is read, and no copy of it is kept anywhere. From Gateweave
 * Backup it takes only a conversation's rolled-back read, not its trust: the person is checked
 * here, before the first byte and again as the file goes out.
 */
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
	WORKSPACE_EXPORT_FORMAT,
	WORKSPACE_EXPORT_MIN_IMPORTER_VERSION,
	WORKSPACE_EXPORT_VERSION,
	type WorkspaceExportHeader,
	type WorkspaceExportManifest,
	type WorkspaceExportRecord,
} from "@gateweave/agents-model";
import { type BackupRow, exportTables } from "@gateweave/agents-registry";
import { and, asc, eq, gt } from "drizzle-orm";
import { downloadDay } from "#/lib/download-names";
import { isAdmin } from "#/lib/roles";
import { recordAudit } from "./audit";
import { db, getAuth } from "./auth";
import { schema } from "./db";
import { appOrigin } from "./origin";
import { consumeStrictly } from "./rate-limit";
import { conversationFor, registryFor } from "./registry";
import { exportEnabled } from "./workspace-export-switch";
import { findMembership } from "./workspaces";

const SCOPE = "configuration";

/** Downloads of one workspace: a few an hour, each reading everything in it. */
const EXPORT_LIMIT = [
	{ window: 60 * 60, max: 5 },
	{ window: 24 * 60 * 60, max: 20 },
];

const AUDIT_PAGE = 500;
/** A conversation's rows are read up to about this many characters at a time. */
const CONTENT_CHARS = 1_000_000;
const CONTENT_ROWS = 200;
/** How many conversations go out between two checks that the person may still have them. */
const CONVERSATIONS_PER_CHECK = 25;

interface Asked {
	workspaceId: string;
	jurisdiction: string | null;
	userId: string;
	sessionId: string;
}

export async function downloadExport(request: Request, slug: string): Promise<Response> {
	if (!exportEnabled()) return refuse(404, "Not found");
	// The form on the settings page posts here; another site's page must not.
	if (request.headers.get("origin") !== appOrigin()) return refuse(403, "Not from this app");
	const session = await getAuth().api.getSession({ headers: request.headers });
	if (!session) return refuse(401, "Sign in to download the workspace");
	const membership = await findMembership(db, slug, session.user.id);
	if (!membership) return refuse(404, "Not found");
	if (!isAdmin(membership.role)) return refuse(403, "Only owners and admins can do this");
	const { workspaceId, workspaceName, jurisdiction } = membership;
	const limit = await consumeStrictly(`workspace-export:${workspaceId}`, EXPORT_LIMIT);
	if (!limit.allowed) {
		return refuse(429, "The workspace was downloaded too often. Try again later.", {
			"retry-after": String(limit.retryAfter),
		});
	}
	// Written first: if it cannot be, nothing leaves.
	await recordAudit(db, workspaceId, session.user.id, {
		action: "workspace.exported",
		target: { type: "workspace", id: workspaceId, label: workspaceName },
		detail: { scope: SCOPE },
	});
	// A post without a form has no day to read.
	const sent = await request.formData().catch(() => null);
	const now = new Date();
	const header: WorkspaceExportHeader = {
		type: "header",
		format: WORKSPACE_EXPORT_FORMAT,
		version: WORKSPACE_EXPORT_VERSION,
		minImporterVersion: WORKSPACE_EXPORT_MIN_IMPORTER_VERSION,
		requiredFeatures: [],
		scope: SCOPE,
		exportedAt: now.toISOString(),
		workspace: { id: workspaceId, slug, name: workspaceName, jurisdiction },
	};
	const asked = {
		workspaceId,
		jurisdiction,
		userId: session.user.id,
		sessionId: session.session.id,
	};
	const file = `gateweave-agents-workspace-${slug}-${downloadDay(sent?.get("day"), now.getTime())}.jsonl`;
	return new Response(stream(fileChunks(header, asked, now.getTime())), {
		headers: {
			"content-type": "application/x-ndjson; charset=utf-8",
			"content-disposition": `attachment; filename="${file}"`,
			"cache-control": "private, no-store",
		},
	});
}

function refuse(status: number, message: string, headers: Record<string, string> = {}) {
	return new Response(message, {
		status,
		headers: { "content-type": "text/plain; charset=utf-8", ...headers },
	});
}

/** Reads the next chunk only when the download takes it. */
function stream(chunks: AsyncGenerator<string>): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				try {
					const next = await chunks.next();
					if (next.done) controller.close();
					else controller.enqueue(encoder.encode(next.value));
				} catch (error) {
					// The file ends without its manifest, which says it is not whole. No content here.
					const reason = error instanceof Error ? error.message : String(error);
					console.error(`workspace export: stopped: ${reason}`);
					controller.error(error);
				}
			},
			async cancel() {
				await chunks.return(undefined);
			},
		},
		{ highWaterMark: 0 },
	);
}

/** The whole file, a chunk of complete lines at a time, the manifest last. */
async function* fileChunks(header: WorkspaceExportHeader, asked: Asked, now: number) {
	const hash = createHash("sha256");
	const counts: Record<string, number> = {};
	const chunk = (lines: string[]) => {
		const text = `${lines.join("\n")}\n`;
		hash.update(text);
		return text;
	};
	const counted = (section: string, lines: string[]) => {
		counts[section] = (counts[section] ?? 0) + lines.length;
		return chunk(lines);
	};

	yield chunk([JSON.stringify(header)]);
	yield counted("people", await people(asked.workspaceId));
	for await (const lines of auditLog(asked)) yield counted("audit", lines);

	const registry = registryFor(asked);
	const start = await registry.exportStart(SCOPE, now);
	let sinceCheck = 0;
	for (const table of exportTables()) {
		let after: number | null = 0;
		while (after !== null) {
			await assertStillAllowed(asked);
			const page = await registry.exportPage({
				scope: SCOPE,
				table,
				after,
				start,
				userId: asked.userId,
			});
			after = page.next;
			if (page.lines.length === 0) continue;
			if (table !== "conversations") {
				yield counted(page.section, page.lines);
				continue;
			}
			// Each conversation's record is followed by what is in it.
			for (const line of page.lines) {
				if (++sinceCheck % CONVERSATIONS_PER_CHECK === 0) await assertStillAllowed(asked);
				yield counted(page.section, [line]);
				const { id } = (JSON.parse(line) as { data: { id: string } }).data;
				for await (const content of conversationContent(asked, id)) {
					yield counted(page.section, content);
				}
			}
		}
	}

	const sha256 = hash.digest("hex");
	const manifest: WorkspaceExportManifest = { type: "manifest", counts, sha256 };
	yield `${JSON.stringify(manifest)}\n`;
}

/** The session, the membership and the role, as they are now. */
async function assertStillAllowed({ workspaceId, userId, sessionId }: Asked) {
	const row = await db
		.select({ role: schema.member.role })
		.from(schema.session)
		.innerJoin(
			schema.member,
			and(
				eq(schema.member.userId, schema.session.userId),
				eq(schema.member.organizationId, workspaceId),
			),
		)
		.where(
			and(
				eq(schema.session.id, sessionId),
				eq(schema.session.userId, userId),
				gt(schema.session.expiresAt, new Date()),
			),
		)
		.get();
	if (!row || !isAdmin(row.role)) throw new Error("The person may no longer download it");
}

function line(type: string, section: string, data: Record<string, unknown>) {
	const record: WorkspaceExportRecord = { type, section, data };
	return JSON.stringify(record);
}

/** Who the user ids stand for, as a guide for restoring: an import adds no member from it. */
async function people(workspaceId: string): Promise<string[]> {
	const rows = await db
		.select({
			userId: schema.member.userId,
			name: schema.user.name,
			email: schema.user.email,
			role: schema.member.role,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.where(eq(schema.member.organizationId, workspaceId))
		.orderBy(asc(schema.member.userId));
	return rows.map((row) => line("person", "people", row));
}

async function* auditLog(asked: Asked) {
	const table = schema.auditEvent;
	let after = 0;
	for (;;) {
		await assertStillAllowed(asked);
		const rows = await db
			.select()
			.from(table)
			.where(and(eq(table.organizationId, asked.workspaceId), gt(table.id, after)))
			.orderBy(asc(table.id))
			.limit(AUDIT_PAGE)
			.all();
		const last = rows.at(-1);
		if (!last) return;
		after = last.id;
		yield rows.map(({ organizationId: _, ...event }) => line("audit_event", "audit", event));
		if (rows.length < AUDIT_PAGE) return;
	}
}

const MESSAGES = "cf_agents_session_messages";
const CHUNKS = "cf_agents_session_message_chunks";
const ATTACHMENTS = "cf_agents_session_attachment_chunks";
/** Where messages were before the chat SDK's sessions, until it has lifted them all. */
const LEGACY = "cf_ai_chat_agent_messages";

/** Rows of a conversation's object that the file takes, a page at a time. */
interface Source {
	type: string;
	tables: string[];
	/**
	 * The rows after `after`, up to about `CONTENT_CHARS`, each with `export_key` to go on from and
	 * `looked_at`. `after` is a number from the object itself: a backup's read takes no parameters.
	 */
	rows: (after: number, present: Set<unknown>) => string;
	/** What else the rows' records need, read with the same bounds. */
	chunks?: (rows: BackupRow[]) => string;
	data: (row: BackupRow, chunks: BackupRow[]) => Record<string, unknown>;
}

/**
 * The last row of the page is found from the sizes alone, once, so the object neither holds the
 * whole conversation to make one page nor joins its long rows to each other.
 */
function page(table: string, key: string, size: string, columns: string, where: string) {
	const next = `SELECT ${key} AS k, ${size} AS size FROM ${table} AS m WHERE ${where} ORDER BY ${key} LIMIT ${CONTENT_ROWS}`;
	return `SELECT m.${key} AS export_key, (SELECT count(*) FROM (${next})) AS looked_at, ${columns}
		FROM ${table} AS m WHERE ${where} AND m.${key} <= (
			SELECT max(k) FROM (SELECT k, sum(size) OVER (ORDER BY k) - size AS before FROM (${next}))
			WHERE before < ${CONTENT_CHARS}
		) ORDER BY m.${key}`;
}

/** The default session, which is the only one a conversation has. */
const SESSION = "m.session_id = ''";

const SOURCES: Source[] = [
	{
		type: "message",
		tables: [MESSAGES, CHUNKS],
		rows: (after) =>
			page(
				MESSAGES,
				"seq",
				`length(content) + coalesce((SELECT sum(length(c.content)) FROM ${CHUNKS} AS c WHERE c.session_id = m.session_id AND c.id = m.id), 0)`,
				"m.id, m.parent_id, m.content, m.created_at",
				`${SESSION} AND m.seq > ${after}`,
			),
		chunks: (rows) =>
			`SELECT id, content FROM ${CHUNKS} WHERE session_id = '' AND id IN (
				SELECT id FROM ${MESSAGES} WHERE session_id = '' AND content_chunks > 0
				AND seq >= ${Number(rows[0]?.export_key)} AND seq <= ${Number(rows.at(-1)?.export_key)}
			) ORDER BY id, idx`,
		data: (row, chunks) => ({
			id: row.id,
			parentId: row.parent_id,
			createdAt: row.created_at,
			// A long message is stored in pieces.
			message: JSON.parse(
				chunks
					.filter((chunk) => chunk.id === row.id)
					.reduce((text, chunk) => text + chunk.content, row.content as string),
			),
		}),
	},
	{
		type: "message",
		tables: [LEGACY],
		rows: (after, present) =>
			page(
				LEGACY,
				"rowid",
				"length(message)",
				"m.id, m.message, m.created_at",
				`m.rowid > ${after}${present.has(MESSAGES) ? ` AND m.id NOT IN (SELECT id FROM ${MESSAGES} WHERE session_id = '')` : ""}`,
			),
		data: (row) => ({
			id: row.id,
			parentId: null,
			createdAt: row.created_at,
			message: JSON.parse(row.message as string),
		}),
	},
	{
		// Large files of messages, which refer to them as `attachment:sha256:<hash>`.
		type: "attachment_chunk",
		tables: [ATTACHMENTS],
		// One piece at a time: each is large.
		rows: (after) =>
			`SELECT ${after + 1} AS export_key, 1 AS looked_at, hash, idx, data FROM ${ATTACHMENTS}
			ORDER BY hash, idx LIMIT 1 OFFSET ${after}`,
		data: (row) => ({
			hash: row.hash,
			index: row.idx,
			base64: Buffer.from(row.data as ArrayBuffer).toString("base64"),
		}),
	},
	{
		type: "trace_run",
		tables: ["trace_runs"],
		rows: (after) =>
			page(
				"trace_runs",
				"rowid",
				"100",
				'm.id, m.status, m.started_at AS "startedAt", m.ended_at AS "endedAt"',
				`m.rowid > ${after}`,
			),
		data: ({ export_key: _, looked_at: __, ...row }) => row,
	},
	{
		type: "trace_span",
		tables: ["trace_spans"],
		rows: (after) =>
			page(
				"trace_spans",
				"rowid",
				"length(attributes)",
				'm.id, m.run_id AS "runId", m.kind, m.step, m.status, m.started_at AS "startedAt", m.ended_at AS "endedAt", m.attributes',
				`m.rowid > ${after}`,
			),
		data: ({ export_key: _, looked_at: __, attributes, ...row }) => ({
			...row,
			attributes: JSON.parse(attributes as string),
		}),
	},
];

async function* conversationContent(asked: Asked, conversationId: string) {
	const registry = registryFor(asked);
	// Deleted since it was listed: said so, and its object is not woken.
	if (!(await registry.getConversation(conversationId, asked.userId))) {
		yield [JSON.stringify({ type: "missing", section: "conversation", id: conversationId })];
		return;
	}
	const conversation = await conversationFor(asked, conversationId);
	const read = async (statements: string[]) =>
		(await conversation.backupRead(statements)) as BackupRow[][];
	const [tables = []] = await read(["SELECT name FROM sqlite_master WHERE type = 'table'"]);
	const present = new Set<unknown>(tables.map((row) => row.name));
	const sources = SOURCES.filter((source) => source.tables.every((table) => present.has(table)));
	if (sources.length === 0) return;
	// The first page of each in one read, which is all most conversations need.
	const first = await read(sources.map((source) => source.rows(0, present)));
	for (const [index, source] of sources.entries()) {
		let rows = first[index] ?? [];
		while (rows.length > 0) {
			const [chunks = []] = source.chunks ? await read([source.chunks(rows)]) : [];
			yield rows.map((row) =>
				line(source.type, "conversations", { conversationId, ...source.data(row, chunks) }),
			);
			const last = rows.at(-1);
			const lookedAt = Number(last?.looked_at);
			// An attachment's pieces are counted by place, one a page, so they are asked until none.
			const done =
				source.type !== "attachment_chunk" && rows.length === lookedAt && lookedAt < CONTENT_ROWS;
			if (done) break;
			const [next = []] = await read([source.rows(Number(last?.export_key), present)]);
			rows = next;
		}
	}
}
