/**
 * What the Track setups, the reporting source and Track's own answers might hold. What zod made
 * of each (its problems, or the value it kept) was recorded on the parent of the commit that added
 * this file (AGT-391), in track.cases.json, in this order. The web forms reuse the pools.
 */
import { AGENT_ENGINES, MODEL_PROVIDERS } from "../src/vocabulary";
import { MCP_URLS } from "./mcp-server-url.corpus";

type Bag = Record<string, unknown>;
const EMOJI = "\u{1F600}";
const text = (n: number, char = "a") => char.repeat(n);
const around = (limit: number): unknown[] => [
	text(limit),
	text(limit + 1),
	text(limit, EMOJI),
	text(limit + 1, EMOJI),
];
/** Values of another type, made fresh each time: a case may change an object it holds. */
export const other = (): unknown[] => [null, undefined, true, 5, "5", [], {}, Number.NaN];

export const TRACK_URLS: readonly unknown[] = [
	"https://track.gateweave.com",
	"https://track.gateweave.com/acme/issues/TRK-1",
	"  https://track.gateweave.com/acme  ",
	"HTTPS://Track.Gateweave.COM/a",
	"https://user:pass@track.gateweave.com/acme",
	"https://track.gateweave.com?tab=1",
	"https://track.gateweave.com#top",
	"https://track.gateweave.com:8443/acme",
	"https://track.gateweave.com:443/acme",
	"http://track.gateweave.com:80",
	"https://track.gateweave.com:0443",
	"https://track.gateweave.com./acme",
	"https://track.gateweave.com\\@evil.example",
	"https://track.gateweave.com%40evil.example",
	"https://a@b@track.gateweave.com",
	"https://track gateweave.com",
	"https://bücher.example/acme",
	"http://localhost:3000/acme",
	"http://track.gateweave.com",
	"ftp://track.gateweave.com",
	"track.gateweave.com",
	`https://${text(1990)}.com/acme`,
	`https://track.gateweave.com/${text(1990)}`,
	...MCP_URLS,
];

const KEY = `gwt_${text(43, "A")}`;
export const AGENT_KEYS: readonly unknown[] = [
	KEY,
	`  ${KEY}  `,
	`gwt_${text(42, "A")}`,
	`gwt_${text(44, "A")}`,
	`gwt_${text(42, "A")}!`,
	`GWT_${text(43, "A")}`,
	`Bearer ${KEY}`,
	"",
	...other(),
];
const SECRET = `whsec_${text(32, "A")}`;
export const WEBHOOK_SECRETS: readonly unknown[] = [
	SECRET,
	`  ${SECRET}==  `,
	`whsec_${text(31, "A")}`,
	`whsec_${text(32, "A")}===`,
	"secret",
	"",
	...other(),
];
export const PROVIDERS: readonly unknown[] = [...MODEL_PROVIDERS, "", "Anthropic", ...other()];
export const ENGINES: readonly unknown[] = [...AGENT_ENGINES, "", "claude", ...other()];
export const MODEL_IDS: readonly unknown[] = [
	"gpt-5",
	"@cf/meta/llama-4",
	"  gpt-5  ",
	"",
	"gpt 5",
	...around(200),
	...other(),
];
export const IDS: readonly unknown[] = ["r-1", "", "  ", ...around(64), ...other()];
export const AGENT_NAMES: readonly unknown[] = [
	"  Triage  ",
	"",
	"   ",
	...around(200),
	...other(),
];
const MEMBER_IDS: readonly unknown[] = ["m_1", "  m-1  ", "m 1", "", ...around(64), ...other()];
const INSTRUCTIONS: readonly unknown[] = ["Triage it.", "", ...other()];
const PURPOSES: readonly unknown[] = ["work", "triage", "source", "", "Work", ...other()];
const TEXTS = (most: number): unknown[] => ["x", "", ...around(most), ...other()];

