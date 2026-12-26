/**
 * What the registry accepts: repositories from a connection, the result of scanning one, and the
 * projects, library and setups people manage. The registry validates every call against these, so a scanner or a
 * gateway with a bug cannot store something the pages would choke on.
 */
import * as v from "valibot";
import { z } from "zod";
import { FILES_WITH_SANDBOX } from "./files";
import { canonicalJson, type McpToolDefinition, mcpToolDefinitionsSize } from "./mcp-tools";
import { canonicalGitHubId, registryRowId } from "./review-continuation";
import {
	array,
	boolean,
	check,
	discriminatedUnion,
	gtValue,
	integer,
	intersect,
	matching,
	maxLength,
	maxValue,
	minLength,
	minValue,
	nullValue,
	number,
	object,
	type Problem,
	picklist,
	pipe,
	record,
	refine,
	refineAll,
	refineWith,
	string,
	union,
	zodUrlExpected,
} from "./schema";
import { normalizeAllowedTarget } from "./targets";
import {
	AGENT_ENGINES,
	ASSET_KINDS,
	KEYED_PROVIDERS,
	MODEL_PROVIDERS,
	REPOSITORY_PROVIDERS,
	REPOSITORY_RUNTIMES,
	RUN_STATUSES,
	type RunStatus,
	SETUP_RUNTIMES,
	type SetupRuntime,
	TEAM_EDGE_KINDS,
	TEAM_MEMBER_KINDS,
	TOOL_CALL_STATUSES,
} from "./vocabulary";

/** A path inside a repository: relative, with forward slashes and no `.` or `..` segments. */
export const repositoryPath = pipe(
	string(),
	minLength(1),
	maxLength(1024),
	refineWith((path: string) =>
		hasSafeSegments(path) ? null : "Must be a relative path inside the repository",
	),
);

