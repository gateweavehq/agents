/**
 * What pages send to the server functions whose validators moved to Valibot, made by a seeded
 * generator. validator-text.cases.json holds what the zod validators answered at b71246b, before
 * any of them moved (AGT-391): the exact error message TanStack Start built from their problems,
 * or the value the handler got.
 */
import {
	AGENT_ENGINES,
	KEYED_PROVIDERS,
	MEMORY_KINDS,
	MEMORY_SCOPES,
	MEMORY_STATES,
	MODEL_PROVIDERS,
} from "@gateweave/agents-model";
import {
	ASSET_IDS,
	ENV_NAMES,
	SECRETS as ENV_SECRETS,
	ENV_VALUES,
	SECRET_VALUES,
	SET_NAMES,
	VARIABLES,
} from "../../../../packages/model/test/env.corpus";
import { GITLAB_TOKENS, GITLAB_URLS } from "../../../../packages/model/test/gitlab.corpus";
import {
	edits,
	LIBRARY_ASSET_IDS,
	LIBRARY_NAMES,
	targets,
	WRITTEN_KINDS,
	WRITTEN_TEXTS,
} from "../../../../packages/model/test/library.corpus";
import { MCP_URLS } from "../../../../packages/model/test/mcp-server-url.corpus";
import { CAPS, KEY_PROVIDERS, KEYS } from "../../../../packages/model/test/provider-keys.corpus";
import { cursors, filters } from "../../../../packages/model/test/runs.corpus";
import { pinLists, RUNTIME_LISTS } from "../../../../packages/model/test/setups.corpus";
import {
	goodGraph,
	graphs,
	MEMBER_IDS as TEAM_MEMBER_IDS,
} from "../../../../packages/model/test/teams.corpus";
import {
	AGENT_KEYS,
	AGENT_NAMES,
	ENGINES,
	MODEL_IDS,
	PROVIDERS,
	IDS as TRACK_IDS,
	TRACK_URLS,
} from "../../../../packages/model/test/track.corpus";

