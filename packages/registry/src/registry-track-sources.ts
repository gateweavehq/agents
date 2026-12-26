import {
	registryRowId as id,
	type ProviderRefusal,
	type TrackPendingChoices,
	type TrackPendingInput,
	type TrackSourceLocator,
	type TrackSourceSave,
	trackPendingInput,
	trackSourceLocator,
	trackSourceSave,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema";
import { AgentError, checkSandboxChoices } from "./definitions";
import { textUpTo } from "./inline-checks";
import { forgottenMove, MOVING_MESSAGE, moveStateNow } from "./move";
import type { Sealer } from "./secrets";
import type { Db } from "./state";
import { beginConnection, newVerifier, takeConnection, trackVerifierPlace } from "./track-connect";
import { listTrackSources, sourceAtTeam, trackSourceKeyPlace } from "./track-sources";
import { triggerCapRefusal } from "./triggers";
import { refused } from "./turn-refusals";

type Write = <T>(fn: () => T) => T;
type SealerOf = () => Promise<Sealer | { unavailable: string }>;

/** The Track connection and source RPC area of one registry. */
export class RegistryTrackSources {
	readonly #db: Db;
	readonly #storage: DurableObjectStorage;
	readonly #write: Write;
	readonly #sealerOf: SealerOf;
	readonly #randomToken: () => string;

	constructor({
		db,
		storage,
		write,
		sealerOf,
		randomToken,
	}: {
		db: Db;
		storage: DurableObjectStorage;
		write: Write;
		sealerOf: SealerOf;
		randomToken: () => string;
	}) {
		this.#db = db;
		this.#storage = storage;
		this.#write = write;
		this.#sealerOf = sealerOf;
		this.#randomToken = randomToken;
	}

	/**
	 * Keeps what `by` chose before their browser leaves for Track, after the rules the setup will
	 * apply have been tried on it. Hands back the state to send, the verifier whose hash goes with
	 * it, and the reserved id for the trigger or the reporting destination.
	 */
	async trackConnectBegin(
		input: TrackPendingInput,
		by: string,
	): Promise<{ state: string; verifier: string; triggerId: string } | ProviderRefusal> {
		const choices = zodParse(trackPendingInput, input);
		const member = zodParse(id, by);
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return refused(sealer.unavailable);
		const state = this.#randomToken();
		const verifier = newVerifier();
		const triggerId = crypto.randomUUID();
		const sealedVerifier = await sealer.seal(trackVerifierPlace(state), verifier);
		try {
			const kept = this.#write(() => {
				if (choices.purpose !== "source") {
					if (choices.purpose === "work") checkSandboxChoices(this.#db, choices);
					const full = triggerCapRefusal(this.#db);
					if (full) return full;
				}
				return beginConnection(
					this.#db,
					{ state, startedBy: member, choices, targetId: triggerId, sealedVerifier },
					Date.now(),
				)
					? null
					: "Too many connections to Track are waiting to be approved. Try again in a few minutes.";
			});
			if (kept !== null) return refused(kept);
		} catch (error) {
			if (error instanceof AgentError) return refused(error.message);
			throw error;
		}
		return { state, verifier, triggerId };
	}

	/**
	 * Takes the connection a state names, used up whatever comes of it: null unless `by` started
	 * it and it is still good. The verifier comes back opened, for the one exchange.
	 */
	async trackConnectTake(
		state: string,
		by: string,
	): Promise<{ choices: TrackPendingChoices; triggerId: string; verifier: string } | null> {
		const given = zodParse(textUpTo(200), state);
		const member = zodParse(id, by);
		const taken = this.#write(() => takeConnection(this.#db, given, member, Date.now()));
		if (!taken) return null;
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return null;
		try {
			const verifier = await sealer.open(trackVerifierPlace(given), taken.sealedVerifier);
			return { choices: taken.choices, triggerId: taken.targetId, verifier };
		} catch {
			return null;
		}
	}

	listTrackSources() {
		return listTrackSources(this.#db);
	}

	/** Reconciles an interrupted save using only the immutable Track identity. */
	hasTrackSource(input: TrackSourceLocator): boolean {
		const locator = zodParse(trackSourceLocator, input);
		// A copy being moved may be stale or incomplete.
		if (moveStateNow(this.#storage, Date.now()) || forgottenMove(this.#storage)) {
			throw new Error(MOVING_MESSAGE);
		}
		return sourceAtTeam(this.#db, locator)?.sourceId === locator.sourceId;
	}

	async saveTrackSource(
		connectionId: string,
		input: TrackSourceSave,
	): Promise<"saved" | "duplicate" | "refused"> {
		const localId = zodParse(id, connectionId);
		const { trackOrigin, workspace, team, source, sourceKey } = zodParse(trackSourceSave, input);
		const destination = {
			id: localId,
			trackOrigin,
			workspaceId: workspace.id,
			workspaceSlug: workspace.slug,
			workspaceName: workspace.name,
			teamId: team.id,
			teamKey: team.key,
			teamName: team.name,
			sourceId: source.id,
			sourceName: source.name,
			sourceProduct: source.product,
		};
		const sealer = await this.#sealerOf();
		const sealedKey =
			"unavailable" in sealer
				? null
				: await sealer.seal(trackSourceKeyPlace(localId, trackOrigin), sourceKey);
		return this.#write(() => {
			const existing = sourceAtTeam(this.#db, destination);
			if (existing) return existing.sourceId === source.id ? "saved" : "duplicate";
			if (!sealedKey || moveStateNow(this.#storage, Date.now())) return "refused";
			this.#db
				.insert(schema.trackSourceDestinations)
				.values({ ...destination, sealedKey })
				.run();
			return "saved";
		});
	}

	removeTrackSource(connectionId: string): boolean {
		const localId = zodParse(id, connectionId);
		return this.#write(
			() =>
				this.#db
					.delete(schema.trackSourceDestinations)
					.where(eq(schema.trackSourceDestinations.id, localId))
					.returning({ id: schema.trackSourceDestinations.id })
					.get() !== undefined,
		);
	}
}
