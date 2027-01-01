/**
 * The check of a workspace export before anything is imported (docs/workspace-export.md). The file
 * is untrusted: it is read a line at a time, every known record is parsed with a schema, and sizes
 * and counts are limited. Nothing is written and no address in the file is called.
 *
 * A problem is told by its line, record type and field, never by repeating what the file holds.
 */
import * as v from "valibot";
import { KEYED_PROVIDERS } from "./vocabulary";
import {
	WORKSPACE_EXPORT_FORMAT,
	WORKSPACE_EXPORT_REFERENCES,
	WORKSPACE_EXPORT_VERSION,
} from "./workspace-export";
import { longerThan, WORKSPACE_IMPORT_LENGTHS } from "./workspace-import-lengths";

export const WORKSPACE_IMPORT_LIMITS = {
	/** A message of several million characters is one line, so this is well above that. */
	lineBytes: 16 * 1024 * 1024,
	fileBytes: 100 * 1024 * 1024,
	records: 500_000,
	/** Within one line: how deep it nests, and how many values it lists. */
	depth: 100,
	values: 500_000,
	/**
	 * What the references kept until the end may take, by `referenceBytes`: a quarter of a
	 * Worker's 128 MB. About 200,000 named by UUID; an export writes what is named first, so of a
	 * real one only the references that lead to nothing are kept.
	 */
	referenceBytes: 32 * 1024 * 1024,
} as const;

/** A whole number as people read it, such as 500,000. */
const asCount = (n: number) => n.toLocaleString("en-US");

export type WorkspaceImportLimits = {
	[K in keyof typeof WORKSPACE_IMPORT_LIMITS]: number;
};

export type WorkspaceImportProblemCode =
	| "not_an_export"
	| "malformed"
	| "too_large"
	| "repeated_key"
	| "unknown_version"
	| "unknown_feature"
	| "full_scope"
	| "broken_reference"
	| "manifest";

export class WorkspaceImportProblem extends Error {
	constructor(
		readonly code: WorkspaceImportProblemCode,
		message: string,
		readonly line: number | null = null,
	) {
		super(line === null ? message : `Line ${line}: ${message}`);
	}
}

/**
 * Walks a line before it is parsed: refuses one that nests too deep or lists too much, which
 * would cost far more memory parsed than read, and an object with the same key twice, of which
 * a parser silently keeps the last.
 */
function inspect(text: string, line: number, limits: WorkspaceImportLimits) {
	/** The keys of each open object; null for an open list. */
	const open: (Set<string> | null)[] = [];
	let values = 0;
	for (let at = 0; at < text.length; at++) {
		const char = text[at];
		if (char === "{" || char === "[") {
			open.push(char === "{" ? new Set() : null);
			values++;
			if (open.length > limits.depth) {
				throw new WorkspaceImportProblem("too_large", "it nests too deep", line);
			}
		} else if (char === "}" || char === "]") {
			open.pop();
		} else if (char === ",") {
			values++;
		} else if (char === '"') {
			let end = text.indexOf('"', at + 1);
			while (end !== -1) {
				let slashes = 0;
				while (text[end - 1 - slashes] === "\\") slashes++;
				if (slashes % 2 === 0) break;
				end = text.indexOf('"', end + 1);
			}
			if (end === -1) return;
			let next = end + 1;
			while (next < text.length && " \t\r".includes(text[next] as string)) next++;
			const keys = open.at(-1);
			if (keys && text[next] === ":") {
				const key = parse(text.slice(at, end + 1), line) as string;
				if (keys.has(key)) {
					throw new WorkspaceImportProblem("repeated_key", "a key is repeated", line);
				}
				keys.add(key);
			}
			at = end;
		}
		if (values > limits.values) {
			throw new WorkspaceImportProblem("too_large", "it lists too many values", line);
		}
	}
}

function parse(text: string, line: number): unknown {
	try {
		return JSON.parse(text);
	} catch {
		throw new WorkspaceImportProblem("malformed", "it is not valid JSON", line);
	}
}

const id = v.pipe(v.string(), v.minLength(1), v.maxLength(512));
const text = v.string();
const num = v.pipe(v.number(), v.finite());
const bool = v.boolean();
/**
 * `triggers.pull_request` and `agent_definitions.files` share their names with JSON columns of
 * other tables, so the export writes them as 0 or 1.
 */