const workConnect = (): Bag => ({
	purpose: "work",
	trackUrl: "https://track.gateweave.com",
	provider: "anthropic",
	model: "claude-sonnet-4",
	engine: "gateweave",
	repositoryId: "r-1",
});
const triagePlan = (): Bag => ({
	trackUrl: "https://track.gateweave.com",
	agentKey: KEY,
	name: "Triage",
	provider: "anthropic",
	model: "claude-sonnet-4",
	instructions: "Triage it.",
});
const workspace = (): Bag => ({ id: "w-1", slug: "acme", name: "Acme" });
const exchangeAnswer = (): Bag => ({
	agentKey: KEY,
	webhookSecret: SECRET,
	agent: { id: "u-1", memberId: "m-1", name: "Coder" },
	workspace: workspace(),
	webhook: { id: "h-1" },
	undo: "undo-token",
});
const sourceDetails = (): Bag => ({
	sourceKey: `gws_${text(43, "B")}`,
	source: { id: "s-1", name: "Gateweave Agents", product: "agents" },
	workspace: workspace(),
	team: { id: "t-1", key: "TRK", name: "Track" },
});
export const TRACK_ORIGIN = "https://track.gateweave.com";
const sourceAnswer = (): Bag => ({
	...sourceDetails(),
	endpoint: `${TRACK_ORIGIN}/api/events`,
	undo: "undo-token",
	undoUntil: "2026-12-26T10:10:00.000Z",
});
const DETAILS_POOLS: Record<string, readonly unknown[]> = {
	sourceKey: [`gws_${text(42, "B")}`, `gwt_${text(43, "B")}`, "", ...other()],
	source: [{ id: "s-1", name: "Gateweave Agents", product: "agents", extra: 1 }, ...other()],
	"source.id": IDS,
	"source.name": ["Gateweave", "", ...other()],
	"source.product": ["forms", ...other()],
	workspace: [{ ...workspace(), extra: 1 }, ...other()],
	"workspace.slug": TEXTS(100),
	"workspace.name": TEXTS(200),
	team: [{ id: "t-1", key: "TRK", name: "Track", extra: 1 }, ...other()],
	"team.key": TEXTS(100),
	"team.name": TEXTS(200),
};

export type TrackSchema =
	| "trackSourceOrigin"
	| "trackAgentKey"
	| "trackConnectVerifier"
	| "trackSourceUndo"
	| "trackPendingInput"
	| "trackTriagePlan"
	| "trackWorkPlan"
	| "trackExchangeAnswer"
	| "trackSourceAnswer"
	| "trackSourceSave"
	| "trackSourceLocator";
type Shape = { base: () => unknown; pools: Record<string, readonly unknown[]> };

