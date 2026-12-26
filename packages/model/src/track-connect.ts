/**
 * Connecting Gateweave Track in one step: the person chooses what the agent is, the
 * browser goes to Track to approve it, and Track hands the agent member's key and the webhook's
 * secret to this server alone, for a one-time code. This holds what both sides must agree on: the
 * choices made before the browser leaves, and what Track's answer must look like. Pure, with no
 * platform types, so the browser can read it too; the address is built in
 * `apps/web/src/lib/track-connect-address.ts` and the flow is the app's
 * (`apps/web/src/server/track-connect.ts`).
 */
import * as v from "valibot";
import { agentModelId } from "./inputs";
import {
	discriminatedUnion,
	isoDateTime,
	matching,
	maxLength,
	minLength,
	object,
	picklist,
	pipe,
	refineWith,
	strictObject,
	string,
} from "./schema";
import {
	TRACK_TRIAGE_EVENT,
	TRACK_TRIAGE_NAMES,
	trackAgentKey,
	trackUrlInput,
} from "./track-triage";
import { TRACK_WORK_EVENTS, TRACK_WORK_NAMES } from "./track-work";
import { triggerSecret } from "./triggers";
import { AGENT_ENGINES, MODEL_PROVIDERS } from "./vocabulary";

export const TRACK_CONNECT_PURPOSES = ["work", "triage"] as const;
export type TrackConnectPurpose = (typeof TRACK_CONNECT_PURPOSES)[number];

/** How long the person has to approve in Track, from pressing "Connect Track". */
export const TRACK_CONNECT_LIFETIME_MS = 10 * 60_000;

/** The webhook events Track is asked to send, by what is being connected. */
export const TRACK_CONNECT_EVENTS: Record<TrackConnectPurpose, readonly string[]> = {
	work: TRACK_WORK_EVENTS,
	triage: [TRACK_TRIAGE_EVENT],
};

/** The agent's name, as Track is asked to name its member, before the person edits it. */
export const TRACK_CONNECT_NAMES: Record<TrackConnectPurpose, string> = {
	work: TRACK_WORK_NAMES.agent,
	triage: TRACK_TRIAGE_NAMES.agent,
};

const common = {
	trackUrl: trackUrlInput,
	provider: picklist(MODEL_PROVIDERS),
	model: agentModelId,
};

/** What the person chooses before leaving for Track. */
export const trackConnectInput = discriminatedUnion("purpose", [
	object({
		purpose: v.literal("work"),
		...common,
		engine: picklist(AGENT_ENGINES),
		repositoryId: pipe(string(), minLength(1, "Choose the repository it works in"), maxLength(64)),
	}),
	object({ purpose: v.literal("triage"), ...common }),
]);
export type TrackConnectInput = v.InferInput<typeof trackConnectInput>;
export type TrackConnectChoices = v.InferOutput<typeof trackConnectInput>;

/** A PKCE verifier: 43 to 128 characters of RFC 7636's unreserved set. */
export const trackConnectVerifier = pipe(string(), matching(/^[A-Za-z0-9._~-]{43,128}$/));

/** The most of Track's answer to the exchange that is read; the real one is under a kilobyte. */
export const TRACK_EXCHANGE_MAX_BYTES = 16 * 1024;

const trackId = pipe(string(), minLength(1), maxLength(64));
const trackWorkspaceFields = {
	id: trackId,
	slug: pipe(string(), minLength(1), maxLength(100)),
	name: pipe(string(), minLength(1), maxLength(200)),
};

/**
 * Track's answer to `POST /api/connect/exchange`, which this server checks before using any of
 * it: the key and the secret in the shapes Track makes, nothing missing, nothing oversized. The
 * `undo` token is opaque here.
 */
export const trackExchangeAnswer = object({
	agentKey: trackAgentKey,
	webhookSecret: triggerSecret,
	agent: object({
		/** The user id: what MCP, the webhook's "For agent" and an issue's assignee carry. */
		id: trackId,
		/** The member row's id in Track, which nothing here uses. */
		memberId: trackId,
		name: pipe(string(), v.trim(), minLength(1), maxLength(200)),
	}),
	workspace: object(trackWorkspaceFields),
	webhook: object({ id: trackId }),
	undo: pipe(string(), minLength(1), maxLength(4096)),
});
export type TrackExchangeAnswer = v.InferOutput<typeof trackExchangeAnswer>;

export const TRACK_SOURCE_NAME = "Gateweave Agents";
export const TRACK_SOURCE_PRODUCT = "agents";

// A pasted page is fine, but reject URL forms that the origin parser might silently repair
// or strip credentials from before checking the hostname.
const UNSOUND_ORIGIN = "Enter a Track URL with a valid hostname and no credentials";
export const trackSourceOrigin = v.pipe(
	pipe(
		string(),
		v.trim(),
		maxLength(2000),
		refineWith((value: string) => (soundOrigin(value) ? null : UNSOUND_ORIGIN)),
	),
	trackUrlInput,
);

function soundOrigin(value: string): boolean {
	const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1]?.toLowerCase();
	if (!authority || /[@%]/.test(authority) || /[\\\s]/.test(value)) return false;
	try {
		const { host, hostname, port, protocol } = new URL(value);
		const defaultPort = protocol === "https:" ? "443" : "80";
		return (
			!hostname.endsWith(".") &&
			(authority === host || (!port && authority === `${hostname}:${defaultPort}`))
		);
	} catch {
		return false;
	}
}

export const trackPendingInput = discriminatedUnion("purpose", [
	trackConnectInput,
	object({ purpose: v.literal("source"), trackUrl: trackSourceOrigin }),
]);
export type TrackPendingInput = v.InferInput<typeof trackPendingInput>;
export type TrackPendingChoices = v.InferOutput<typeof trackPendingInput>;

export const trackSourceUndo = pipe(string(), minLength(1), maxLength(512));

const trackSourceIdentity = strictObject({
	id: trackId,
	name: picklist([TRACK_SOURCE_NAME]),
	product: picklist([TRACK_SOURCE_PRODUCT]),
});
const trackSourceTeam = strictObject({
	id: trackId,
	key: pipe(string(), minLength(1), maxLength(100)),
	name: pipe(string(), minLength(1), maxLength(200)),
});

const trackSourceDetails = {
	sourceKey: pipe(string(), matching(/^gws_[A-Za-z0-9_-]{43}$/)),
	source: trackSourceIdentity,
	workspace: strictObject(trackWorkspaceFields),
	team: trackSourceTeam,
};

export const trackSourceAnswer = (trackOrigin: string) =>
	strictObject({
		...trackSourceDetails,
		endpoint: picklist([new URL("/api/events", trackOrigin).href]),
		undo: trackSourceUndo,
		undoUntil: isoDateTime(),
	});

export const trackSourceSave = strictObject({
	...trackSourceDetails,
	trackOrigin: trackSourceOrigin,
});
export type TrackSourceSave = v.InferInput<typeof trackSourceSave>;

export const trackSourceLocator = object({
	trackOrigin: trackSourceOrigin,
	workspaceId: trackId,
	teamId: trackId,
	sourceId: trackId,
});
export type TrackSourceLocator = v.InferInput<typeof trackSourceLocator>;

export interface TrackSourceDestination extends TrackSourceLocator {
	id: string;
	workspaceSlug: string;
	workspaceName: string;
	teamKey: string;
	teamName: string;
	sourceName: string;
	sourceProduct: string;
}