const flag = v.union([v.boolean(), v.literal(0), v.literal(1)]);
const maybe = <S extends v.GenericSchema>(schema: S) => v.nullable(schema);
const anything = v.unknown();
/** SQLite's own timestamps are text, ours are numbers. */
const time = v.union([v.string(), v.number()]);
const object = v.record(v.string(), v.unknown());

interface RecordSpec {
	schema: v.GenericSchema<unknown, Record<string, unknown>>;
	/** The fields that together name one record; none for a setting there is one of. */
	key: readonly string[];
}

function spec(entries: v.ObjectEntries, ...key: string[]): RecordSpec {
	return { schema: v.object(entries) as RecordSpec["schema"], key };
}

const stamped = { createdAt: num, updatedAt: num };
const named = { id, name: text, description: maybe(text) };

/** Every record type a version 1 configuration export holds. Others are ignored. */
const RECORDS: Record<string, RecordSpec> = {
	person: spec({ userId: id, name: text, email: text, role: text }, "userId"),
	audit_event: spec(
		{
			id: num,
			at: num,
			actorId: maybe(text),
			action: text,
			targetType: text,
			targetId: maybe(text),
			targetLabel: maybe(text),
			detail: anything,
		},
		"id",
	),
	project: spec({ ...named, ...stamped }, "id"),
	repository: spec(
		{
			id,
			provider: v.picklist(["github", "gitlab"]),
			externalId: text,
			owner: text,
			name: text,
			webUrl: maybe(text),
			defaultBranch: text,
			private: bool,
			checks: v.array(text),
			...stamped,
		},
		"id",
	),
	project_repository: spec({ projectId: id, repositoryId: id }, "projectId", "repositoryId"),
	asset: spec(
		{
			...named,
			repositoryId: maybe(id),
			kind: text,
			key: text,
			path: maybe(text),
			metadata: object,
			version: num,
			hash: text,
			...stamped,
		},
		"id",
	),
	asset_version: spec(
		{
			assetId: id,
			version: num,
			hash: text,
			commit: maybe(text),
			files: v.array(v.object({ path: text, blob: id, size: num })),
			createdAt: num,
		},
		"assetId",
		"version",
	),
	blob: spec({ id, size: num, content: maybe(text) }, "id"),
	agent: spec(
		{
			...named,
			repositoryId: maybe(id),
			runtime: text,
			key: text,
			model: maybe(text),
			path: maybe(text),
			metadata: object,
			...stamped,
		},
		"id",
	),
	agent_definition: spec(
		{
			agentId: id,
			provider: text,
			model: text,
			instructionsAssetId: maybe(id),
			instructionsVersion: maybe(num),
			envSetAssetId: maybe(id),
			envSetVersion: maybe(num),
			sandbox: bool,
			repositoryId: maybe(id),
			engine: text,
			memory: bool,
			files: flag,
			allowedTargets: v.array(text),
			anyTarget: bool,
			outsideTasks: bool,
		},
		"agentId",
	),
	agent_pause: spec({ agentId: id, pausedBy: text, pausedAt: num }, "agentId"),
	agent_asset: spec({ agentId: id, assetId: id }, "agentId", "assetId"),
	agent_mcp_server: spec(
		{ agentId: id, assetId: id, version: num, tools: maybe(v.array(text)) },
		"agentId",
		"assetId",
	),
	team: spec({ ...named, leadAgentId: id, ...stamped }, "id"),
	team_member: spec(
		{ teamId: id, kind: v.picklist(["agent", "team"]), memberId: id },
		"teamId",
		"memberId",
	),
	team_edge: spec(
		{ teamId: id, fromId: id, toId: id, kind: text },
		"teamId",
		"fromId",
		"toId",
		"kind",
	),
	setup: spec({ ...named, runtimes: v.array(anything), ...stamped }, "id"),
	setup_asset: spec({ setupId: id, assetId: id, version: num }, "setupId", "assetId"),
	trigger: spec(
		{
			id,
			name: text,
			prompt: text,
			agentId: maybe(id),
			teamId: maybe(id),
			active: bool,
			perDay: num,
			events: maybe(v.array(text)),
			label: maybe(text),
			assignee: maybe(text),
			assigneeName: maybe(text),
			perIssue: bool,
			schedule: anything,
			pullRequest: flag,
			createdBy: text,
			...stamped,
		},
		"id",
	),
	conversation: spec(
		{
			id,
			agentId: id,
			startedBy: text,
			title: maybe(text),
			...stamped,
			teamId: maybe(id),
			caseOf: maybe(id),
			replayOf: maybe(id),
		},
		"id",
	),
	message: spec(
		{ conversationId: id, id, parentId: maybe(id), createdAt: maybe(time), message: object },
		"conversationId",
		"id",
	),
	attachment_chunk: spec(
		{ conversationId: id, hash: id, index: num, base64: text },
		"conversationId",
		"hash",
		"index",
	),
	trace_run: spec(
		{ conversationId: id, id, status: text, startedAt: num, endedAt: maybe(num) },
		"conversationId",
		"id",
	),
	trace_span: spec(
		{
			conversationId: id,
			id,
			runId: id,
			kind: text,
			step: num,
			status: text,
			startedAt: num,
			endedAt: maybe(num),
			attributes: anything,
		},
		"conversationId",
		"id",
	),
	run: spec(
		{
			id,
			agentId: id,
			conversationId: maybe(id),
			startedBy: text,
			provider: text,
			model: text,
			status: text,
			error: maybe(text),
			steps: num,
			inputTokens: num,
			outputTokens: num,
			cachedInputTokens: num,
			cost: maybe(num),
			costReported: bool,
			startedAt: num,
			endedAt: maybe(num),
			parentRunId: maybe(id),
			parentSpanId: maybe(id),
			rootRunId: maybe(id),
			edge: maybe(text),
			depth: num,
			teamPath: maybe(v.array(text)),
			triggerId: maybe(id),
			sandbox: bool,
			pullRequest: anything,
			checkStart: anything,
			caseOf: maybe(id),
			replayOf: maybe(id),
			startingRevision: anything,
		},
		"id",
	),
	memory: spec(
		{
			id,
			text,
			kind: text,
			scope: text,
			scopeId: maybe(text),
			authorKind: v.picklist(["person", "agent"]),
			authorId: text,
			runId: maybe(id),
			conversationId: maybe(id),
			origin: maybe(text),
			sourceLabel: maybe(text),
			sourceUrl: maybe(text),
			topicKey: maybe(text),
			supersedes: maybe(id),
			trusted: bool,
			approvedBy: maybe(text),
			approvedAt: maybe(num),
			editedBy: maybe(text),
			...stamped,
			expiresAt: maybe(num),
			forgottenAt: maybe(num),
		},
		"id",
	),
	mcp_check: spec(
		{
			assetId: id,
			version: num,
			checkedAt: num,
			ok: bool,
			tools: v.array(anything),
			error: maybe(text),
		},
		"assetId",
	),
	mcp_tool_policy: spec({ autoAccept: bool, setBy: text, setAt: num }),
	tool_call_rule: spec(
		{
			id,
			agentId: maybe(id),
			serverAssetId: maybe(id),
			toolName: maybe(text),
			effect: text,
			conditions: v.array(anything),
			dailyLimit: maybe(num),
			message: text,
			createdAt: num,
			createdBy: text,
		},
		"id",
	),
	model_key_cap: spec({ dailyCap: maybe(text), monthlyCap: maybe(text) }),
	gitlab_connection: spec(
		{ id, baseUrl: maybe(text), account: text, createdBy: text, createdAt: num },
		"id",
	),
	track_source: spec(
		{
			id,
			trackOrigin: text,
			workspaceId: text,
			workspaceSlug: text,
			workspaceName: text,
			teamId: text,
			teamKey: text,
			teamName: text,
			sourceId: text,
			sourceName: text,
			sourceProduct: text,
		},
		"id",
	),
	telemetry: spec({
		endpoint: maybe(text),
		headerNames: v.array(text),
		setBy: text,
		setAt: num,
	}),
};