const SHAPES: Record<TrackSchema, Shape> = {
	trackSourceOrigin: { base: () => TRACK_ORIGIN, pools: { "": TRACK_URLS } },
	trackAgentKey: { base: () => KEY, pools: { "": AGENT_KEYS } },
	trackConnectVerifier: {
		base: () => text(43, "v"),
		pools: {
			"": [text(42), text(128), text(129), `${text(43)}+`, "a.b_c~d-".repeat(6), ...other()],
		},
	},
	trackSourceUndo: { base: () => "undo", pools: { "": TEXTS(512) } },
	trackPendingInput: {
		base: workConnect,
		pools: {
			"": [
				{ purpose: "triage", trackUrl: TRACK_ORIGIN, provider: "openai", model: "gpt-5" },
				{ purpose: "source", trackUrl: "https://track.gateweave.com/acme" },
				{ purpose: "source", trackUrl: "https://u@track.gateweave.com" },
				{ purpose: "source", trackUrl: "http://localhost:3000" },
				{ purpose: "source", trackUrl: "https://track.gateweave.com./x" },
				{ purpose: "source" },
				{ purpose: "triage" },
				{},
				...other(),
			],
			purpose: PURPOSES,
			trackUrl: TRACK_URLS,
			provider: PROVIDERS,
			model: MODEL_IDS,
			engine: ENGINES,
			repositoryId: IDS,
		},
	},
	trackTriagePlan: {
		base: triagePlan,
		pools: {
			trackUrl: TRACK_URLS,
			agentKey: AGENT_KEYS,
			name: AGENT_NAMES,
			provider: PROVIDERS,
			model: MODEL_IDS,
			instructions: INSTRUCTIONS,
		},
	},
	trackWorkPlan: {
		base: () => ({
			...triagePlan(),
			name: "Coder",
			engine: "codex",
			repositoryId: "r-1",
			memberId: "m_1",
			memberName: "Coder",
		}),
		pools: {
			trackUrl: TRACK_URLS,
			agentKey: AGENT_KEYS,
			name: AGENT_NAMES,
			engine: ENGINES,
			repositoryId: IDS,
			instructions: INSTRUCTIONS,
			memberId: MEMBER_IDS,
			memberName: AGENT_NAMES,
		},
	},
	trackExchangeAnswer: {
		base: exchangeAnswer,
		pools: {
			agentKey: AGENT_KEYS,
			webhookSecret: WEBHOOK_SECRETS,
			agent: [{ id: "u-1", memberId: "m-1", name: "Coder", extra: 1 }, ...other()],
			"agent.id": IDS,
			"agent.memberId": IDS,
			"agent.name": AGENT_NAMES,
			workspace: [{ ...workspace(), extra: 1 }, ...other()],
			"workspace.id": IDS,
			"workspace.slug": TEXTS(100),
			"workspace.name": TEXTS(200),
			webhook: [{ id: "h-1", extra: 1 }, ...other()],
			"webhook.id": IDS,
			undo: TEXTS(4096),
		},
	},
	trackSourceAnswer: {
		base: sourceAnswer,
		pools: {
			...DETAILS_POOLS,
			endpoint: [`${TRACK_ORIGIN}/api/events/`, "https://evil.example/api/events", ...other()],
			undo: TEXTS(512),
			undoUntil: [
				"2026-12-26T10:10:00Z",
				"2026-12-26T10:10:00.123456Z",
				"2026-12-26T10:10:00+01:00",
				"2026-12-26",
				"",
				...other(),
			],
		},
	},
	trackSourceSave: {
		base: () => ({ ...sourceDetails(), trackOrigin: TRACK_ORIGIN }),
		pools: { ...DETAILS_POOLS, trackOrigin: TRACK_URLS },
	},
	trackSourceLocator: {
		base: () => ({ trackOrigin: TRACK_ORIGIN, workspaceId: "w-1", teamId: "t-1", sourceId: "s-1" }),
		pools: { trackOrigin: TRACK_URLS, workspaceId: IDS, teamId: IDS, sourceId: IDS },
	},
};

/** The value with `item` at `path` ("" for the whole value), or with that key left out. */
function put(value: unknown, path: string, item: unknown, drop: boolean): unknown {
	if (path === "") return item;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
	const bag = value as Bag;
	const [head, rest] = path.split(".") as [string, string | undefined];
	if (rest !== undefined) put(bag[head], rest, item, drop);
	else if (drop) delete bag[head];
	else bag[head] = item;
	return value;
}

export type TrackCase = { schema: TrackSchema; value: unknown };

/** For each schema: its base value, every pool item once in it, and each key left out once. */
export function trackCases(): TrackCase[] {
	const out: TrackCase[] = [];
	for (const [schema, { base, pools }] of Object.entries(SHAPES) as [TrackSchema, Shape][]) {
		out.push({ schema, value: base() });
		for (const [path, pool] of Object.entries(pools)) {
			for (const item of pool) {
				out.push({ schema, value: put(base(), path, structuredClone(item), false) });
			}
			if (path !== "") out.push({ schema, value: put(base(), path, undefined, true) });
		}
		// A key the schema does not name: kept out, or refused by a strict one.
		const extra = base();
		if (typeof extra === "object" && extra !== null) {
			out.push({ schema, value: { ...extra, extra: "kept out" } });
		}
	}
	return out;
}