function hasSafeSegments(path: string): boolean {
	if (path.includes("\\") || path.includes("\0")) return false;
	return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Whether `path` is a `repositoryPath`. */
export const isRepositoryPath = (path: unknown): boolean => v.is(repositoryPath, path);

/** A Git object id (SHA-1), as GitHub reports commits and blobs. */
export const gitObjectId = pipe(string(), matching(/^[0-9a-f]{40}$/, "Must be a Git object id"));

/**
 * Fields an adapter read from a file, such as a skill's front matter or an MCP server's command,
 * for showing and searching. Flat on purpose: the whole configuration is in the files, and an
 * environment's values never belong here, only their names.
 */
export const metadata = pipe(
	record(
		pipe(string(), minLength(1), maxLength(100)),
		union([
			pipe(string(), maxLength(2000)),
			number(),
			boolean(),
			nullValue(),
			pipe(array(pipe(string(), maxLength(500))), maxLength(200)),
		]),
	),
	refineWith((fields: Record<string, string | number | boolean | null | string[]>) =>
		Object.keys(fields).length <= 50 ? null : "At most 50 fields",
	),
);
export type Metadata = v.InferOutput<typeof metadata>;

/**
 * zod's `z.url({ protocol: /^https$/ })` without `normalize`. zod read the text trimmed as a link,
 * kept it trimmed and without tabs or line breaks when it was a link of any protocol, then checked
 * the protocol, and the length after: `keepLink`, then `httpsLink`, before the length.
 */
const linkOf = (text: string) => URL.parse(text.trim());
/** The URL parser drops these wherever they are, and zod dropped them from the link it kept. */
const TAB_OR_NEWLINE = /[\t\n\r]/g;
const keepLink = v.transform((text: string) =>
	linkOf(text) ? text.trim().replace(TAB_OR_NEWLINE, "") : text,
);
const httpsLink = v.rawCheck<string>(({ dataset, addIssue }) => {
	if (dataset.issues) return;
	const url = linkOf(dataset.value);
	if (url?.protocol === "https:") return;
	addIssue({ message: "Invalid URL", expected: zodUrlExpected(url ? /^https$/ : undefined) });
});

export const repositoryInput = object({
	provider: picklist(REPOSITORY_PROVIDERS),
	/** The provider's own id, which survives renames and transfers. */
	externalId: pipe(string(), minLength(1), maxLength(100)),
	/** What reaches it, which the registry scans it through: a GitHub App installation or a GitLab connection. */
	installationId: pipe(string(), minLength(1), maxLength(100)),
	owner: pipe(string(), minLength(1), maxLength(255)),
	name: pipe(string(), minLength(1), maxLength(255)),
	/** Its page, for a GitLab, which may be self-managed. */
	webUrl: v.optional(v.nullable(pipe(string(), keepLink, httpsLink, maxLength(1000))), null),
	defaultBranch: pipe(string(), minLength(1), maxLength(255)),
	private: boolean(),
});
export type RepositoryInput = v.InferInput<typeof repositoryInput>;

/** Repositories the registry syncs at once: those of a provider's answer. */
export const repositoryInputs = pipe(array(repositoryInput), maxLength(1000));

/** An installation's or a connection's repositories, each of which must name it. */
export function installationRepositories(installation: string) {
	return pipe(
		array(
			pipe(
				repositoryInput,
				refineWith((input: v.InferOutput<typeof repositoryInput>) =>
					input.installationId === installation ? null : "Invalid input",
				),
			),
		),
		maxLength(5000),
	);
}

/** Longest file text a scan may carry. Agent configuration is far smaller. */
export const MAX_FILE_LENGTH = 1_000_000;

/**
 * One file of an asset. Binary and very large files can be given by `blob` and `size` alone,
 * which is enough to see that they changed.
 */
const scannedFileFields = object({
	/**
	 * Relative to the asset's directory: the asset's `path` when it is a directory, such as a
	 * skill, and that path's parent when it is a file. The same skill or `CLAUDE.md` in two
	 * repositories then has the same files, wherever it sits. A plugin at the repository root
	 * is the exception; see `repositoryPathOf`.
	 */
	path: repositoryPath,
	content: v.optional(pipe(string(), maxLength(MAX_FILE_LENGTH))),
	/** Git's id for the content. The registry checks it when `content` is given too. */
	blob: v.optional(gitObjectId),
	/** In bytes. */
	size: v.optional(pipe(integer(), minValue(0))),
});
export const scannedFile = pipe(
	scannedFileFields,
	refineWith((file: v.InferOutput<typeof scannedFileFields>) =>
		file.content !== undefined || (file.blob !== undefined && file.size !== undefined)
			? null
			: "A file needs its content, or its blob and size",
	),
);
export type ScannedFile = v.InferOutput<typeof scannedFile>;

/**
 * A file a scan read, as the repository's tree has it: every file an adapter wants, which
 * includes every file a setup writes. Drift compares them with what a setup wrote there.
 */
export const scannedTreeFile = object({
	path: repositoryPath,
	blob: gitObjectId,
	/** In bytes. */
	size: pipe(integer(), minValue(0)),
	/** A symlink's blob holds the path it points to. */
	symlink: boolean(),
	/** The text, when the scan read it. The registry checks it against `blob`. */
	content: v.optional(pipe(string(), maxLength(MAX_FILE_LENGTH))),
});
export type ScannedTreeFile = v.InferOutput<typeof scannedTreeFile>;

/** Most files one scan may list. Agent configuration is far smaller. */
export const MAX_SCANNED_FILES = 10_000;

export const detectedAsset = object({
	kind: picklist(ASSET_KINDS),
	/**
	 * Identifies the asset across scans of one repository: its path, or a path and a name for
	 * part of a file, such as `.mcp.json#github` for one server.
	 */
	key: pipe(string(), minLength(1), maxLength(1200)),
	name: pipe(string(), minLength(1), maxLength(200)),
	description: v.nullable(pipe(string(), maxLength(2000))),
	/** The file or directory it was read from. */
	path: repositoryPath,
	/** What it is made of. For part of a file, the part's own text under the file's name. */
	files: pipe(array(scannedFile), minLength(1), maxLength(500)),
	metadata,
});
export type DetectedAsset = v.InferOutput<typeof detectedAsset>;

export const detectedAgent = object({
	runtime: picklist(REPOSITORY_RUNTIMES),
	/**
	 * Identifies the agent across scans, together with `runtime`: `main` for the coding agent
	 * itself, or the path of a subagent's definition.
	 */
	key: pipe(string(), minLength(1), maxLength(1200)),
	name: pipe(string(), minLength(1), maxLength(200)),
	description: v.nullable(pipe(string(), maxLength(2000))),
	model: v.nullable(pipe(string(), maxLength(200))),
	/** The file that defines it, if one does. */
	path: v.nullable(repositoryPath),
	metadata,
	/** Keys of the assets in the same scan that this agent reads. */
	assets: pipe(array(string()), maxLength(5000)),
});
export type DetectedAgent = v.InferOutput<typeof detectedAgent>;

/**
 * Something a scan could not read, such as a settings file that is not valid JSON. `path` is null
 * for a problem with the repository as a whole, such as a tree too large to read whole.
 */
export const scanProblem = object({
	path: v.nullable(repositoryPath),
	message: pipe(string(), minLength(1), maxLength(500)),
});
export type ScanProblem = v.InferOutput<typeof scanProblem>;

/** Everything one scan found in a repository at one commit. */
const scanFields = object({
	commit: gitObjectId,
	/** When the scanner read the repository. A scan older than the last one applied is ignored. */
	scannedAt: pipe(integer(), minValue(0)),
	agents: pipe(array(detectedAgent), maxLength(500)),
	assets: pipe(array(detectedAsset), maxLength(5000)),
	problems: pipe(array(scanProblem), maxLength(100)),
	files: pipe(array(scannedTreeFile), maxLength(MAX_SCANNED_FILES)),
});
export const scanResult = pipe(
	scanFields,
	refineAll((scan: v.InferOutput<typeof scanFields>) => {
		const problems: Problem[] = [];
		const filePaths = new Set<string>();
		for (const [index, file] of scan.files.entries()) {
			if (filePaths.has(file.path)) {
				problems.push({ message: "Duplicate path", path: ["files", index, "path"] });
			}
			filePaths.add(file.path);
		}
		const assetKeys = new Set<string>();
		for (const [index, asset] of scan.assets.entries()) {
			if (assetKeys.has(asset.key)) {
				problems.push({ message: "Duplicate key", path: ["assets", index, "key"] });
			}
			assetKeys.add(asset.key);
			const paths = new Set<string>();
			for (const [at, file] of asset.files.entries()) {
				if (paths.has(file.path)) {
					problems.push({
						message: "Duplicate path",
						path: ["assets", index, "files", at, "path"],
					});
				}
				paths.add(file.path);
			}
		}
		const agentKeys = new Set<string>();
		for (const [index, agent] of scan.agents.entries()) {
			const key = `${agent.runtime}\0${agent.key}`;
			if (agentKeys.has(key)) {
				problems.push({ message: "Duplicate key", path: ["agents", index, "key"] });
			}
			agentKeys.add(key);
			for (const [at, assetKey] of agent.assets.entries()) {
				if (!assetKeys.has(assetKey)) {
					problems.push({
						message: "No asset in this scan has this key",
						path: ["agents", index, "assets", at],
					});
				}
			}
		}
		return problems;
	}),
);
export type ScanResult = v.InferOutput<typeof scanResult>;

/** A project's name and description, as `projectInput` checks them. */
const projectFields = {
	name: pipe(string(), v.trim(), minLength(1), maxLength(100)),
	description: v.pipe(
		v.nullable(pipe(string(), v.trim(), maxLength(2000))),
		v.transform((description: string | null) => description || null),
	),
};

export const projectInput = object(projectFields);
export type ProjectInput = v.InferInput<typeof projectInput>;

export const projectPatch = object({
	name: v.optional(projectFields.name),
	description: v.optional(projectFields.description),
});
export type ProjectPatch = v.InferInput<typeof projectPatch>;

/**
 * Where "Add to library" puts a repository asset: a new library asset with this name, or a new
 * version of a library asset of the same kind.
 */
export const libraryTarget = union([
	object({ name: pipe(string(), v.trim(), minLength(1), maxLength(200)) }),
	object({ libraryAssetId: registryRowId }),
]);
export type LibraryTarget = v.InferInput<typeof libraryTarget>;

/**
 * Most characters of text a person may write or save in the app. The registry keeps text of up to
 * 256 KiB; a character takes at least one byte, so the registry also checks the bytes.
 */
export const MAX_WRITTEN_LENGTH = 256 * 1024;

/** The kinds a person can write in the app: one text file each. */
export const WRITTEN_ASSET_KINDS = ["instructions", "prompt", "skill"] as const;

/** An asset typed into the library, with no repository behind it. */
export const writtenAssetInput = object({
	kind: picklist(WRITTEN_ASSET_KINDS),
	name: pipe(string(), v.trim(), minLength(1), maxLength(200)),
	text: pipe(string(), minLength(1), maxLength(MAX_WRITTEN_LENGTH)),
});
export type WrittenAssetInput = v.InferInput<typeof writtenAssetInput>;

/** New text for some files of a library asset; the files not listed keep their text. */
const FILE_TWICE = "A file is listed twice";
/** A library asset's files: each path once, with at most `MAX_WRITTEN_LENGTH` of text. */
const assetFiles = pipe(
	array(object({ path: repositoryPath, content: pipe(string(), maxLength(MAX_WRITTEN_LENGTH)) })),
	minLength(1),
	maxLength(500),
	refineWith((files: { path: string; content: string }[]) =>
		new Set(files.map((file) => file.path)).size === files.length ? null : FILE_TWICE,
	),
);
export const libraryEditInput = object({ libraryAssetId: registryRowId, files: assetFiles });
export type LibraryEditInput = v.InferInput<typeof libraryEditInput>;
/** The coding agents a setup configures, kept in the order of `SETUP_RUNTIMES`. */
const CHOOSE_RUNTIME = "Choose at least one coding agent";
const keptInOrder = (chosen: SetupRuntime[]) =>
	SETUP_RUNTIMES.filter((runtime) => chosen.includes(runtime));

const setupFields = {
	...projectFields,
	runtimes: pipe(
		array(picklist(SETUP_RUNTIMES)),
		minLength(1, CHOOSE_RUNTIME),
		maxLength(SETUP_RUNTIMES.length),
		v.transform(keptInOrder),
	),
};
export const setupInput = object(setupFields);
export type SetupInput = v.InferInput<typeof setupInput>;

/** A setup's library assets, each pinned to one of its versions. */
const PINNED_TWICE = "An asset can be pinned once";
export const setupPins = pipe(
	array(object({ assetId: registryRowId, version: pipe(integer(), gtValue(0)) })),
	maxLength(200),
	refineWith((pins: { assetId: string; version: number }[]) =>
		new Set(pins.map((pin) => pin.assetId)).size === pins.length ? null : PINNED_TWICE,
	),
);
export type SetupPins = v.InferInput<typeof setupPins>;

/**
 * A setup kept as plain files: this is its `setup.json`, next to the files of its assets.
 * Ready-made setups ship this way, and the CLI reads one from disk.
 */
const ASK_URL_ONLY = "Only an MCP server has an address to ask for";
/** A setup asset's name, description and fields, as a manifest and an import give them. */
const assetName = pipe(string(), v.trim(), minLength(1), maxLength(200));
const assetDescription = v.optional(v.nullable(pipe(string(), v.trim(), maxLength(2000))), null);
type NamedAsset = { kind: string; name: string };
/** "Another skill is named …" for each asset after the first of its kind and name. */
function sameNames(assets: readonly NamedAsset[]): Problem[] {
	const seen = new Set<string>();
	return assets.flatMap((asset, index) => {
		const key = `${asset.kind}\0${asset.name}`;
		const twice = seen.has(key);
		seen.add(key);
		return twice
			? [
					{
						message: `Another ${asset.kind} is named ${asset.name}`,
						path: ["assets", index, "name"],
					},
				]
			: [];
	});
}

const manifestFields = object({
	...setupFields,
	description: assetDescription,
	assets: pipe(
		array(
			object({
				kind: picklist(ASSET_KINDS),
				name: assetName,
				description: assetDescription,
				/**
				 * A file or a folder, relative to `setup.json`. A folder's files keep their paths
				 * below it, as a skill's do; a file stands alone under its own name.
				 */
				path: repositoryPath,
				metadata: v.optional(metadata, {}),
				/**
				 * For an MCP server whose address differs from one install to the next, such as a
				 * self-hosted one: what to ask for. The file holds an example address, and whoever
				 * adds the setup gives theirs in its place.
				 */
				askUrl: v.optional(pipe(string(), v.trim(), minLength(1), maxLength(200))),
			}),
		),
		minLength(1),
		maxLength(200),
	),
});
export const setupManifest = pipe(
	manifestFields,
	refineAll((manifest: v.InferOutput<typeof manifestFields>) => {
		const problems: Problem[] = [];
		const names = sameNames(manifest.assets);
		for (const [index, asset] of manifest.assets.entries()) {
			if (asset.askUrl !== undefined && asset.kind !== "mcp-server") {
				problems.push({ message: ASK_URL_ONLY, path: ["assets", index, "askUrl"] });
			}
			problems.push(...names.filter((problem) => problem.path?.[1] === index));
		}
		return problems;
	}),
);
export type SetupManifest = v.InferOutput<typeof setupManifest>;

/**
 * A setup to add to the library and create in one step, with its assets' files: what a ready-made
 * setup folder holds once it is read. Each asset becomes a library asset, or a version of the one
 * with the same kind and name, and the setup pins those versions.
 */
const emptyAsNull = v.transform((description: string | null) => description || null);
const importFields = object({
	...setupFields,
	description: v.pipe(assetDescription, emptyAsNull),
	assets: pipe(
		array(
			object({
				kind: picklist(ASSET_KINDS),
				name: assetName,
				description: v.pipe(assetDescription, emptyAsNull),
				metadata: v.optional(metadata, {}),
				files: assetFiles,
			}),
		),
		minLength(1),
		maxLength(200),
	),
});
export const setupImportInput = pipe(
	importFields,
	refineAll((input: v.InferOutput<typeof importFields>) => sameNames(input.assets)),
);
export type SetupImportInput = v.InferInput<typeof setupImportInput>;

/** Most members a team has, and most edges between them. */
export const MAX_TEAM_MEMBERS = 50;
export const MAX_TEAM_EDGES = 200;

/**
 * zod's twin of `registryRowId` (review-continuation.ts), for the zod objects that still hold a
 * row id: the registry's outside-task and trigger-delivery objects. It goes when they move
 * (AGT-391).
 */
export const registryId = z.string().min(1).max(64);

/** A team's name and description. */
export const teamInput = projectInput;
export type TeamInput = v.InferInput<typeof teamInput>;

/** A new team, with the agent run by Gateweave that leads it and is its first member. */
export const newTeamInput = object({ ...projectFields, lead: registryRowId });
export type NewTeamInput = v.InferInput<typeof newTeamInput>;

const MEMBER_TWICE = "A member is listed twice";
const EDGE_TWICE = "An edge is listed twice";
type TeamMember = { kind: (typeof TEAM_MEMBER_KINDS)[number]; id: string };
type TeamEdge = { from: string; to: string; kind: (typeof TEAM_EDGE_KINDS)[number] };

/**
 * Who is in a team and who may reach whom. The lead is one of its agents. A member is named by
 * its id, an agent's or a team's, and an edge goes from one member to another.
 */
export const teamGraphInput = pipe(
	object({
		lead: registryRowId,
		members: pipe(
			array(object({ kind: picklist(TEAM_MEMBER_KINDS), id: registryRowId })),
			minLength(1),
			maxLength(MAX_TEAM_MEMBERS, `A team can have up to ${MAX_TEAM_MEMBERS} members`),
			refineWith((members: TeamMember[]) =>
				new Set(members.map((member) => member.id)).size === members.length ? null : MEMBER_TWICE,
			),
		),
		edges: pipe(
			array(object({ from: registryRowId, to: registryRowId, kind: picklist(TEAM_EDGE_KINDS) })),
			maxLength(MAX_TEAM_EDGES, `A team can have up to ${MAX_TEAM_EDGES} edges`),
			refineWith((edges: TeamEdge[]) =>
				new Set(edges.map((edge) => `${edge.from} ${edge.to} ${edge.kind}`)).size === edges.length
					? null
					: EDGE_TWICE,
			),
		),
	}),
	refineAll(
		({ lead, members, edges }: { lead: string; members: TeamMember[]; edges: TeamEdge[] }) => {
			const kinds = new Map(members.map((member) => [member.id, member.kind]));
			const problems: Problem[] = [];
			if (kinds.get(lead) !== "agent") {
				problems.push({ message: "The lead is one of the team's agents", path: ["lead"] });
			}
			for (const edge of edges) {
				if (edge.from === edge.to) {
					problems.push({ message: "An edge goes from one member to another", path: ["edges"] });
				} else if (!kinds.has(edge.from) || !kinds.has(edge.to)) {
					problems.push({ message: "An edge goes between members of the team", path: ["edges"] });
				}
			}
			return problems;
		},
	),
);
export type TeamGraphInput = v.InferInput<typeof teamGraphInput>;

/**
 * A model provider's key, as an owner or admin pastes it. Keys are printable ASCII with no
 * spaces; trimming forgives the newline a copy often brings along.
 */
export const providerKeyInput = object({
	provider: picklist(KEYED_PROVIDERS),
	key: pipe(
		string(),
		v.trim(),
		minLength(8, "That is too short to be a key"),
		maxLength(1000, "That is too long to be a key"),
		matching(/^[\x21-\x7e]+$/, "A key has no spaces or special characters"),
	),
});
export type ProviderKeyInput = v.InferInput<typeof providerKeyInput>;

/** Who saved a key, by name or email, as the registry records it. */
export const keyAddedBy = pipe(string(), v.trim(), minLength(1), maxLength(200));

/**
 * The workspace's daily and monthly caps on model use with its own provider keys, in US dollars
 * as typed. Empty means no cap; a value that is not a number is kept and allows nothing, so a
 * typo never lifts a cap.
 */
export const modelKeyCapsInput = object({
	daily: pipe(string(), v.trim(), maxLength(100)),
	monthly: pipe(string(), v.trim(), maxLength(100)),
});
export type ModelKeyCapsInput = v.InferInput<typeof modelKeyCapsInput>;

/**
 * Connecting a GitLab, gitlab.com or a self-managed one, with an access token an owner or admin
 * pastes: a project, group or personal token that can read the API and the repositories.
 */
const GITLAB_URL = "Enter the GitLab's address, starting with https://, such as https://gitlab.com";
const GITLAB_PLAIN = "Enter only the GitLab's address, without a token or a query";
const GITLAB_URL_LENGTH = 500;
const HTTPS_ONLY = /^https$/;

/**
 * zod's `z.url({ protocol: /^https$/, normalize: true })` in a pipe after the address's length: the
 * link the URL parser reads, whose protocol is https, kept as the parser writes it. Every problem
 * with it has the one message. zod's pipe never read a text over its length as a link.
 */
const gitlabUrl = v.rawCheck<string>(({ dataset, addIssue }) => {
	if (dataset.issues) return;
	const url = URL.parse(dataset.value);
	if (url?.protocol !== "https:") {
		addIssue({ message: GITLAB_URL, expected: zodUrlExpected(url ? HTTPS_ONLY : undefined) });
	}
});

/**
 * zod's `.refine` after that pipe: it ran after a problem with the link, on the link as the parser
 * wrote it, or on the text when it was no link; it did not run on a text over its length.
 */
const gitlabPlain = refineWith((text: string) => {
	if (text.length > GITLAB_URL_LENGTH) return null;
	const url = URL.parse(text)?.href ?? text;
	return /^https:\/\/[^/]*@/i.test(url) || /[?#]/.test(url) ? GITLAB_PLAIN : null;
});

export const gitlabConnectionInput = object({
	baseUrl: pipe(
		string(),
		v.trim(),
		maxLength(GITLAB_URL_LENGTH),
		gitlabUrl,
		gitlabPlain,
		v.transform((text) => (URL.parse(text) as URL).href.replace(/\/+$/, "")),
	),
	token: pipe(
		string(),
		v.trim(),
		minLength(8, "That is too short to be a token"),
		maxLength(500, "That is too long to be a token"),
		matching(/^[\x21-\x7e]+$/, "A token has no spaces or special characters"),
	),
});
export type GitLabConnectionInput = v.InferInput<typeof gitlabConnectionInput>;

/** The part of GitLab's push event a scan needs. */
export const gitlabPush = object({
	object_kind: v.literal("push"),
	ref: string(),
	after: string(),
	project: object({ id: number(), default_branch: string() }),
});

/** Most tools a check or pin keeps, and the longest tool name and check description kept. */
export const MCP_CHECK_LIMITS = { tools: 200, name: 200, description: 500 };

/** The longest pinned description and schema, and the most one observation may hold altogether. */
export const MCP_TOOL_PIN_LIMITS = { description: 2000, schema: 10_000, total: 100_000 };

/** Canonical JSON of one schema object, bounded so an untrusted server cannot fill the registry. */
const mcpSchemaText = pipe(
	string(),
	minLength(2),
	maxLength(MCP_TOOL_PIN_LIMITS.schema),
	refineWith((text: string) => {
		try {
			const parsed: unknown = JSON.parse(text);
			return typeof parsed === "object" &&
				parsed !== null &&
				!Array.isArray(parsed) &&
				canonicalJson(parsed) === text
				? null
				: "A tool schema is not canonical JSON";
		} catch {
			return "A tool schema is not canonical JSON";
		}
	}),
);

/** A tool definition as the registry pins it. */
export const mcpToolDefinition = object({
	name: pipe(string(), minLength(1), maxLength(MCP_CHECK_LIMITS.name)),
	description: pipe(string(), maxLength(MCP_TOOL_PIN_LIMITS.description)),
	inputSchema: mcpSchemaText,
	outputSchema: v.nullable(mcpSchemaText),
});
export type McpToolDefinitionInput = v.InferOutput<typeof mcpToolDefinition>;

/** The tools a check or an observation found: each named once, and small enough to pin. */
const observedTools = () =>
	pipe(
		array(mcpToolDefinition),
		maxLength(MCP_CHECK_LIMITS.tools),
		refineWith((tools: McpToolDefinition[]) =>
			new Set(tools.map((tool) => tool.name)).size === tools.length
				? null
				: "A tool is offered twice",
		),
		refineWith((tools: McpToolDefinition[]) =>
			mcpToolDefinitionsSize(tools) <= MCP_TOOL_PIN_LIMITS.total
				? null
				: "The tool definitions are too large to pin",
		),
	);

/** The tool definitions one observation of one server version carries. */
export const mcpToolObservation = object({
	assetId: pipe(string(), minLength(1), maxLength(64)),
	version: pipe(integer(), gtValue(0)),
	tools: observedTools(),
});
export type McpToolObservationInput = v.InferInput<typeof mcpToolObservation>;

/** A tool of an MCP server, by the name the server gives it. */
const toolName = pipe(
	string(),
	v.trim(),
	minLength(1, "A tool name cannot be empty"),
	maxLength(MCP_CHECK_LIMITS.name, "A tool name is too long"),
	matching(/^[^\s\p{Cc}]+$/u, "A tool name has no spaces or control characters"),
);

const chosenTools = pipe(
	array(toolName),
	minLength(1, "Choose at least one tool, or allow all of them"),
	maxLength(
		MCP_CHECK_LIMITS.tools,
		`An agent can use up to ${MCP_CHECK_LIMITS.tools} tools of a server`,
	),
	check((tools: string[]) => new Set(tools).size === tools.length, "A tool is chosen twice"),
);

/**
 * The tools of a pinned MCP server an agent may use, by the name the server gives them. Null is
 * every tool the server offers; a list is only those, which keeps an agent that reads untrusted
 * text down to what its job needs.
 */
export const mcpToolAllowlist = v.optional(v.nullable(chosenTools), null);

/** Most MCP servers one agent run by Gateweave uses. */
export const MAX_AGENT_MCP_SERVERS = 10;

/** A library asset pinned to one of its versions. */
const assetPin = {
	assetId: pipe(string(), minLength(1), maxLength(64)),
	version: pipe(integer(), gtValue(0)),
};

/**
 * Moving one pin of an agent run by Gateweave (its instructions, its environment set or one of
 * its MCP servers) to another version of the asset it pins. It names the pin alone, so nothing
 * else of the agent can change with it, as a whole definition sent back could.
 */
export const agentPinInput = object(assetPin);
export type AgentPinInput = v.InferInput<typeof agentPinInput>;

const MODEL_ID = /^[\x21-\x7e]+$/;
const CHOOSE_MODEL = "Choose a model";
const MODEL_ID_CHARACTERS = "A model id has no spaces or special characters";

/** The provider's id for the model, as its models API lists it (`@cf/…` for Workers AI). */
export const agentModelId = pipe(
	string(),
	v.trim(),
	minLength(1, CHOOSE_MODEL),
	maxLength(200),
	matching(MODEL_ID, MODEL_ID_CHARACTERS),
);

const MCP_SERVERS = `An agent can use up to ${MAX_AGENT_MCP_SERVERS} MCP servers`;
const SERVER_TWICE = "An MCP server is chosen twice";
const eachServerOnce = <T extends { assetId: string }>(pins: T[]) =>
	new Set(pins.map((pin) => pin.assetId)).size === pins.length;

const allowedTarget = pipe(
	string(),
	v.trim(),
	minLength(1),
	maxLength(512),
	v.rawTransform<string, string>(({ dataset, addIssue, NEVER }) => {
		const target = normalizeAllowedTarget(dataset.value);
		if (target !== null) return target;
		addIssue({ message: "Enter an email address, @domain or host" });
		return NEVER;
	}),
);
const allowedTargets = pipe(
	array(allowedTarget),
	maxLength(100, "An agent may have up to 100 allowed targets"),
);

/**
 * An agent defined in the app and run by Gateweave: the model it calls with the workspace's key
 * for that provider (Workers AI needs none), and what it always reads, a library asset pinned to
 * a version (one of `INSTRUCTION_KINDS`). Each field after `instructions` has a default for a new
 * agent; a full edit sends them all (`agentDefinitionUpdate`).
 */
const agentFields = {
	...projectFields,
	provider: picklist(MODEL_PROVIDERS),
	model: agentModelId,
	instructions: v.nullable(object(assetPin)),
	/** An environment set (an `env-set` library asset) pinned to a version; none by default. */
	environment: v.nullable(object(assetPin)),
	/** MCP servers (`mcp-server` library assets) whose tools it uses, each pinned to a version. */
	mcpServers: pipe(
		array(object({ ...assetPin, tools: v.nullable(chosenTools) })),
		maxLength(MAX_AGENT_MCP_SERVERS, MCP_SERVERS),
		check(eachServerOnce, SERVER_TWICE),
	),
	/**
	 * Whether its turns have a sandbox, where they run commands and edit files. A server that runs
	 * no sandboxes keeps the choice and refuses the agent's turns.
	 */
	sandbox: boolean(),
	/**
	 * A repository of the workspace's, linked through its GitHub App, that the sandbox checks out
	 * for each conversation. Only an agent with a sandbox has one.
	 */
	repositoryId: v.nullable(pipe(string(), minLength(1), maxLength(64))),
	/**
	 * What takes its turns: Gateweave's own loop, or Claude Code in its sandbox. Its rules (a
	 * sandbox, an Anthropic model, no MCP servers for Claude Code) are the registry's to enforce.
	 */
	engine: picklist(AGENT_ENGINES),
	/**
	 * Whether its turns can write to the workspace's memory and recall from it (`./memory.ts`), so
	 * an agent made before memory existed has none until someone turns it on.
	 */
	memory: boolean(),
	/**
	 * Whether its turns work on its repository's files without a sandbox (`./files.ts`): they read
	 * and edit them and open pull requests, and run nothing. What it needs besides no sandbox (a
	 * repository, Gateweave's own loop) the registry enforces, since it knows the repository. No
	 * form offers it yet.
	 */
	files: boolean(),
	/**
	 * Whether an MCP client may hand it tasks from outside the app (`run_agent` and `get_run` on
	 * /mcp), which spends the workspace's budget, so an agent made before the setting existed takes
	 * no outside tasks until someone turns it on.
	 */
	outsideTasks: boolean(),
	allowedTargets,
	anyTarget: boolean(),
};

/** What a new agent is given for a field it was sent without. */
const agentDefaults = {
	environment: v.optional(agentFields.environment, null),
	// A server sent without its tools may use every one of them.
	mcpServers: v.optional(
		pipe(
			array(object({ ...assetPin, tools: mcpToolAllowlist })),
			maxLength(MAX_AGENT_MCP_SERVERS, MCP_SERVERS),
			check(eachServerOnce, SERVER_TWICE),
		),
		() => [],
	),
	sandbox: v.optional(agentFields.sandbox, false),
	repositoryId: v.optional(agentFields.repositoryId, null),
	engine: v.optional(agentFields.engine, "gateweave"),
	memory: v.optional(agentFields.memory, false),
	files: v.optional(agentFields.files, false),
	outsideTasks: v.optional(agentFields.outsideTasks, false),
	allowedTargets: v.optional(agentFields.allowedTargets, () => []),
	anyTarget: v.optional(agentFields.anyTarget, false),
};

/** A new agent's fields, those it was sent without given their defaults. */
export const agentDefinitionFields = object({ ...agentFields, ...agentDefaults });

/** An agent has `files`, a sandbox or neither, never both: the one rule that needs only the input. */
const filesOrSandbox = <T extends { files: boolean; sandbox: boolean }>(agent: T) =>
	!(agent.files && agent.sandbox);

/** An agent's definition as it is saved. */
export const agentDefinitionInput = pipe(
	agentDefinitionFields,
	refine(filesOrSandbox, FILES_WITH_SANDBOX, ["files"]),
);
export type AgentDefinitionInput = v.InferInput<typeof agentDefinitionInput>;
export type AgentDefinitionOutput = v.InferOutput<typeof agentDefinitionInput>;

/** A full edit must carry every saved field; creation alone supplies defaults. */
export const agentDefinitionUpdate = pipe(
	object(agentFields),
	refine(filesOrSandbox, FILES_WITH_SANDBOX, ["files"]),
);
export type AgentDefinitionUpdate = v.InferInput<typeof agentDefinitionUpdate>;

/** The one file of an MCP server written in the app, in the format Claude Code reads. */
export const MCP_SERVER_FILE = ".mcp.json";

/**
 * A header value that names a variable of the agent's environment set, with any text before it:
 * `Bearer ${API_TOKEN}`. A header never holds a secret itself, so none lands in a file.
 */
export const MCP_HEADER_VALUE = /^[^$]*\$\{[A-Z_][A-Z0-9_]*\}$/;

/** A plain-HTTP address on the machine itself, for local development. */
const LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/;

const MCP_URL = "Enter the server's full URL, starting with https://";
const MCP_HTTPS = "The URL must start with https://";
const MCP_PLAIN = "Send credentials and settings as headers, not in the URL";
const HTTP_PROTOCOL = /^https?$/;

/**
 * A remote MCP server's address: https, or http on the machine itself. Credentials and settings
 * go in headers, so it has no user, query or fragment. As zod's
 * `z.url({ protocol: /^https?$/, normalize: true })` and its two refines: they ran on the address
 * the URL parser wrote, or on the text when it read none, and each said its own problem.
 */
export const mcpServerUrl = pipe(
	string(),
	v.trim(),
	maxLength(2000),
	v.rawCheck<string>(({ dataset, addIssue }) => {
		// zod's pipe stopped at a text over its length; it never read it as an address.
		if (dataset.issues) return;
		const text = dataset.value as string;
		const url = URL.parse(text);
		const read = url?.protocol === "http:" || url?.protocol === "https:";
		if (!read) {
			addIssue({ message: MCP_URL, expected: zodUrlExpected(url ? HTTP_PROTOCOL : undefined) });
		}
		const written = url?.href ?? text;
		if (!(written.startsWith("https://") || LOOPBACK.test(written))) {
			addIssue({ message: MCP_HTTPS });
		}
		if (/^[a-z]+:\/\/[^/]*@/i.test(written) || /[?#]/.test(written)) {
			addIssue({ message: MCP_PLAIN });
		}
	}),
	v.transform((text) => (URL.parse(text) as URL).href),
);

/** The address mcpServerUrl keeps, or its first problem: for a reader that shows one. */
export function readMcpServerUrl(value: unknown): { url: string } | { problem: string } {
	const result = v.safeParse(mcpServerUrl, value);
	return result.success ? { url: result.output } : { problem: result.issues[0].message };
}

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const headerName = pipe(
	string(),
	v.trim(),
	minLength(1),
	maxLength(100),
	matching(HEADER_NAME, "A header's name has no spaces or symbols"),
);
const headerTwice = <T extends { name: string }>(headers: T[]) =>
	new Set(headers.map((header) => header.name.toLowerCase())).size === headers.length
		? null
		: "A header is set twice";
const headerList = <T extends v.GenericSchema<unknown, { name: string }>>(item: T, most: number) =>
	v.optional(pipe(array(item), maxLength(most), refineWith(headerTwice)), () => []);

/** An MCP server written in the app: reached over the network, so an agent run by Gateweave can use it. */
const mcpServerFields = {
	name: pipe(string(), v.trim(), minLength(1), maxLength(200)),
	transport: picklist(["http", "sse"]),
	url: mcpServerUrl,
	headers: headerList(
		object({
			name: headerName,
			value: pipe(
				string(),
				v.trim(),
				maxLength(1000),
				// biome-ignore lint/suspicious/noTemplateCurlyInString: the reference people write
				matching(MCP_HEADER_VALUE, "A header's value names a variable, as in Bearer ${API_TOKEN}"),
			),
		}),
		20,
	),
};
export const mcpServerInput = object(mcpServerFields);
export type McpServerInput = v.InferInput<typeof mcpServerInput>;

/**
 * New settings for an MCP server in the library; saved as its next version if they differ. Its
 * name stays: the name is how setups write it and how its tools are named.
 */
const { name: _name, ...mcpServerSettings } = mcpServerFields;
export const mcpServerEditInput = object({
	...mcpServerSettings,
	assetId: pipe(string(), minLength(1), maxLength(64)),
});
export type McpServerEditInput = v.InferInput<typeof mcpServerEditInput>;

/**
 * Where the workspace's run traces go over OpenTelemetry: an OTLP/HTTP endpoint, such as
 * `https://api.honeycomb.io`, to which `/v1/traces` is added unless it ends with it, and the
 * headers it takes, such as an API key. The headers are sealed when stored, and pages see only
 * their names.
 */
export const telemetryInput = object({
	endpoint: mcpServerUrl,
	headers: headerList(
		object({
			name: headerName,
			value: pipe(
				string(),
				v.trim(),
				minLength(1, "Enter the header's value"),
				maxLength(4000, "That value is too long"),
				matching(/^[\x20-\x7e]+$/, "A header's value is plain text"),
			),
		}),
		10,
	),
});
export type TelemetryInput = v.InferInput<typeof telemetryInput>;

/** How exporting a run's trace went, as the runtime reports it. */
export const telemetryExportResult = discriminatedUnion("ok", [
	object({ ok: v.literal(true) }),
	object({ ok: v.literal(false), error: pipe(string(), minLength(1), maxLength(500)) }),
]);
export type TelemetryExportResult = v.InferInput<typeof telemetryExportResult>;

/** The one file of an environment set, as the library stores it. */
export const ENV_FILE = "environment.json";

/** Most variables and secrets one environment set may hold, together. */
export const MAX_ENV_ENTRIES = 200;

/** Longest value, in characters, of a variable or a secret. */
export const MAX_ENV_VALUE_LENGTH = 10_000;

/** An environment variable's name, as shells and runtimes read it. */
export const envName = pipe(
	string(),
	maxLength(100),
	matching(
		/^[A-Z_][A-Z0-9_]*$/,
		"Names use capital letters, digits and underscores, and do not start with a digit",
	),
);

/**
 * An environment set's variables and the names of its secrets. A name is a variable or a secret,
 * never both, and a set holds at most MAX_ENV_ENTRIES of them.
 */
export const envSetContent = pipe(
	object({
		variables: record(envName, pipe(string(), maxLength(MAX_ENV_VALUE_LENGTH))),
		secrets: array(envName),
	}),
	refineAll((content: { variables: Record<string, string>; secrets: string[] }) => {
		const problems: Problem[] = [];
		const names = Object.keys(content.variables);
		if (names.length + content.secrets.length > MAX_ENV_ENTRIES) {
			problems.push({ message: `At most ${MAX_ENV_ENTRIES} variables and secrets` });
		}
		const seen = new Set(names);
		for (const [index, name] of content.secrets.entries()) {
			if (seen.has(name)) {
				problems.push({
					path: ["secrets", index],
					message: `${name} is listed twice: a name is a variable or a secret`,
				});
			}
			seen.add(name);
		}
		return problems;
	}),
);
export type EnvSetContent = v.InferOutput<typeof envSetContent>;

/** A new environment set: a library asset of kind `env-set`. */
export const envSetInput = intersect(
	envSetContent,
	object({ name: pipe(string(), v.trim(), minLength(1), maxLength(200)) }),
);
export type EnvSetInput = v.InferInput<typeof envSetInput>;

/** New content for an environment set; saved as its next version only if it differs. */
export const envSetEditInput = intersect(
	envSetContent,
	object({ assetId: pipe(string(), minLength(1), maxLength(64)) }),
);
export type EnvSetEditInput = v.InferInput<typeof envSetEditInput>;

/**
 * A secret's value, as an owner or admin types it. Only one trailing newline is dropped, the one
 * a paste often brings; spaces and other newlines may be part of the value.
 */
export const envSecretInput = object({
	assetId: pipe(string(), minLength(1), maxLength(64)),
	name: envName,
	value: pipe(
		string(),
		v.transform((value: string) => value.replace(/\r?\n$/, "")),
		minLength(1, "A value cannot be empty"),
		maxLength(MAX_ENV_VALUE_LENGTH),
	),
});
export type EnvSecretInput = v.InferInput<typeof envSecretInput>;

const tokenCount = () => pipe(integer(), minValue(0), maxValue(Number.MAX_SAFE_INTEGER));

const decisionCount = () => pipe(integer(), minValue(0), maxValue(1_000_000));
export const wouldRefuseCounts = object({
	total: decisionCount(),
	email: decisionCount(),
	url: decisionCount(),
	ip: decisionCount(),
});
export type WouldRefuseCounts = v.InferOutput<typeof wouldRefuseCounts>;

const byteCount = tokenCount;
/** A time in milliseconds since 1970, after it began. */
const moment = () => pipe(integer(), gtValue(0));

/** How one gateway MCP tool call ended, as metadata only: never its input, output or error text. */
export const toolCallReport = object({
	/** The trace span's id, which makes a retried report idempotent. */
	id: pipe(string(), minLength(1), maxLength(64)),
	server: pipe(string(), minLength(1), maxLength(200)),
	tool: pipe(string(), minLength(1), maxLength(200)),
	step: pipe(integer(), minValue(0), maxValue(10_000)),
	status: picklist(TOOL_CALL_STATUSES),
	startedAt: moment(),
	endedAt: v.nullable(moment()),
	inputBytes: byteCount(),
	outputBytes: v.nullable(byteCount()),
	/** The rule that decided the call, when one did; never its conditions. */
	ruleId: v.optional(v.nullable(pipe(string(), minLength(1), maxLength(64)))),
	ruleEffect: v.optional(v.nullable(picklist(["refuse", "allow"]))),
});
export type ToolCallReport = v.InferInput<typeof toolCallReport>;

export const TOOL_CALL_REPORT_CHUNK = 100;

/** One chunk of a run's tool-call report. Chunks stay small because a long run can make many calls. */
export const toolCallReportBatch = pipe(array(toolCallReport), maxLength(TOOL_CALL_REPORT_CHUNK));
export type ToolCallReportBatch = v.InferInput<typeof toolCallReportBatch>;

/** The statuses a run ends in: all but running. */
const ENDED_STATUSES = RUN_STATUSES.filter((status) => status !== "running") as [
	Exclude<RunStatus, "running">,
	...Exclude<RunStatus, "running">[],
];

/** How a run ended, as the runtime reports it to the registry. */
export const runFinish = object({
	status: picklist(ENDED_STATUSES),
	/** Why it failed, in the app's words; never a provider's message. */
	error: v.nullable(pipe(string(), maxLength(500))),
	/** Model requests it made. */
	steps: pipe(integer(), minValue(0), maxValue(10_000)),
	inputTokens: tokenCount(),
	outputTokens: tokenCount(),
	/** Input read from the provider's cache, counted in `inputTokens` too. */
	cachedInputTokens: tokenCount(),
	/** Estimated cost in millionths of a dollar; null when a model it used has no prices. */
	cost: v.nullable(tokenCount()),
	endedAt: moment(),
});
export type RunFinish = v.InferInput<typeof runFinish>;

// A commit id: SHA-1, or SHA-256 once a repository moves to it.
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// GitHub's names: letters, digits, `-`, `_` and `.`, but never `.` or `..` alone.
const repositorySegment = /^(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/;

/** The pull request a run opened or pushed to, as the runtime reports it to the registry. */
export const runPullRequest = pipe(
	object({
		repository: pipe(
			string(),
			maxLength(201),
			check((value: string) => {
				const [owner = "", name = "", ...rest] = value.split("/");
				return rest.length === 0 && repositorySegment.test(owner) && repositorySegment.test(name);
			}, "Not a repository's owner/name"),
		),
		// For continuation admission only, from a confirmed GitHub write response for this head.
		repositoryExternalId: v.optional(canonicalGitHubId),
		number: pipe(integer(), gtValue(0), maxValue(Number.MAX_SAFE_INTEGER)),
		url: pipe(string(), maxLength(400)),
		// What a review of the run's work needs: the commit the run left, and whether and why the
		// pull request is a draft. Runs from before these were kept have none.
		head: v.optional(pipe(string(), matching(COMMIT_ID))),
		// The branch the run pushed, as GitHub's headRef names it. What a continuation after an
		// exact-head review is bound to; runs from before it was kept have none.
		branch: v.optional(
			pipe(
				string(),
				minLength(1),
				maxLength(255),
				check((value: string) => {
					// What `git check-ref-format --branch` refuses, so a stored value can be
					// matched exactly: `]` is fine, as git accepts it.
					if (
						value === "HEAD" ||
						value.startsWith("-") ||
						value.startsWith("/") ||
						value.endsWith("/") ||
						value.endsWith(".")
					)
						return false;
					if (value.includes("..") || value.includes("//") || value.includes("@{")) return false;
					for (const char of value) {
						const code = char.codePointAt(0) ?? 0;
						if (code <= 0x20 || code === 0x7f || "\\~^:?*[".includes(char)) return false;
					}
					for (const component of value.split("/")) {
						if (component.length === 0 || component.startsWith(".") || component.endsWith(".lock"))
							return false;
					}
					return true;
				}, "Not a branch name"),
			),
		),
		state: v.optional(picklist(["open", "closed", "merged"])),
		draft: v.optional(boolean()),
		draftReason: v.optional(pipe(string(), maxLength(2000))),
	}),
	// The app links to it, so it must be the pull request's page on GitHub and nothing else.
	refine(
		({ repository, number, url }: { repository: string; number: number; url: string }) =>
			url === `https://github.com/${repository}/pull/${number}`,
		"Not the pull request's page on GitHub",
		[],
	),
);
export type RunPullRequestInput = v.InferInput<typeof runPullRequest>;

/** Most runs one page of the Runs list shows. */
export const RUNS_PER_PAGE = 50;
export const TOOL_CALLS_PER_PAGE = 50;
export const TOOL_CALL_EXPORT_LIMIT = 5000;

export const toolCallCursor = object({
	startedAt: moment(),
	id: pipe(string(), minLength(1), maxLength(64)),
});
export type ToolCallCursor = v.InferInput<typeof toolCallCursor>;

/** Cross-run tool-call filters. `search` matches the agent, server or tool as contained text. */
export const toolCallFilter = object({
	search: v.optional(pipe(string(), v.trim(), maxLength(200))),
	status: v.optional(picklist(TOOL_CALL_STATUSES)),
	before: v.optional(toolCallCursor),
});
export type ToolCallFilter = v.InferInput<typeof toolCallFilter>;

/** Where a page of runs starts: right after this run, in the list's order. */
export const runCursor = object({
	startedAt: moment(),
	id: pipe(string(), minLength(1), maxLength(64)),
});
export type RunCursor = v.InferOutput<typeof runCursor>;

/**
 * How far one message to a team can go: how deep turns nest below the turn the message started,
 * how many turns one turn may start, and how many the message leads to in all. They keep a team
 * from running away with the workspace's keys, since reports may go in a circle.
 */
export const TEAM_TURN_LIMITS = { depth: 4, perTurn: 8, perMessage: 32 };

/** The edge a nested turn comes through, as the turn that takes it asks for it. */
export const turnVia = object({
	parentRunId: pipe(string(), minLength(1), maxLength(64)),
	/** The caller's span for the call, which the nested run points back to. */
	parentSpanId: pipe(string(), minLength(1), maxLength(64)),
	kind: picklist(TEAM_EDGE_KINDS),
	/** The team whose graph has the edge. */
	team: registryRowId,
	/** The member it goes to: an agent, or a team reached through its lead. */
	to: registryRowId,
});
export type TurnVia = v.InferInput<typeof turnVia>;

/** What checking an MCP server found: its tools, or why it could not be reached. */
export const mcpCheckResult = discriminatedUnion("ok", [
	object({ ok: v.literal(true), tools: observedTools() }),
	object({ ok: v.literal(false), error: pipe(string(), maxLength(1000)) }),
]);
export type McpCheckResult = v.InferOutput<typeof mcpCheckResult>;