const header = v.object({
	type: v.literal("header"),
	format: v.literal(WORKSPACE_EXPORT_FORMAT),
	version: num,
	minImporterVersion: num,
	requiredFeatures: v.array(text),
	scope: text,
	exportedAt: text,
	workspace: v.object({ id, slug: text, name: text, jurisdiction: maybe(text) }),
});

const manifest = v.object({
	type: v.literal("manifest"),
	counts: v.record(v.string(), num),
	sha256: text,
});

const envelope = v.object({
	type: v.pipe(v.string(), v.maxLength(64)),
	section: v.pipe(v.string(), v.maxLength(64)),
	data: v.optional(object),
	id: v.optional(id),
});

/**
 * What one kept reference takes at most: its entry in a map that has just grown, the string's
 * header, and two bytes a character, as V8 stores a text with any character beyond Latin-1.
 */
const referenceBytes = (key: string) => 80 + 2 * key.length;

/** What would come in, what stays unresolved and what a person has to do again. */
export interface WorkspaceImportReport {
	source: { slug: string; name: string; exportedAt: string };
	/** Records by type. */
	comesIn: Record<string, number>;
	/** Record types this version does not know, which an import leaves out. */
	ignored: number;
	/** References to records the file does not hold, by `type.field`: kept as markers. */
	unresolved: Record<string, number>;
	/** Conversations deleted while the file was written. */
	missingConversations: number;
	/** `resolved` are members here; `labels` stay names without rights. */
	people: { resolved: number; labels: number };
	/** Arrivals that start switched off. */
	held: { agentsPaused: number; triggersInactive: number; memoriesWaiting: number };
	toDoAgain: {
		/** Model providers to add a key for, and environment sets whose secrets to enter. */
		providerKeys: string[];
		environmentSets: string[];
		/** MCP servers, GitLab and Track connections and telemetry to sign in to or set up. */
		signIns: { kind: "mcp-server" | "gitlab" | "track" | "telemetry"; name: string }[];
		repositories: { provider: string; name: string }[];
		/** Webhook triggers: each needs a new secret at whatever calls it. */
		triggers: number;
	};
}

