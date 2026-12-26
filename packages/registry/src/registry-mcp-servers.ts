import {
	registryRowId as id,
	type McpServerEditInput,
	type McpServerEntry,
	type McpServerInput,
	mcpServerEditInput,
	mcpServerInput,
	type ProviderRefusal,
	type TurnMcpServer,
} from "@gateweave/agents-model";
import {
	array,
	boolean,
	integer,
	maxLength,
	minLength,
	minValue,
	nullValue,
	number,
	object,
	picklist,
	pipe,
	record,
	string,
	uuid,
	zodParse,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
import {
	beginOAuth,
	forgetOAuth,
	type McpOAuthRow,
	markConnected,
	oauthPlace,
	oauthRow,
	saveOAuth,
	takeState,
} from "./mcp-oauth";
import {
	createMcpServer,
	editMcpServer,
	listMcpServers,
	mcpCheckPlan,
	type OpenedEnvironment,
	remoteLibraryServer,
	turnServers,
} from "./mcp-servers";
import type { Sealer } from "./secrets";
import type { Db } from "./state";
import { refused } from "./turn-refusals";

type Write = <T>(fn: () => T) => T;
type SealerOf = () => Promise<Sealer | { unavailable: string }>;
type Open = (
	sealer: Sealer,
	place: string,
	sealed: string,
) => Promise<{ plaintext: string; sealed: string }>;
type OpenEnvironment = (agentId: string) => Promise<OpenedEnvironment | null>;

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** zod's `z.json()`: a value JSON can write, with only finite numbers. */
const jsonValue: v.GenericSchema<JsonValue> = v.lazy(() =>
	v.union([
		string(),
		number(),
		boolean(),
		nullValue(),
		array(jsonValue),
		record(string(), jsonValue),
	]),
);

/** What the OAuth client kept for a server, opened for the app's provider. */
const mcpOAuthJson = record(string(), jsonValue);

const oauthState = pipe(string(), minLength(1), maxLength(200));
const healthGeneration = pipe(integer(), minValue(0));
const leaseId = uuid();
const checkedTime = number();
const healthResult = object({
	state: picklist(["connected", "needs-reconnecting", "could-not-check"]),
	reason: v.optional(pipe(string(), maxLength(1000))),
});

/** What the MCP servers read, for the test that reads it as zod did. */
export const mcpServerReaders = {
	mcpOAuthJson,
	oauthState,
	healthGeneration,
	leaseId,
	checkedTime,
	healthResult,
};

function canonicalOAuthJson(value: unknown): string | undefined {
	const ordered = (item: unknown): unknown => {
		if (Array.isArray(item)) return item.map(ordered);
		if (item !== null && typeof item === "object") {
			return Object.fromEntries(
				Object.entries(item)
					.filter(([, entry]) => entry !== undefined)
					.sort(([left], [right]) => left.localeCompare(right))
					.map(([key, entry]) => [key, ordered(entry)]),
			);
		}
		return item;
	};
	return JSON.stringify(ordered(value));
}
type McpOAuthScalar = string | number | boolean | null;
type McpOAuthJson = Record<string, McpOAuthScalar | string[] | Record<string, McpOAuthScalar>>;

export interface McpOAuthOpened {
	serverUrl: string;
	authorizationServer: McpOAuthJson | null;
	client: McpOAuthJson | null;
	verifier: string | null;
	tokens: McpOAuthJson | null;
}

/** What the OAuth client saves; a part left out stays, and null clears it. */
export interface McpOAuthParts {
	client?: unknown;
	verifier?: string | null;
	tokens?: unknown;
	/** Only change tokens if this attempt still owns the stored version. */
	expectedTokens?: unknown;
	expectedClient?: unknown;
	expectedVerifier?: string | null;
	unlessSigningIn?: boolean;
	authorizationServer?: Record<string, unknown> | null;
}

/** The MCP server RPC area of one registry: library entries, OAuth and health leases. */
export class RegistryMcpServers {
	readonly #db: Db;
	readonly #write: Write;
	readonly #sealerOf: SealerOf;
	readonly #open: Open;
	readonly #openEnvironment: OpenEnvironment;
	readonly #randomToken: () => string;
	readonly #health = new Map<
		string,
		{
			state: "connected" | "needs-reconnecting" | "could-not-check";
			checkedAt: number;
			reason?: string;
		}
	>();
	readonly #healthRunning = new Map<
		string,
		{ started: number; lease: string; generation: number }
	>();
	readonly #healthGeneration = new Map<string, number>();
	readonly #refreshRunning = new Map<string, { started: number; lease: string }>();

	constructor({
		db,
		write,
		sealerOf,
		open,
		openEnvironment,
		randomToken,
	}: {
		db: Db;
		write: Write;
		sealerOf: SealerOf;
		open: Open;
		openEnvironment: OpenEnvironment;
		randomToken: () => string;
	}) {
		this.#db = db;
		this.#write = write;
		this.#sealerOf = sealerOf;
		this.#open = open;
		this.#openEnvironment = openEnvironment;
		this.#randomToken = randomToken;
	}

	clearHealth(assetId: string): void {
		for (const key of this.#health.keys()) {
			if (key.startsWith(`${assetId}:`)) this.#health.delete(key);
		}
		this.#healthGeneration.set(assetId, (this.#healthGeneration.get(assetId) ?? 0) + 1);
	}

	clearAllHealth(): void {
		for (const server of listMcpServers(this.#db)) this.clearHealth(server.asset.id);
	}

	/** Adds a remote MCP server to the library. Returns its id. */
	create(input: McpServerInput): string {
		const data = zodParse(mcpServerInput, input);
		return this.#write(() => createMcpServer(this.#db, data, Date.now()));
	}

	/** Saves a library MCP server's settings as its next version. Returns its current version. */
	edit(input: McpServerEditInput): number {
		const data = zodParse(mcpServerEditInput, input);
		const version = this.#write(() => editMcpServer(this.#db, data, Date.now()));
		this.clearHealth(data.assetId);
		return version;
	}

	/** The live library MCP servers with how an agent reaches each, who pins it and its last check. */
	list(): McpServerEntry[] {
		return listMcpServers(this.#db);
	}

	/**
	 * A server as a check connects to it, headers filled in from the environment set of an agent
	 * that pins it: for the runtime alone, like `beginTurn`. No server function may return it
	 * to a browser. Null when no live library MCP server has this id.
	 */
	async checkTarget(assetId: string, agentId?: string): Promise<TurnMcpServer | null> {
		const plan = mcpCheckPlan(
			this.#db,
			zodParse(id, assetId),
			agentId ? zodParse(id, agentId) : undefined,
		);
		if (!plan) return null;
		const environment = plan.agentId ? await this.#openEnvironment(plan.agentId) : null;
		const server = { assetId: plan.assetId, name: plan.name, reading: plan.reading, tools: null };
		// A check has no sandbox, so it cannot start a local command.
		const [target] = this.#write(() => turnServers(this.#db, [server], environment, false));
		return target ?? null;
	}

	/**
	 * Starts connecting a library server through OAuth, for `by`: a fresh, single-use state, bound
	 * to them. Refused for a server that is not a remote one in the library.
	 */
	oauthBegin(assetId: string, by: string): { state: string; serverUrl: string } | ProviderRefusal {
		const asset = zodParse(id, assetId);
		const member = zodParse(id, by);
		return this.#write(() => {
			const server = remoteLibraryServer(this.#db, asset);
			if ("problem" in server) return refused(server.problem);
			const state = this.#randomToken();
			beginOAuth(
				this.#db,
				{ assetId: asset, serverUrl: server.url, by: member },
				state,
				Date.now(),
			);
			return { state, serverUrl: server.url };
		});
	}

	/** Uses up the flow's state as the server sends it back: true when it is good, for `by`. */
	oauthTakeState(assetId: string, state: string, by: string): boolean {
		const asset = zodParse(id, assetId);
		const given = zodParse(oauthState, state);
		const member = zodParse(id, by);
		return this.#write(() => takeState(this.#db, asset, given, member, Date.now()));
	}

	/** A workspace-wide lease lets concurrent pages reuse one OAuth health check. */
	healthClaim(
		assetId: string,
		agentId?: string,
	):
		| {
				kind: "cached";
				state: "connected" | "needs-reconnecting" | "could-not-check";
				checkedAt: number;
				reason?: string;
		  }
		| { kind: "busy" }
		| { kind: "claimed"; generation: number; lease: string } {
		const asset = `${zodParse(id, assetId)}:${agentId ? zodParse(id, agentId) : ""}`;
		const now = Date.now();
		const cached = this.#health.get(asset);
		if (cached && now - cached.checkedAt < 5 * 60_000) return { kind: "cached", ...cached };
		const connection = zodParse(id, assetId);
		const started = this.#healthRunning.get(connection);
		if (started && now - started.started < 45_000) return { kind: "busy" };
		const generation = this.#healthGeneration.get(connection) ?? 0;
		const lease = crypto.randomUUID();
		this.#healthRunning.set(connection, { started: now, lease, generation });
		return { kind: "claimed", generation, lease };
	}

	healthComplete(
		assetId: string,
		result: { state: "connected" | "needs-reconnecting" | "could-not-check"; reason?: string },
		generation: number,
		lease: string,
		checkedAt = Date.now(),
		agentId?: string,
	): boolean {
		const connection = zodParse(id, assetId);
		const agent = agentId === undefined ? undefined : zodParse(id, agentId);
		const parsedGeneration = zodParse(healthGeneration, generation);
		const parsedLease = zodParse(leaseId, lease);
		const checked = zodParse(checkedTime, checkedAt);
		const data = zodParse(healthResult, result);
		const current = this.#healthRunning.get(connection);
		if (!current || current.lease !== parsedLease || current.generation !== parsedGeneration)
			return false;
		this.#healthRunning.delete(connection);
		if (generation !== (this.#healthGeneration.get(connection) ?? 0)) return false;
		const key = `${connection}:${agent ?? ""}`;
		this.#health.set(key, { ...data, checkedAt: checked });
		return true;
	}

	healthRelease(assetId: string, lease: string): void {
		const asset = zodParse(id, assetId);
		if (this.#healthRunning.get(asset)?.lease === zodParse(leaseId, lease))
			this.#healthRunning.delete(asset);
	}

	healthInvalidate(assetId: string): void {
		this.clearHealth(zodParse(id, assetId));
	}

	refreshClaim(assetId: string): { kind: "claimed"; lease: string } | { kind: "busy" } {
		const asset = zodParse(id, assetId);
		const now = Date.now();
		const current = this.#refreshRunning.get(asset);
		if (current && now - current.started < 45_000) return { kind: "busy" };
		const lease = crypto.randomUUID();
		this.#refreshRunning.set(asset, { started: now, lease });
		return { kind: "claimed", lease };
	}

	refreshRelease(assetId: string, lease: string): void {
		const asset = zodParse(id, assetId);
		if (this.#refreshRunning.get(asset)?.lease === zodParse(leaseId, lease))
			this.#refreshRunning.delete(asset);
	}

	/** What the OAuth client kept for a server, opened only in server-side memory. */
	async oauthOpen(assetId: string): Promise<McpOAuthOpened | null> {
		const asset = zodParse(id, assetId);
		const row = oauthRow(this.#db, asset);
		if (!row) return null;
		return (await this.#openMcpOAuth(asset, row)).value;
	}

	async #openMcpOAuth(asset: string, row: McpOAuthRow) {
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return { value: null, sealed: null };
		const open = async (part: "client" | "verifier" | "tokens", sealed: string | null) => {
			if (sealed === null) return { value: null, sealed: null };
			try {
				const opened = await this.#open(sealer, oauthPlace(asset, part), sealed);
				return { value: JSON.parse(opened.plaintext) as unknown, sealed: opened.sealed };
			} catch {
				return { value: null, sealed };
			}
		};
		const jsonObject = (value: unknown, part: string): McpOAuthJson | null => {
			const parsed = v.safeParse(mcpOAuthJson, value);
			if (parsed.success) return parsed.output as McpOAuthJson;
			if (value !== null) console.warn("mcp-oauth-invalid-json", { part });
			return null;
		};
		const client = await open("client", row.sealedClient);
		const verifier =
			row.stateExpiresAt !== null && row.stateExpiresAt > Date.now()
				? await open("verifier", row.sealedVerifier)
				: { value: null, sealed: row.sealedVerifier };
		const tokens = await open("tokens", row.sealedTokens);
		return {
			value: {
				serverUrl: row.serverUrl,
				authorizationServer: jsonObject(row.authorizationServer, "authorizationServer"),
				client: jsonObject(client.value, "client"),
				verifier: verifier.value as string | null,
				tokens: jsonObject(tokens.value, "tokens"),
			},
			sealed: { client: client.sealed, verifier: verifier.sealed, tokens: tokens.sealed },
		};
	}

	/** Keeps, sealed, what the OAuth client saves for a server; null clears a part. */
	async oauthSave(assetId: string, parts: McpOAuthParts): Promise<boolean> {
		return this.#mcpOAuthSave(assetId, parts, true);
	}

	async #mcpOAuthSave(assetId: string, parts: McpOAuthParts, retry: boolean): Promise<boolean> {
		const asset = zodParse(id, assetId);
		const baseline = oauthRow(this.#db, asset);
		let openedSealed: {
			client: string | null;
			verifier: string | null;
			tokens: string | null;
		} | null = null;
		if (
			parts.expectedTokens !== undefined ||
			parts.expectedClient !== undefined ||
			parts.expectedVerifier !== undefined
		) {
			const openedResult = baseline && (await this.#openMcpOAuth(asset, baseline));
			const opened = openedResult?.value;
			openedSealed = openedResult?.sealed ?? null;
			if (
				parts.expectedTokens !== undefined &&
				canonicalOAuthJson(opened?.tokens ?? null) !== canonicalOAuthJson(parts.expectedTokens)
			)
				return false;
			if (
				parts.expectedClient !== undefined &&
				canonicalOAuthJson(opened?.client ?? null) !== canonicalOAuthJson(parts.expectedClient)
			)
				return false;
			if (parts.expectedVerifier !== undefined && opened?.verifier !== parts.expectedVerifier)
				return false;
		}
		const prior = openedSealed?.tokens ?? baseline?.sealedTokens;
		const priorClient = openedSealed?.client ?? baseline?.sealedClient;
		const priorVerifier = openedSealed?.verifier ?? baseline?.sealedVerifier;
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return false;
		const seal = async (part: "client" | "verifier" | "tokens", value: unknown) =>
			value === undefined
				? undefined
				: value === null
					? null
					: await sealer.seal(oauthPlace(asset, part), JSON.stringify(value));
		const sealed = {
			sealedClient: await seal("client", parts.client),
			sealedVerifier: await seal("verifier", parts.verifier),
			sealedTokens: await seal("tokens", parts.tokens),
			...(parts.authorizationServer === undefined
				? {}
				: { authorizationServer: parts.authorizationServer }),
		};
		const defined = Object.fromEntries(
			Object.entries(sealed).filter(([, value]) => value !== undefined),
		);
		const saved = this.#write(() => {
			const current = oauthRow(this.#db, asset);
			if (parts.expectedTokens !== undefined && current?.sealedTokens !== prior) return false;
			if (parts.expectedClient !== undefined && current?.sealedClient !== priorClient) return false;
			if (parts.expectedVerifier !== undefined && current?.sealedVerifier !== priorVerifier)
				return false;
			if (
				parts.unlessSigningIn &&
				current?.stateExpiresAt !== null &&
				current?.stateExpiresAt !== undefined &&
				current.stateExpiresAt > Date.now() &&
				(current.state !== null || current.sealedVerifier !== null)
			)
				return false;
			return saveOAuth(this.#db, asset, defined);
		});
		if (!saved && retry && openedSealed) {
			const current = oauthRow(this.#db, asset);
			if (
				(parts.expectedTokens !== undefined && current?.sealedTokens !== prior) ||
				(parts.expectedClient !== undefined && current?.sealedClient !== priorClient) ||
				(parts.expectedVerifier !== undefined && current?.sealedVerifier !== priorVerifier)
			)
				return this.#mcpOAuthSave(assetId, parts, false);
		}
		if (
			saved &&
			parts.tokens !== undefined &&
			(parts.tokens === null || parts.expectedTokens === undefined)
		)
			this.clearHealth(asset);
		return saved;
	}

	/** Marks a server connected by `by`, once the flow kept its first tokens. */
	oauthConnected(assetId: string, by: string): void {
		const asset = zodParse(id, assetId);
		const member = zodParse(id, by);
		this.#write(() => markConnected(this.#db, asset, member, Date.now()));
		this.clearHealth(asset);
	}

	/** Forgets a server's OAuth connection. False when it had none. */
	oauthDisconnect(assetId: string): boolean {
		const asset = zodParse(id, assetId);
		const removed = this.#write(() => forgetOAuth(this.#db, asset));
		if (removed) this.clearHealth(asset);
		return removed;
	}
}