let seed = 606;
function next(): number {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
	return seed / 2_147_483_648;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

export const INPUTS = [
	"workspaceSlug",
	"invitationId",
	"githubDisconnect",
	"memoryList",
	"memoryCreate",
	"memoryEdit",
	"memoryTarget",
	"wikiPage",
	"wikiStart",
	"repositoryChecksSave",
	"reviewContinuationConsent",
	"agentCreate",
	"agentUpdate",
	"agentPinMove",
	"reviewSetup",
	"triggerList",
	"triggerCreate",
	"triggerUpdate",
	"triggerDelete",
	"triggerSecretReplace",
	"triggerMailCreate",
	"mcpServerCreate",
	"mcpServerEdit",
	"telemetrySet",
	"trackTriage",
	"trackWork",
	"trackConnect",
	"trackSourceBegin",
	"trackSourceDisconnect",
	"trackSourceList",
	"providerKeySave",
	"modelKeyCapsSave",
	"providerKeyCheck",
	"envSetCreate",
	"envSetEdit",
	"envSecretSet",
	"envSecretRemove",
	"gitlabConnect",
	"gitlabConnectionAction",
	"teamCreate",
	"teamUpdate",
	"teamGraphSet",
	"projectCreate",
	"projectUpdate",
	"libraryAdd",
	"libraryWrite",
	"libraryEdit",
	"setupCreate",
	"setupUpdate",
	"setupPinsSet",
	"toolCalls",
	"runsPage",
	"registryRow",
	"registryBareRow",
	"providerPick",
	"assetRead",
	"projectRepositories",
	"versionDiff",
	"readyMadeSetup",
	"setupRepository",
	"agentChecks",
	"autoAccept",
	"toolPinAccept",
	"toolRuleList",
	"toolRuleCreate",
	"toolRuleEdit",
	"trackConnectedSearch",
	"agentsPageSearch",
	"chatConversation",
	"chatAgent",
	"chatTeam",
	"runRow",
	"runDraft",
	"runExpectation",
	"runVerify",
	"runReplay",
	"runExpectationLimit",
	"telemetrySlug",
	"telemetryRemove",
	"auditLog",
	"consentRequest",
	"oauthClientId",
	"codeReaderTarget",
	"codeReaderSubject",
] as const;
export type InputName = (typeof INPUTS)[number];
export type InputCase = { input: InputName; value: unknown };

const EMOJI = "\u{1F600}";
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const SLUGS: readonly unknown[] = ["acme", "", " ", EMOJI, ...OTHER];
const text = (n: number, char = "a") => char.repeat(n);
/** Text either side of a limit, counted in characters and in code points. */
const around = (limit: number): unknown[] => [
	text(limit),
	text(limit + 1),
	text(limit, EMOJI),
	text(limit + 1, EMOJI),
];
const REVISION = "0123456789abcdef0123456789abcdef";
const REVISIONS: readonly unknown[] = [
	REVISION,
	REVISION.toUpperCase(),
	REVISION.slice(1),
	`${REVISION}0`,
	` ${REVISION}`,
	"",
	5,
	null,
];
const IDS: readonly unknown[] = ["m-1", "", ...around(64), ...OTHER];
const KINDS: readonly unknown[] = [...MEMORY_KINDS, "", "Fact", ...OTHER];
const SCOPES: readonly unknown[] = [...MEMORY_SCOPES, "", "team", ...OTHER];
const MEMORY_TEXT: readonly unknown[] = [
	"Ship on Fridays",
	"  padded  ",
	"",
	"   ",
	...around(2000),
	` ${text(2000)} `,
	...OTHER,
];
const SOURCE_LABELS: readonly unknown[] = ["Notes", "", "  ", ...around(200), ...OTHER];
const SOURCE_URLS: readonly unknown[] = [
	"https://example.com/a",
	"  https://example.com/b  ",
	"http://example.com",
	"ftp://example.com",
	"https://",
	"not a link",
	"",
	`https://example.com/${text(1980)}`,
	`https://example.com/${text(1981)}`,
	...OTHER,
];
const TIMES: readonly unknown[] = [1, 0, -1, 1.5, 2 ** 53, Number.MAX_SAFE_INTEGER, ...OTHER];
const TOPIC_KEYS: readonly unknown[] = [
	"release:2026",
	"Release.Notes",
	"  key  ",
	"",
	"-dash-first",
	"has space",
	"ü",
	...around(120),
	...OTHER,
];

const REVIEWER_LISTS: readonly unknown[] = [
	[],
	["42"],
	["42", "7", "42"],
	["0"],
	["01"],
	["42", 7],
	[String(2 ** 64), "1".repeat(20), "1".repeat(21)],
	Array.from({ length: 20 }, (_, i) => String(i + 1)),
	Array.from({ length: 21 }, (_, i) => String(i + 1)),
	Array.from({ length: 21 }, () => "x"),
	...OTHER,
];

const FLAGS: readonly unknown[] = [true, false, "true", 1, null];
const PIN = (assetId: unknown, version: unknown) => ({ assetId, version });
const PINS: readonly unknown[] = [
	PIN("a-1", 1),
	PIN("a-1", 7),
	PIN("", 1),
	PIN(text(64), 1),
	PIN(text(65), 1),
	PIN(text(65, EMOJI), 1),
	PIN("a-1", 0),
	PIN("a-1", -1),
	PIN("a-1", 1.5),
	PIN("a-1", 2 ** 53),
	PIN("a-1", "1"),
	{ assetId: "a-1" },
	{ version: 1 },
	{},
	"a-1",
];
const server = (assetId: string, tools?: unknown) =>
	tools === undefined ? { assetId, version: 1 } : { assetId, version: 1, tools };
const many = (n: number, of: (i: number) => unknown) => Array.from({ length: n }, (_, i) => of(i));
const SERVERS: readonly unknown[] = [
	[],
	[server("s-1")],
	[server("s-1", null)],
	[server("s-1", ["search"])],
	[server("s-1", ["  search  "])],
	[server("s-1", [])],
	[server("s-1", [""])],
	[server("s-1", ["   "])],
	[server("s-1", ["has space"])],
	[server("s-1", ["tab\tname"])],
	[server("s-1", ["a", "a"])],
	[server("s-1", [text(200)])],
	[server("s-1", [text(201)])],
	[server("s-1", [text(201, EMOJI)])],
	[
		server(
			"s-1",
			many(200, (i) => `t${i}`),
		),
	],
	[
		server(
			"s-1",
			many(201, (i) => `t${i}`),
		),
	],
	[server("s-1", [5])],
	[server("s-1"), server("s-1")],
	[server("s-1"), server("s-2", ["x"])],
	many(10, (i) => server(`s-${i}`)),
	many(11, (i) => server(`s-${i}`)),
	many(11, () => server("s-1")),
	[PIN("", 0)],
	[null],
	...OTHER,
];
const TARGETS: readonly unknown[] = [
	[],
	["someone@example.com"],
	["@example.com"],
	["example.net"],
	["  EXAMPLE.net  "],
	["not a target!"],
	[""],
	["   "],
	[text(512)],
	[text(513)],
	many(100, (i) => `host${i}.example.net`),
	many(101, (i) => `host${i}.example.net`),
	many(101, () => "bad target"),
	[5],
	...OTHER,
];
const MODELS: readonly unknown[] = [
	"gpt-5",
	"@cf/meta/llama-4",
	"  gpt-5  ",
	"",
	"   ",
	"gpt 5",
	"gpt-é",
	...around(200),
	` ${text(200)} `,
	...OTHER,
];
const DESCRIPTIONS: readonly unknown[] = [
	"Reads code",
	"",
	"   ",
	"  pad  ",
	...around(2000),
	...OTHER,
];
const NAMES: readonly unknown[] = ["Reviewer", "  pad  ", "", "   ", ...around(100), ...OTHER];
/** Every field an agent's definition has, as an update must send them. */
const wholeAgent = (): Bag => ({
	name: "Reviewer",
	description: null,
	provider: MODEL_PROVIDERS[0],
	model: "gpt-5",
	instructions: PIN("a-1", 1),
	environment: null,
	mcpServers: [],
	sandbox: false,
	repositoryId: null,
	engine: AGENT_ENGINES[0],
	memory: false,
	files: false,
	outsideTasks: false,
	allowedTargets: [],
	anyTarget: false,
});
/** The fields of an agent and what each may be sent as, under `prefix`. */
const agentPools = (prefix: string): Record<string, readonly unknown[]> => ({
	[`${prefix}name`]: NAMES,
	[`${prefix}description`]: DESCRIPTIONS,
	[`${prefix}provider`]: [...MODEL_PROVIDERS, "", "OpenAI", ...OTHER],
	[`${prefix}model`]: MODELS,
	[`${prefix}instructions`]: PINS,
	[`${prefix}environment`]: PINS,
	[`${prefix}mcpServers`]: SERVERS,
	[`${prefix}sandbox`]: FLAGS,
	[`${prefix}repositoryId`]: IDS,
	[`${prefix}engine`]: [...AGENT_ENGINES, "", "other", ...OTHER],
	[`${prefix}memory`]: FLAGS,
	[`${prefix}files`]: FLAGS,
	[`${prefix}outsideTasks`]: FLAGS,
	[`${prefix}allowedTargets`]: TARGETS,
	[`${prefix}anyTarget`]: FLAGS,
});

const TRIGGER_TARGETS: readonly unknown[] = [
	{ kind: "team", teamId: "t-1" },
	{ kind: "agent" },
	{ kind: "team", agentId: "a-1" },
	{ kind: "other", agentId: "a-1" },
	{ kind: "agent", agentId: "" },
	{ kind: "agent", agentId: text(65) },
	{ kind: "agent", agentId: "a-1", teamId: "t-1" },
	{},
	"agent",
	...OTHER,
];
const EVENT_TYPES: readonly unknown[] = [
	null,
	["issue.created"],
	["issue.created", "issue.updated"],
	["issue.created", "issue.created"],
	["  issue.created  ", "issue.created"],
	[],
	[""],
	["   "],
	["issue created"],
	[text(100)],
	[text(101)],
	Array.from({ length: 20 }, (_, n) => `e.${n}`),
	Array.from({ length: 21 }, (_, n) => `e.${n}`),
	Array.from({ length: 21 }, () => "e"),
	["issue.created", 5],
	["", ""],
	["   ", "  "],
	[text(101), text(101)],
	["a b", "a b"],
	["a b", "a b", 5],
	"issue.created",
	...OTHER,
];
const SCHEDULES: readonly unknown[] = [
	null,
	{ cron: "0 9 * * 1-5", timeZone: "Europe/Istanbul" },
	{ cron: "*/5 * * * *", timeZone: "UTC" },
	{ cron: "* * * * *", timeZone: "UTC" },
	{ cron: "0 9 * *", timeZone: "UTC" },
	{ cron: "0 0 31 2 *", timeZone: "UTC" },
	{ cron: "0 9 * * 1-5", timeZone: "Mars/Base" },
	{ cron: "", timeZone: "" },
	{ cron: "  0 9 * * *  ", timeZone: " UTC " },
	{ cron: text(101), timeZone: "UTC" },
	{ cron: "0 9 * * *", timeZone: text(65) },
	{ cron: "0 9 * * *" },
	{ timeZone: "UTC" },
	{ cron: 5, timeZone: "UTC" },
	"0 9 * * *",
	[],
];
const LABELS: readonly unknown[] = [
	null,
	"bug",
	"  bug  ",
	"",
	"   ",
	text(100),
	text(101),
	...OTHER,
];
const ASSIGNEES: readonly unknown[] = [
	null,
	"m_1",
	"  m-1  ",
	"",
	"m 1",
	"m.1",
	text(64),
	text(65),
	...OTHER,
];
const ASSIGNEE_NAMES: readonly unknown[] = [
	null,
	"Ada",
	"  Ada  ",
	"",
	"  ",
	text(200),
	text(201),
	...OTHER,
];
const PER_DAY: readonly unknown[] = [1, 0, 50, 1000, 1001, 1.5, -1, "5", 2 ** 53, ...OTHER];
const TRIGGER_FLAGS: readonly unknown[] = [true, false, "true", 0, null, undefined];
const PROMPTS: readonly unknown[] = [
	"Summarize {{data.issue.title}}",
	"  padded  ",
	"",
	"   ",
	text(10_000),
	text(10_001),
	text(10_000, EMOJI),
	...OTHER,
];
const TRIGGER_NAMES: readonly unknown[] = ["  Nightly  ", "", "   ", ...around(80), ...OTHER];
const PIN_IDS: readonly unknown[] = [
	"w_1",
	"",
	"w 1",
	"w.1",
	text(64),
	text(65),
	text(64, EMOJI),
	...OTHER,
];
/** A reference to a variable of the environment, as an MCP header's value names one. */
const ref = (name: string, before = "Bearer ") => [before, "$", "{", name, "}"].join("");
const header = (name: unknown, value: unknown) => ({ name, value });
const MCP_HEADERS: readonly unknown[] = [
	[],
	[header("Authorization", ref("API_TOKEN"))],
	[header("  X-Key  ", `  ${ref("KEY", "")}  `)],
	[header("X-Key", ref("KEY", "")), header("x-key", ref("OTHER", ""))],
	[header("X Key", ref("KEY", ""))],
	[header("", ref("KEY", ""))],
	[header(text(100), ref("KEY", ""))],
	[header(text(101), ref("KEY", ""))],
	[header("X-Key", "Bearer abc")],
	[header("X-Key", ref("lower", ""))],
	[header("X-Key", `${ref("A", "")}${ref("B", "")}`)],
	[header("X-Key", `${text(990)}${ref("KEY", "")}`)],
	[header("X-Key", `${text(1000)}${ref("KEY", "")}`)],
	[header("X-Key", "")],
	[header("X-Key", ref("KEY", "")), header("X Bad", "plain")],
	many(20, (i) => header(`X-${i}`, ref("KEY", ""))),
	many(21, (i) => header(`X-${i}`, ref("KEY", ""))),
	many(21, (i) => header("X-Same", i)),
	[{ name: "X-Key" }],
	[header(5, ref("KEY", ""))],
	[header("X-Key", ref("KEY", "")), "header"],
	[null],
	...OTHER,
];
const TELEMETRY_HEADERS: readonly unknown[] = [
	[],
	[header("x-honeycomb-team", "abc123")],
	[header("  X-Key  ", "  value  ")],
	[header("X-Key", "a"), header("x-key", "b")],
	[header("X Key", "a")],
	[header(text(101), "a")],
	[header("X-Key", "")],
	[header("X-Key", "   ")],
	[header("X-Key", text(4000))],
	[header("X-Key", text(4001))],
	[header("X-Key", "caf\u00e9")],
	[header("X-Key", "line\nbreak")],
	[header("X-Key", ""), header("X Key", "")],
	many(10, (i) => header(`X-${i}`, "v")),
	many(11, (i) => header(`X-${i}`, "v")),
	many(11, () => header("X-Same", "v")),
	[{ value: "v" }],
	[null],
	...OTHER,
];
const TRANSPORTS: readonly unknown[] = ["http", "sse", "stdio", "", "HTTP", ...OTHER];
const SERVER_NAMES: readonly unknown[] = ["  Acme  ", "", "   ", ...around(200), ...OTHER];
/**
 * OTHER with objects of its own: the cases change a server's or settings' fields in place, and
 * OTHER's objects are in cases recorded before these forms were.
 */
const otherOwn = (): unknown[] => [null, undefined, true, 5, "5", [], {}, Number.NaN];
const TRACK_KEY = `gwt_${text(43, "A")}`;
const trackSetup = (): Bag => ({
	trackUrl: "https://track.gateweave.com",
	agentKey: TRACK_KEY,
	name: "Triage",
	provider: "anthropic",
	model: "claude-sonnet-4",
});
const trackPools = (prefix: string): Record<string, readonly unknown[]> => ({
	[`${prefix}trackUrl`]: TRACK_URLS,
	[`${prefix}agentKey`]: AGENT_KEYS,
	[`${prefix}name`]: AGENT_NAMES,
	[`${prefix}provider`]: PROVIDERS,
	[`${prefix}model`]: MODEL_IDS,
});
const mcpServer = (): Bag => ({
	name: "Acme",
	transport: "http",
	url: "https://mcp.example.com/mcp",
	headers: [header("Authorization", ref("API_TOKEN"))],
});
const mcpPools = (prefix: string): Record<string, readonly unknown[]> => ({
	[`${prefix}transport`]: TRANSPORTS,
	[`${prefix}url`]: MCP_URLS,
	[`${prefix}headers`]: MCP_HEADERS,
});
const SECRET = `whsec_${"A".repeat(32)}`;
const SECRETS: readonly unknown[] = [
	SECRET,
	`${SECRET}==`,
	`${SECRET}===`,
	`  ${SECRET}  `,
	`whsec_${"A".repeat(31)}`,
	`whsec_${"A+/9".repeat(10)}`,
	`whsec_${"A".repeat(31)}-`,
	"A".repeat(40),
	"whsec_",
	"",
	undefined,
	null,
	5,
	[],
];
/** The fields a trigger and a trigger's change share, at `prefix`. */
const triggerPools = (prefix: string): Record<string, readonly unknown[]> => ({
	[`${prefix}name`]: TRIGGER_NAMES,
	[`${prefix}prompt`]: PROMPTS,
	[`${prefix}perDay`]: PER_DAY,
	[`${prefix}events`]: EVENT_TYPES,
	[`${prefix}label`]: LABELS,
	[`${prefix}assignee`]: ASSIGNEES,
	[`${prefix}assigneeName`]: ASSIGNEE_NAMES,
	[`${prefix}perIssue`]: TRIGGER_FLAGS,
	[`${prefix}schedule`]: SCHEDULES,
});

type Bag = Record<string, unknown>;
type Shape = {
	base: () => Bag | string;
	pools: Record<string, readonly unknown[]>;
	/** How many random mixes, when not inputCases' own number: none for values too long to repeat. */
	random?: number;
};

const VERSIONS: readonly unknown[] = [1, 0, -1, 1.5, -0, 2 ** 53, "1", ...OTHER];
const ID_LISTS: readonly unknown[] = [
	[],
	["r-1", "r-2"],
	["r-1", ""],
	["r-1", text(65)],
	[5],
	many(1000, (i) => `r-${i}`),
	many(1001, (i) => `r-${i}`),
	"r-1",
	...OTHER,
];
const ADDRESSES: readonly unknown[] = [
	{},
	{ API_URL: "https://api.example.com" },
	{ "": "" },
	{ [text(200)]: "x" },
	{ [text(201)]: "x" },
	{ A: text(2000) },
	{ A: text(2001) },
	{ A: 5 },
	{ A: null },
	[["A", "b"]],
	...OTHER,
];
const DIGESTS: readonly unknown[] = [text(64, "a"), text(63, "a"), text(65, "a"), "", ...OTHER];
const OPERATORS: readonly unknown[] = [
	"exists",
	"not_exists",
	"equals",
	"not_equals",
	"contains",
	"not_contains",
	"prefix",
	"not_prefix",
	"EQUALS",
	"",
	...OTHER,
];
const condition = (operator: unknown, value?: unknown): Bag =>
	value === undefined ? { pointer: "/repo", operator } : { pointer: "/repo", operator, value };
const CONDITIONS: readonly unknown[] = [
	[],
	...OPERATORS.map((operator) => [condition(operator)]),
	[condition("exists")],
	[condition("equals", "acme/app")],
	[condition("equals", { nested: [1, null] })],
	[condition("contains", 5)],
	[condition("nope")],
	[{ pointer: text(256), operator: "exists" }],
	[{ pointer: text(257), operator: "exists" }],
	[{ operator: "exists" }],
	[{ pointer: "/a", operator: "exists", extra: 1 }],
	many(8, () => condition("exists")),
	many(9, () => condition("exists")),
	[null],
	"exists",
	...OTHER,
];
const rule = (): Bag => ({
	agentId: "a-1",
	serverAssetId: null,
	toolName: "create_issue",
	effect: "refuse",
	conditions: [condition("equals", "acme/app")],
	message: "Not on this repository",
});
const rulePools = (prefix: string): Record<string, readonly unknown[]> => ({
	[`${prefix}agentId`]: [null, ...IDS],
	[`${prefix}serverAssetId`]: [null, ...IDS],
	[`${prefix}toolName`]: [null, "x", "", ...around(200), ...OTHER],
	[`${prefix}effect`]: ["refuse", "allow", "limit", "deny", "", ...OTHER],
	[`${prefix}conditions`]: CONDITIONS,
	[`${prefix}message`]: ["Not here", "", " ", ...around(500), ...OTHER],
});

const SHAPES: Record<InputName, Shape> = {
	workspaceSlug: { base: () => "acme", pools: { "": SLUGS } },
	invitationId: { base: () => "inv-1", pools: { "": ["", ...around(128), ...OTHER] } },
	githubDisconnect: {
		base: () => ({ slug: "acme", installationId: "123" }),
		pools: { slug: SLUGS, installationId: ["", ...around(32), ...OTHER] },
	},
	memoryList: {
		base: () => ({ slug: "acme", filter: {} }),
		pools: {
			slug: SLUGS,
			filter: [null, "x", [], { search: "a" }],
			"filter.search": ["", "deploy", ...around(500), ...OTHER],
			"filter.kind": KINDS,
			"filter.scope": SCOPES,
			"filter.state": [...MEMORY_STATES, "", "gone", ...OTHER],
			"filter.offset": [0, 10, -1, 1.5, 100_000, 100_001, ...OTHER],
		},
	},
	memoryCreate: {
		base: () => ({ slug: "acme", memory: { text: "Ship on Fridays", kind: "fact" } }),
		pools: {
			slug: SLUGS,
			memory: [null, "x", []],
			"memory.text": MEMORY_TEXT,
			"memory.kind": KINDS,
			"memory.scope": SCOPES,
			"memory.scopeId": IDS,
			"memory.sourceLabel": SOURCE_LABELS,
			"memory.sourceUrl": SOURCE_URLS,
			"memory.expiresAt": TIMES,
			"memory.topicKey": TOPIC_KEYS,
			"memory.supersedes": IDS,
		},
	},
	memoryEdit: {
		base: () => ({ slug: "acme", memory: { id: "m-1", text: "Ship on Fridays", kind: "fact" } }),
		pools: {
			slug: SLUGS,
			memory: [null, "x", []],
			"memory.id": IDS,
			"memory.text": MEMORY_TEXT,
			"memory.kind": KINDS,
			"memory.sourceLabel": SOURCE_LABELS,
			"memory.sourceUrl": SOURCE_URLS,
			"memory.expiresAt": TIMES,
		},
	},
	memoryTarget: {
		base: () => ({ slug: "acme", memoryId: "m-1" }),
		pools: { slug: SLUGS, memoryId: IDS },
	},
	wikiPage: {
		base: () => ({ slug: "acme", repositoryId: "repo-1" }),
		pools: { slug: SLUGS, repositoryId: IDS, page: ["home", "", ...around(64), ...OTHER] },
	},
	wikiStart: {
		base: () => ({
			slug: "acme",
			repositoryId: "repo-1",
			choice: { provider: KEYED_PROVIDERS[0], model: "m" },
		}),
		pools: {
			slug: SLUGS,
			repositoryId: IDS,
			choice: [null, "x", []],
			"choice.provider": [...KEYED_PROVIDERS, "", "OpenAI", ...OTHER],
			"choice.model": ["gpt-5", "  gpt-5  ", "", "   ", ...around(200), ` ${text(200)} `, ...OTHER],
		},
	},
	repositoryChecksSave: {
		base: () => ({ slug: "acme", repositoryId: "repo-1", checks: ["pnpm test"] }),
		pools: {
			slug: SLUGS,
			repositoryId: IDS,
			checks: [
				[],
				["  pnpm check  "],
				[""],
				["   "],
				["pnpm\ttest"],
				["a\nb"],
				[text(300)],
				[text(301)],
				[text(301, EMOJI)],
				["a", "b", "c", "d", "e"],
				["a", "b", "c", "d", "e", "f"],
				["", "", "", "", "", ""],
				[5],
				[null, "x"],
				...OTHER,
			],
		},
	},
	reviewContinuationConsent: {
		base: () => ({ slug: "acme", repositoryId: "repo-1", reviewers: ["42"] }),
		pools: {
			slug: SLUGS,
			repositoryId: IDS,
			reviewers: REVIEWER_LISTS,
			extra: ["kept out"],
			other: [1],
		},
	},
	agentCreate: {
		base: () => ({
			slug: "acme",
			agent: {
				name: "Reviewer",
				description: null,
				provider: MODEL_PROVIDERS[0],
				model: "gpt-5",
				instructions: null,
			},
		}),
		pools: { slug: SLUGS, agent: [null, "x", []], ...agentPools("agent.") },
	},
	agentUpdate: {
		base: () => ({ slug: "acme", agentId: "a-1", agent: wholeAgent(), expectedRevision: 3 }),
		pools: {
			slug: SLUGS,
			agentId: IDS,
			agent: [null, "x", []],
			...agentPools("agent."),
			expectedRevision: [0, 3, -1, 1.5, "3", 2 ** 53, Number.MAX_SAFE_INTEGER, ...OTHER],
		},
	},
	agentPinMove: {
		base: () => ({ slug: "acme", agentId: "a-1", pin: PIN("a-1", 2) }),
		pools: { slug: SLUGS, agentId: IDS, pin: PINS },
	},
	reviewSetup: {
		base: () => ({
			slug: "acme",
			review: {
				provider: MODEL_PROVIDERS[0],
				model: "gpt-5",
				engine: AGENT_ENGINES[0],
				repositoryId: "r-1",
			},
		}),
		pools: {
			slug: SLUGS,
			review: [null, "x", []],
			"review.name": [...around(200), "  Reviewer  ", "   ", ...OTHER],
			"review.provider": [...MODEL_PROVIDERS, "", "OpenAI", ...OTHER],
			"review.model": MODELS,
			"review.engine": [...AGENT_ENGINES, "", "other", ...OTHER],
			"review.repositoryId": IDS,
		},
	},
	triggerList: {
		base: () => ({ slug: "acme", target: { kind: "agent", agentId: "a-1" } }),
		pools: { slug: SLUGS, target: TRIGGER_TARGETS, "target.agentId": IDS },
	},
	triggerCreate: {
		base: () => ({
			slug: "acme",
			trigger: {
				name: "Nightly",
				prompt: "Summarize the issue",
				target: { kind: "agent", agentId: "a-1" },
			},
		}),
		pools: {
			slug: SLUGS,
			trigger: [null, "x", []],
			"trigger.target": TRIGGER_TARGETS,
			"trigger.target.agentId": IDS,
			...triggerPools("trigger."),
			"trigger.pullRequest": TRIGGER_FLAGS,
		},
	},
	triggerUpdate: {
		base: () => ({ slug: "acme", triggerId: "t-1", patch: {} }),
		pools: {
			slug: SLUGS,
			triggerId: IDS,
			patch: [null, "x", [], {}],
			...triggerPools("patch."),
			"patch.active": TRIGGER_FLAGS,
		},
	},
	triggerDelete: {
		base: () => ({ slug: "acme", triggerId: "t-1" }),
		pools: { slug: SLUGS, triggerId: IDS },
	},
	triggerSecretReplace: {
		base: () => ({ slug: "acme", triggerId: "t-1" }),
		pools: { slug: SLUGS, triggerId: IDS, secret: SECRETS },
	},
	triggerMailCreate: {
		base: () => ({
			slug: "acme",
			agentId: "a-1",
			name: "Inbox",
			perDay: 20,
			mail: { workspaceId: "w_1", mailboxId: "mb-1" },
		}),
		pools: {
			slug: SLUGS,
			agentId: IDS,
			name: TRIGGER_NAMES,
			perDay: PER_DAY,
			mail: [
				{ workspaceId: "w_1", mailboxId: "mb-1", notBefore: 1 },
				{ workspaceId: "w_1" },
				{ workspaceId: "w_1", mailboxId: "mb-1", other: true },
				{},
				...OTHER,
			],
			"mail.workspaceId": PIN_IDS,
			"mail.mailboxId": PIN_IDS,
		},
	},
	mcpServerCreate: {
		base: () => ({ slug: "acme", server: mcpServer() }),
		pools: {
			slug: SLUGS,
			server: [{ name: "Acme", transport: "sse", url: "https://mcp.example.com" }, ...otherOwn()],
			"server.name": SERVER_NAMES,
			...mcpPools("server."),
		},
	},
	mcpServerEdit: {
		base: () => {
			const { name: _name, ...server } = mcpServer();
			return { slug: "acme", server: { ...server, assetId: "a-1" } };
		},
		pools: {
			slug: SLUGS,
			server: [{ assetId: "a-1", transport: "http", url: "http://localhost:8787" }, ...otherOwn()],
			"server.assetId": IDS,
			"server.name": SERVER_NAMES,
			...mcpPools("server."),
		},
	},
	telemetrySet: {
		base: () => ({
			slug: "acme",
			settings: {
				endpoint: "https://api.honeycomb.io",
				headers: [header("x-honeycomb-team", "abc123")],
			},
		}),
		pools: {
			slug: SLUGS,
			settings: [{ endpoint: "https://otel.example.com/v1/traces" }, ...otherOwn()],
			"settings.endpoint": MCP_URLS,
			"settings.headers": TELEMETRY_HEADERS,
		},
	},
	trackTriage: {
		base: () => ({ slug: "acme", triage: trackSetup() }),
		pools: {
			slug: SLUGS,
			triage: [
				{ trackUrl: "https://track.gateweave.com/acme", agentKey: TRACK_KEY },
				...otherOwn(),
			],
			...trackPools("triage."),
		},
	},
	trackWork: {
		base: () => ({ slug: "acme", work: { ...trackSetup(), engine: "codex", repositoryId: "r-1" } }),
		pools: {
			slug: SLUGS,
			work: [{ ...trackSetup(), engine: "gateweave" }, ...otherOwn()],
			...trackPools("work."),
			"work.engine": ENGINES,
			"work.repositoryId": TRACK_IDS,
		},
	},
	trackConnect: {
		base: () => ({
			slug: "acme",
			connect: {
				purpose: "work",
				trackUrl: "https://track.gateweave.com",
				provider: "openai",
				model: "gpt-5",
				engine: "gateweave",
				repositoryId: "r-1",
			},
		}),
		pools: {
			slug: SLUGS,
			connect: [
				{
					purpose: "triage",
					trackUrl: "https://track.gateweave.com",
					provider: "openai",
					model: "gpt-5",
				},
				{ purpose: "source", trackUrl: "https://track.gateweave.com" },
				{ purpose: "triage" },
				...otherOwn(),
			],
			"connect.purpose": ["work", "triage", "source", "", ...OTHER],
			"connect.trackUrl": TRACK_URLS,
			"connect.provider": PROVIDERS,
			"connect.model": MODEL_IDS,
			"connect.engine": ENGINES,
			"connect.repositoryId": TRACK_IDS,
		},
	},
	trackSourceBegin: {
		base: () => ({ slug: "acme", trackUrl: "https://track.gateweave.com/acme" }),
		pools: { slug: SLUGS, trackUrl: TRACK_URLS },
	},
	trackSourceDisconnect: {
		base: () => ({ slug: "acme", connectionId: "0f6d897e-1b2c-4d5e-8f90-123456789abc" }),
		pools: {
			slug: SLUGS,
			connectionId: [
				"0F6D897E-1B2C-4D5E-8F90-123456789ABC",
				"0f6d897e-1b2c-7d5e-8f90-123456789abc",
				"0f6d897e-1b2c-9d5e-8f90-123456789abc",
				"0f6d897e-1b2c-4d5e-cf90-123456789abc",
				"00000000-0000-0000-0000-000000000000",
				"ffffffff-ffff-ffff-ffff-ffffffffffff",
				"{0f6d897e-1b2c-4d5e-8f90-123456789abc}",
				"0f6d897e1b2c4d5e8f90123456789abc",
				" 0f6d897e-1b2c-4d5e-8f90-123456789abc",
				"",
				...OTHER,
			],
		},
	},
	trackSourceList: { base: () => ({ slug: "acme" }), pools: { slug: SLUGS } },
	providerKeySave: {
		base: () => ({ slug: "acme", key: { provider: "anthropic", key: "sk-abcdefgh" } }),
		pools: {
			slug: SLUGS,
			key: [{ provider: "google", key: "  AIzaSyExample1234  " }, ...otherOwn()],
			"key.provider": KEY_PROVIDERS,
			"key.key": KEYS,
		},
	},
	modelKeyCapsSave: {
		base: () => ({ slug: "acme", caps: { daily: "10", monthly: "" } }),
		pools: {
			slug: SLUGS,
			caps: [{ daily: " 5 ", monthly: "50" }, ...otherOwn()],
			"caps.daily": CAPS,
			"caps.monthly": CAPS,
		},
	},
	providerKeyCheck: {
		base: () => ({ slug: "acme", provider: "openai" }),
		pools: { slug: SLUGS, provider: KEY_PROVIDERS },
	},
	envSetCreate: {
		base: () => ({
			slug: "acme",
			set: { name: "Staging", variables: { MODE: "test" }, secrets: ["API_TOKEN"] },
		}),
		pools: {
			slug: SLUGS,
			set: [{ name: " Prod ", variables: {}, secrets: [] }, ...otherOwn()],
			"set.name": SET_NAMES,
			"set.variables": VARIABLES,
			"set.secrets": ENV_SECRETS,
			"set.variables.MODE": ENV_VALUES,
		},
	},
	envSetEdit: {
		base: () => ({
			slug: "acme",
			set: { assetId: "a-1", variables: { MODE: "test" }, secrets: ["API_TOKEN"] },
		}),
		pools: {
			slug: SLUGS,
			set: [{ assetId: "a-2", variables: { A: "1" }, secrets: ["A"] }, ...otherOwn()],
			"set.assetId": ASSET_IDS,
			"set.variables": VARIABLES,
			"set.secrets": ENV_SECRETS,
			"set.variables.MODE": ENV_VALUES,
		},
	},
	envSecretSet: {
		base: () => ({ slug: "acme", secret: { assetId: "a-1", name: "API_TOKEN", value: "s3cret" } }),
		pools: {
			slug: SLUGS,
			secret: [{ assetId: "a-2", name: "_X", value: "v\n" }, ...otherOwn()],
			"secret.assetId": ASSET_IDS,
			"secret.name": ENV_NAMES,
			"secret.value": SECRET_VALUES,
		},
	},
	envSecretRemove: {
		base: () => ({ slug: "acme", assetId: "a-1", name: "API_TOKEN" }),
		pools: { slug: SLUGS, assetId: ASSET_IDS, name: ENV_NAMES },
	},
	gitlabConnect: {
		base: () => ({
			slug: "acme",
			connection: { baseUrl: "https://gitlab.com", token: "tok-abcdefgh" },
		}),
		pools: {
			slug: SLUGS,
			connection: [
				{ baseUrl: " https://gitlab.example.com/ ", token: " tokentoken " },
				...otherOwn(),
			],
			"connection.baseUrl": GITLAB_URLS,
			"connection.token": GITLAB_TOKENS,
		},
	},
	gitlabConnectionAction: {
		base: () => ({ slug: "acme", connectionId: "c-1" }),
		pools: { slug: SLUGS, connectionId: ASSET_IDS },
	},
	teamCreate: {
		base: () => ({ slug: "acme", team: { name: "Reviewers", description: null, lead: "a-1" } }),
		pools: {
			slug: SLUGS,
			team: otherOwn(),
			"team.name": NAMES,
			"team.description": DESCRIPTIONS,
			"team.lead": TEAM_MEMBER_IDS,
		},
	},
	teamUpdate: {
		base: () => ({
			slug: "acme",
			teamId: "t-1",
			team: { name: "Reviewers", description: "Reviews code" },
		}),
		pools: {
			slug: SLUGS,
			teamId: IDS,
			team: otherOwn(),
			"team.name": NAMES,
			"team.description": DESCRIPTIONS,
		},
	},
	teamGraphSet: {
		base: () => ({ slug: "acme", teamId: "t-1", graph: goodGraph() }),
		// The long lists of members and edges are in teams.cases.json.
		pools: {
			slug: SLUGS,
			teamId: IDS,
			graph: graphs().filter((graph) => (JSON.stringify(graph) ?? "").length < 1000),
			"graph.lead": TEAM_MEMBER_IDS,
		},
	},
	projectCreate: {
		base: () => ({ slug: "acme", project: { name: "Billing", description: null } }),
		pools: {
			slug: SLUGS,
			project: otherOwn(),
			"project.name": NAMES,
			"project.description": DESCRIPTIONS,
		},
	},
	projectUpdate: {
		base: () => ({
			slug: "acme",
			projectId: "p-1",
			project: { name: "Billing", description: "Our billing services" },
		}),
		pools: {
			slug: SLUGS,
			projectId: IDS,
			project: otherOwn(),
			"project.name": NAMES,
			"project.description": DESCRIPTIONS,
		},
	},
	libraryAdd: {
		base: () => ({ slug: "acme", assetId: "r-1", target: { name: "Review guide" } }),
		pools: {
			slug: SLUGS,
			assetId: IDS,
			target: targets(),
			"target.name": LIBRARY_NAMES,
			"target.libraryAssetId": LIBRARY_ASSET_IDS,
		},
	},
	libraryWrite: {
		base: () => ({
			slug: "acme",
			asset: { kind: "prompt", name: "Review guide", text: "Be brief." },
		}),
		// The longest texts are in library.cases.json.
		pools: {
			slug: SLUGS,
			asset: otherOwn(),
			"asset.kind": WRITTEN_KINDS,
			"asset.name": LIBRARY_NAMES,
			"asset.text": WRITTEN_TEXTS,
		},
	},
	libraryEdit: {
		base: () => ({
			slug: "acme",
			edit: { libraryAssetId: "a-1", files: [{ path: "README.md", content: "Hi" }] },
		}),
		// The longest lists and texts are in library.cases.json.
		pools: {
			slug: SLUGS,
			edit: edits().filter((edit) => (JSON.stringify(edit) ?? "").length < 1000),
			"edit.libraryAssetId": LIBRARY_ASSET_IDS,
		},
	},
	setupCreate: {
		base: () => ({
			slug: "acme",
			setup: { name: "Standard", description: null, runtimes: ["claude-code"] },
		}),
		pools: {
			slug: SLUGS,
			setup: otherOwn(),
			"setup.name": NAMES,
			"setup.description": DESCRIPTIONS,
			"setup.runtimes": RUNTIME_LISTS,
		},
	},
	setupUpdate: {
		base: () => ({
			slug: "acme",
			setupId: "s-1",
			setup: { name: "Standard", description: "For every repository", runtimes: ["codex"] },
		}),
		pools: {
			slug: SLUGS,
			setupId: IDS,
			setup: otherOwn(),
			"setup.name": NAMES,
			"setup.description": DESCRIPTIONS,
			"setup.runtimes": RUNTIME_LISTS,
		},
	},
	setupPinsSet: {
		base: () => ({ slug: "acme", setupId: "s-1", pins: [{ assetId: "a-1", version: 1 }] }),
		// The longest lists are in setups.cases.json.
		pools: {
			slug: SLUGS,
			setupId: IDS,
			pins: pinLists().filter((pins) => (JSON.stringify(pins) ?? "").length < 1000),
		},
	},
	toolCalls: {
		base: () => ({ slug: "acme", filter: { search: "github", status: "error" } }),
		pools: { slug: SLUGS, filter: filters() },
	},
	runsPage: {
		base: () => ({ slug: "acme", before: { startedAt: 1000, id: "r-1" } }),
		pools: { slug: SLUGS, before: cursors() },
	},
	registryRow: {
		base: () => ({ slug: "acme", agentId: "a-1" }),
		pools: { "": otherOwn(), slug: SLUGS, agentId: IDS },
	},
	registryBareRow: {
		base: () => ({ slug: "acme", id: "r-1" }),
		pools: { slug: SLUGS, id: IDS },
	},
	providerPick: {
		base: () => ({ slug: "acme", provider: MODEL_PROVIDERS[0] }),
		pools: { slug: SLUGS, provider: [...MODEL_PROVIDERS, "", "OpenAI", "nope", ...OTHER] },
	},
	assetRead: {
		base: () => ({ slug: "acme", assetId: "a-1", version: 2 }),
		pools: { slug: SLUGS, assetId: IDS, version: VERSIONS },
	},
	projectRepositories: {
		base: () => ({ slug: "acme", projectId: "p-1", repositoryIds: ["r-1"] }),
		pools: { slug: SLUGS, projectId: IDS, repositoryIds: ID_LISTS },
	},
	versionDiff: {
		base: () => ({ slug: "acme", assetId: "a-1", from: 1, to: 2 }),
		pools: { slug: SLUGS, assetId: IDS, from: VERSIONS, to: VERSIONS },
	},
	readyMadeSetup: {
		base: () => ({ slug: "acme", setup: "node", addresses: { API_URL: "https://x.example" } }),
		pools: {
			slug: SLUGS,
			setup: ["node", "", " ", ...around(100), ...OTHER],
			addresses: ADDRESSES,
		},
	},
	setupRepository: {
		base: () => ({ slug: "acme", setupId: "s-1", repositoryId: "r-1" }),
		pools: { slug: SLUGS, setupId: IDS, repositoryId: IDS },
	},
	agentChecks: {
		base: () => ({ slug: "acme", agentIds: ["a-1"] }),
		pools: { slug: SLUGS, agentIds: ID_LISTS },
	},
	autoAccept: {
		base: () => ({ slug: "acme", autoAccept: true }),
		pools: { slug: SLUGS, autoAccept: FLAGS },
	},
	toolPinAccept: {
		base: () => ({ slug: "acme", assetId: "a-1", version: 3, pendingDigest: text(64, "f") }),
		pools: { slug: SLUGS, assetId: IDS, version: VERSIONS, pendingDigest: DIGESTS },
	},
	toolRuleList: {
		base: () => ({ slug: "acme" }),
		pools: { "": otherOwn(), slug: SLUGS },
	},
	toolRuleCreate: {
		base: () => ({ slug: "acme", rule: rule() }),
		pools: { slug: SLUGS, rule: otherOwn(), ...rulePools("rule.") },
	},
	toolRuleEdit: {
		base: () => ({ slug: "acme", id: "t-1", rule: rule() }),
		pools: { slug: SLUGS, id: IDS, rule: otherOwn(), ...rulePools("rule.") },
	},
	// A page's search, as TanStack Router reads it from the address: text, numbers, flags, lists.
	trackConnectedSearch: {
		base: () => ({
			trackConnected: "work",
			workspaceName: "Acme",
			workspaceSlug: "acme",
			agentName: "Reviewer",
		}),
		pools: {
			"": [{}, ...otherOwn()],
			trackConnected: ["work", "triage", "Work", "", 1, true, ["work"], null],
			workspaceName: ["", ...around(200), 5, null, ["a"]],
			workspaceSlug: ["", ...around(100), 5, null],
			agentName: ["", ...around(200), 5, false],
		},
	},
	agentsPageSearch: {
		base: () => ({ trackConnect: "denied", trackSource: "connected" }),
		pools: {
			"": [{}, { open: "agent" }, ...otherOwn()],
			trackConnect: [
				"denied",
				"failed",
				"unreadable",
				"expired",
				"busy",
				"unreachable",
				"ok",
				"",
				5,
				null,
			],
			trackSource: [
				"connected",
				"denied",
				"failed",
				"duplicate",
				"lost",
				"",
				5,
				null,
				["connected"],
			],
		},
	},
	chatConversation: {
		base: () => ({ slug: "acme", conversationId: "c-1" }),
		pools: { "": otherOwn(), slug: SLUGS, conversationId: IDS },
	},
	chatAgent: {
		base: () => ({ slug: "acme", agentId: "a-1" }),
		pools: { slug: SLUGS, agentId: IDS },
	},
	chatTeam: {
		base: () => ({ slug: "acme", teamId: "t-1" }),
		pools: { slug: SLUGS, teamId: IDS },
	},
	runRow: {
		base: () => ({ slug: "acme", runId: "r-1" }),
		pools: { "": otherOwn(), slug: SLUGS, runId: IDS },
	},
	runDraft: {
		base: () => ({ slug: "acme", runId: "r-1", saved: true }),
		pools: {
			"": [{ slug: "acme", runId: "r-1", saved: false, extra: 1 }, ...otherOwn()],
			runId: IDS,
			saved: [false, "true", 1, null, undefined],
		},
	},
	runExpectation: {
		base: () => ({
			slug: "acme",
			runId: "r-1",
			editRevision: REVISION,
			path: "src/a.ts",
			expected: "ok",
		}),
		pools: {
			"": [{ slug: "acme", runId: "r-1", editRevision: REVISION, path: "a", expected: "", x: 1 }],
			editRevision: REVISIONS,
			path: ["", "a", ...around(4096), 5, null],
			expected: ["", "x", EMOJI, 5, null],
		},
	},
	runVerify: {
		base: () => ({ slug: "acme", runId: "r-1", editRevision: REVISION }),
		pools: {
			"": [{ slug: "acme", runId: "r-1", editRevision: REVISION, saved: true }],
			slug: SLUGS,
			editRevision: REVISIONS,
		},
	},
	runReplay: {
		base: () => ({ slug: "acme", runId: "r-1", step: 3 }),
		pools: {
			"": [{ slug: "acme", runId: "r-1", step: 0, extra: 1 }],
			step: [0, 1000, 1001, -1, -0, 1.5, "3", Number.NaN, Number.POSITIVE_INFINITY, null],
		},
	},
	// Text at the limit, counted in UTF-16 units as zod and Valibot count it: each once, unmixed,
	// so that the kept answers, which repeat it, stay small.
	runExpectationLimit: {
		base: () => ({ slug: "acme", runId: "r-1", editRevision: REVISION, path: "a", expected: "" }),
		pools: {
			expected: [
				text(64 * 1024),
				text(64 * 1024 + 1),
				text(32 * 1024, EMOJI),
				text(32 * 1024 + 1, EMOJI),
			],
		},
		random: 0,
	},
	telemetrySlug: { base: () => "acme", pools: { "": SLUGS } },
	telemetryRemove: { base: () => ({ slug: "acme" }), pools: { "": otherOwn(), slug: SLUGS } },
	auditLog: {
		base: () => ({ slug: "acme", before: 10 }),
		pools: {
			"": otherOwn(),
			slug: SLUGS,
			before: [
				1,
				0,
				-1,
				1.5,
				Number.MAX_SAFE_INTEGER,
				Number.MAX_SAFE_INTEGER + 1,
				Number.NaN,
				"1",
				null,
			],
		},
	},
	consentRequest: {
		base: () => ({ clientId: "https://app.example/client.json", oauthQuery: "a=1" }),
		pools: {
			"": otherOwn(),
			clientId: ["c", "", ...around(2048), " ", 5, null],
			oauthQuery: ["", "q", ...around(16_384), text(8192, EMOJI), text(8193, EMOJI), 5],
		},
		random: 20,
	},
	oauthClientId: {
		base: () => "client",
		pools: { "": ["c", "", ...around(2048), ...OTHER] },
		random: 0,
	},
	codeReaderTarget: {
		base: () => ({ slug: "acme", repositoryId: "repo-1" }),
		pools: {
			"": [{ slug: "acme", repositoryId: "repo-1", subject: "member:m" }, ...otherOwn()],
			slug: SLUGS,
			repositoryId: IDS,
		},
	},
	codeReaderSubject: {
		base: () => ({ slug: "acme", repositoryId: "repo-1", subject: "member:m-1" }),
		pools: {
			"": [{ slug: "acme", repositoryId: "repo-1", subject: "agent:a", extra: 1 }, ...otherOwn()],
			repositoryId: IDS,
			subject: [
				"agent:a_b-C",
				`member:${"x".repeat(100)}`,
				`member:${"x".repeat(101)}`,
				"member:",
				"team:t",
				"member:a.b",
				"member:a\n",
				" member:a",
				"",
				...OTHER,
			],
		},
	},
};

/** The value with `item` at `path` ("" for the whole value), or with that key left out. */
function put(value: unknown, path: string, item: unknown, drop: boolean): unknown {
	if (path === "") return item;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
	const bag = value as Bag;
	const [head, rest] = path.split(".") as [string, string | undefined];
	if (rest === undefined) {
		if (drop) delete bag[head];
		else bag[head] = item;
	} else {
		put(bag[head], rest, item, drop);
	}
	return value;
}

/** Every pool item once in the base value, each key left out once, then `random` mixed changes. */
export function inputCases(random: number): InputCase[] {
	seed = 606;
	const out: InputCase[] = [];
	for (const input of INPUTS) {
		const { base, pools, random: mixes = random } = SHAPES[input];
		const paths = Object.keys(pools);
		out.push({ input, value: base() });
		for (const path of paths) {
			for (const item of pools[path] ?? []) {
				out.push({ input, value: put(base(), path, item, false) });
			}
			if (path !== "") out.push({ input, value: put(base(), path, undefined, true) });
		}
		for (let i = 0; i < mixes; i++) {
			let value: unknown = base();
			const changes = 1 + Math.floor(next() * 3);
			for (let j = 0; j < changes; j++) {
				const path = pick(paths);
				value = put(value, path, pick(pools[path] ?? []), path !== "" && next() < 0.12);
			}
			if (typeof value === "object" && value !== null && !Array.isArray(value) && next() < 0.1) {
				(value as Bag).extra = "kept out";
			}
			out.push({ input, value });
		}
	}
	return out;
}