type Data = Record<string, unknown>;

/**
 * Takes the lines of one file in order. `line` throws a `WorkspaceImportProblem` at the first
 * thing wrong with it; for the manifest it returns the hash the caller compares with its own of
 * every byte before. `report` then answers for the whole file.
 */
export class WorkspaceImportCheck {
	#number = 0;
	#records = 0;
	#source: WorkspaceImportReport["source"] | null = null;
	#manifest = false;
	#seen = new Map<string, Set<string>>();
	/** What records name that has not come yet, by `type.field>target`: each key, and how often. */
	#references = new Map<
		string,
		{ field: string; target: string; broken: boolean; named: Map<string, number> }
	>();
	#referenceBytes = 0;
	#sections = new Map<string, number>();
	#comesIn: Record<string, number> = {};
	#ignored = 0;
	#missing = 0;
	#emails: string[] = [];
	#agentMemories = 0;
	#providers = new Set<string>();
	#webhookTriggers = 0;
	#environmentSets: string[] = [];
	#signIns: WorkspaceImportReport["toDoAgain"]["signIns"] = [];
	#repositories: WorkspaceImportReport["toDoAgain"]["repositories"] = [];

	/** `onRecord` hears every known record once it is parsed. */
	constructor(
		readonly limits: WorkspaceImportLimits = WORKSPACE_IMPORT_LIMITS,
		private readonly onRecord?: (type: string, data: Data) => void,
	) {}

	line(source: string): { sha256: string } | null {
		const number = ++this.#number;
		if (this.#manifest) {
			throw new WorkspaceImportProblem("manifest", "there is more after the manifest", number);
		}
		inspect(source, number, this.limits);
		const value = parse(source, number);
		if (!this.#source) {
			this.#header(value);
			return null;
		}
		if ((value as Data | null)?.type === "manifest") return this.#end(value);
		if (++this.#records > this.limits.records) {
			throw new WorkspaceImportProblem(
				"too_large",
				`the file holds more than ${asCount(this.limits.records)} records, the most one import reads`,
				number,
			);
		}
		const read = v.safeParse(envelope, value);
		if (!read.success) throw new WorkspaceImportProblem("malformed", "it is not a record", number);
		const { type, section, data } = read.output;
		const gone = type === "missing" && read.output.id !== undefined;
		if (gone) this.#short("missing record", "id", read.output.id, 64);
		// The export counts a deleted conversation with the others, whatever its own record says.
		const counted = gone ? "conversations" : section;
		this.#sections.set(counted, (this.#sections.get(counted) ?? 0) + 1);
		if (gone) {
			this.#missing++;
			return null;
		}
		const known = Object.hasOwn(RECORDS, type) ? RECORDS[type] : undefined;
		if (!known) {
			this.#ignored++;
			return null;
		}
		this.#record(type, known, data);
		return null;
	}

	#header(value: unknown) {
		const given = value as Data | null;
		if (given?.type !== "header" || given.format !== WORKSPACE_EXPORT_FORMAT) {
			throw new WorkspaceImportProblem("not_an_export", "This is not a workspace export");
		}
		// Asked first: another version may shape the rest of the header differently.
		const needs = given.minImporterVersion;
		if (
			given.version !== WORKSPACE_EXPORT_VERSION ||
			typeof needs !== "number" ||
			needs > WORKSPACE_EXPORT_VERSION
		) {
			throw new WorkspaceImportProblem(
				"unknown_version",
				"This export is of a version this server does not read",
			);
		}
		const read = v.safeParse(header, value);
		if (!read.success)
			throw new WorkspaceImportProblem("malformed", "the header is not complete", 1);
		if (read.output.requiredFeatures.length > 0) {
			throw new WorkspaceImportProblem(
				"unknown_feature",
				"This export needs a feature this server does not have",
			);
		}
		if (read.output.scope !== "configuration") {
			throw new WorkspaceImportProblem(
				read.output.scope === "full" ? "full_scope" : "unknown_version",
				"Only a configuration export can be imported",
			);
		}
		const { workspace, exportedAt } = read.output;
		this.#short("header", "workspace id", workspace.id, 64);
		this.#short("header", "workspace slug", workspace.slug, 100);
		this.#short("header", "workspace name", workspace.name, 1000);
		this.#source = { slug: workspace.slug, name: workspace.name, exportedAt };
	}

	#end(value: unknown): { sha256: string } {
		const read = v.safeParse(manifest, value);
		if (!read.success) {
			throw new WorkspaceImportProblem("manifest", "the manifest is not complete", this.#number);
		}
		const counts = Object.entries(read.output.counts).filter(([, count]) => count !== 0);
		if (
			counts.length !== this.#sections.size ||
			counts.some(([section, count]) => this.#sections.get(section) !== count)
		) {
			throw new WorkspaceImportProblem(
				"manifest",
				"The file does not hold the records its manifest counts",
			);
		}
		this.#manifest = true;
		return { sha256: read.output.sha256 };
	}

	/** Refuses the whole file for an id or a name longer than the app would have written. */
	#short(record: string, field: string, value: unknown, max: number) {
		if (!longerThan(value, max)) return;
		throw new WorkspaceImportProblem(
			"malformed",
			`the ${field} of this ${record} is longer than ${max} characters`,
			this.#number,
		);
	}

	/** Asked of the line as it came, before anything of it is kept. */
	#lengths(type: string, value: unknown) {
		const data = (value ?? {}) as Data;
		const record = `${type} record`;
		for (const [field, max] of Object.entries(WORKSPACE_IMPORT_LENGTHS[type] ?? {})) {
			const given = data[field];
			for (const each of Array.isArray(given) ? given : [given]) {
				this.#short(record, field, each, max);
			}
		}
		// An agent the app defines is named in its form; one found in a repository by its file.
		if (type === "agent" && data.repositoryId === null && data.runtime === "gateweave") {
			this.#short(record, "name", data.name, 100);
		}
		if (type === "asset_version" && Array.isArray(data.files)) {
			for (const file of data.files as (Data | null)[]) {
				this.#short(record, "file path", file?.path, 1024);
				this.#short(record, "file blob id", file?.blob, 64);
			}
		}
	}

	#record(type: string, { schema, key }: RecordSpec, value: unknown) {
		this.#lengths(type, value);
		const read = v.safeParse(schema, value);
		if (!read.success) {
			const [issue] = read.issues;
			const field = issue.path?.[0]?.key;
			throw new WorkspaceImportProblem(
				"malformed",
				`a ${type} record has a missing or wrong ${typeof field === "string" ? field : "value"}`,
				this.#number,
			);
		}
		const data = read.output;
		const own = JSON.stringify(key.map((field) => data[field]));
		const seen = this.#seen.get(type) ?? new Set<string>();
		if (seen.has(own)) {
			throw new WorkspaceImportProblem(
				"repeated_key",
				`a ${type} record is in the file twice`,
				this.#number,
			);
		}
		this.#seen.set(type, seen.add(own));
		this.#comesIn[type] = (this.#comesIn[type] ?? 0) + 1;
		this.#refer(type, data);
		this.#note(type, data);
		this.onRecord?.(type, data);
	}

	/** Remembers what a record names that has not come yet; it may still come after. */
	#refer(type: string, data: Data) {
		const add = (field: string, target: string, broken: boolean, parts: unknown[]) => {
			const key = JSON.stringify(parts);
			if (this.#seen.get(target)?.has(key)) return;
			const group = `${type}.${field}>${target}`;
			let kept = this.#references.get(group);
			if (!kept) {
				kept = { field: `${type}.${field}`, target, broken, named: new Map() };
				this.#references.set(group, kept);
			}
			const times = kept.named.get(key) ?? 0;
			if (times === 0) {
				this.#referenceBytes += referenceBytes(key);
				if (this.#referenceBytes > this.limits.referenceBytes) {
					throw new WorkspaceImportProblem(
						"too_large",
						"the file names too many records it has not held yet",
						this.#number,
					);
				}
			}
			kept.named.set(key, times + 1);
		};
		const fields = Object.hasOwn(WORKSPACE_EXPORT_REFERENCES, type)
			? WORKSPACE_EXPORT_REFERENCES[type]
			: undefined;
		for (const [field, [target, kind]] of Object.entries(fields ?? {})) {
			const named = data[field];
			if (typeof named !== "string") continue;
			// A message is named within its conversation.
			const parts = target === "message" ? [data.conversationId, named] : [named];
			add(field, target, kind === "structural", parts);
		}
		if (type === "team_member") add("memberId", data.kind as string, true, [data.memberId]);
		if (type === "asset_version") {
			for (const file of data.files as { blob: string }[]) add("files", "blob", true, [file.blob]);
		}
	}

	/** What the report says beyond counts. */
	#note(type: string, data: Data) {
		const name = data.name as string;
		if (type === "person") this.#emails.push(data.email as string);
		else if (type === "memory" && data.authorKind === "agent") this.#agentMemories++;
		else if (type === "agent_definition") {
			// Workers AI is the deployment's to turn on; a workspace has no key for it.
			const keyed = KEYED_PROVIDERS.find((provider) => provider === data.provider);
			if (keyed) this.#providers.add(keyed);
		} else if (type === "trigger") {
			// One on a schedule or on pull requests is called by nobody, so it has no secret.
			if (data.schedule === null && !data.pullRequest) this.#webhookTriggers++;
		} else if (type === "asset" && data.kind === "env-set") this.#environmentSets.push(name);
		else if (type === "asset" && data.kind === "mcp-server") {
			this.#signIns.push({ kind: "mcp-server", name });
		} else if (type === "gitlab_connection") {
			this.#signIns.push({ kind: "gitlab", name: data.account as string });
		} else if (type === "track_source") {
			this.#signIns.push({ kind: "track", name: data.sourceName as string });
		} else if (type === "telemetry" && (data.headerNames as string[]).length > 0) {
			this.#signIns.push({ kind: "telemetry", name: "Telemetry headers" });
		} else if (type === "repository") {
			this.#repositories.push({
				provider: data.provider as string,
				name: `${data.owner}/${name}`,
			});
		}
	}

	/** `memberEmails` are the addresses of the people who are members of the target workspace. */
	report(memberEmails: readonly string[]): WorkspaceImportReport {
		if (!this.#source) {
			throw new WorkspaceImportProblem("not_an_export", "This is not a workspace export");
		}
		if (!this.#manifest) {
			throw new WorkspaceImportProblem(
				"manifest",
				"The file has no manifest at its end, so it is not whole",
			);
		}
		const unresolved: Record<string, number> = {};
		for (const { field, target, broken, named } of this.#references.values()) {
			for (const [key, times] of named) {
				if (this.#seen.get(target)?.has(key)) continue;
				if (broken) {
					throw new WorkspaceImportProblem(
						"broken_reference",
						`${field} names a ${target} that the file does not hold`,
					);
				}
				unresolved[field] = (unresolved[field] ?? 0) + times;
			}
		}
		const members = new Set(memberEmails.map((email) => email.toLowerCase()));
		const resolved = this.#emails.filter((email) => members.has(email.toLowerCase())).length;
		const count = (type: string) => this.#comesIn[type] ?? 0;
		return {
			source: this.#source,
			comesIn: this.#comesIn,
			ignored: this.#ignored,
			unresolved,
			missingConversations: this.#missing,
			people: { resolved, labels: this.#emails.length - resolved },
			held: {
				agentsPaused: count("agent"),
				triggersInactive: count("trigger"),
				memoriesWaiting: this.#agentMemories,
			},
			toDoAgain: {
				providerKeys: [...this.#providers].sort(),
				environmentSets: this.#environmentSets,
				signIns: this.#signIns,
				repositories: this.#repositories,
				triggers: this.#webhookTriggers,
			},
		};
	}
}
