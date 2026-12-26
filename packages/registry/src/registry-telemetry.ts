import {
	type ProviderRefusal,
	type TelemetryExportResult,
	type TelemetryInput,
	type TelemetrySettings,
	type TelemetryTarget,
	telemetryExportResult,
	telemetryInput,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { z } from "zod";
import type { Sealer } from "./secrets";
import type { Db } from "./state";
import {
	getTelemetry,
	recordTelemetryExport,
	removeTelemetry,
	sealedTelemetry,
	setTelemetry,
	TELEMETRY_PLACE,
	tracesUrl,
} from "./telemetry";

type Write = <T>(fn: () => T) => T;
type SealerOf = () => Promise<Sealer | { unavailable: string }>;
type OpenSealed = (
	sealer: Sealer,
	place: string,
	sealed: string,
) => Promise<{ plaintext: string; sealed: string }>;

/** The telemetry RPC area of one registry: settings, sealed headers and export receipts. */
export class RegistryTelemetry {
	readonly #db: Db;
	readonly #write: Write;
	readonly #sealerOf: SealerOf;
	readonly #open: OpenSealed;

	constructor({
		db,
		write,
		sealerOf,
		open,
	}: {
		db: Db;
		write: Write;
		sealerOf: SealerOf;
		open: OpenSealed;
	}) {
		this.#db = db;
		this.#write = write;
		this.#sealerOf = sealerOf;
		this.#open = open;
	}

	/** The settings as pages show them: the headers' names, never their values. */
	get(): TelemetrySettings | null {
		return getTelemetry(this.#db);
	}

	/** Saves where traces go, with the headers sealed, in place of the earlier settings. */
	async set(input: TelemetryInput, setBy: string): Promise<TelemetrySettings | ProviderRefusal> {
		const { endpoint, headers } = zodParse(telemetryInput, input);
		const by = z.string().trim().min(1).max(200).parse(setBy);
		let sealedHeaders: string | null = null;
		if (headers.length > 0) {
			const sealer = await this.#sealerOf();
			if ("unavailable" in sealer) return { status: "refused", message: sealer.unavailable };
			const values = Object.fromEntries(headers.map((header) => [header.name, header.value]));
			sealedHeaders = await sealer.seal(TELEMETRY_PLACE, JSON.stringify(values));
		}
		const headerNames = headers.map((header) => header.name);
		return this.#write(() =>
			setTelemetry(this.#db, { endpoint, headerNames, sealedHeaders, setBy: by }, Date.now()),
		);
	}

	remove(): boolean {
		return this.#write(() => removeTelemetry(this.#db));
	}

	/**
	 * Where to send a run's trace, with the headers opened, for the runtime alone: no server
	 * function may return it to a browser. Null when export is off, or the headers cannot be
	 * opened, which is recorded as the last export's failure.
	 */
	async target(): Promise<TelemetryTarget | null> {
		const stored = sealedTelemetry(this.#db);
		if (!stored) return null;
		const url = tracesUrl(stored.endpoint);
		if (stored.sealedHeaders === null) return { url, headers: {}, setAt: stored.setAt };
		const sealer = await this.#sealerOf();
		// Why the workspace keeps no secrets here, when that is the reason, rather than a request to
		// enter headers that would be refused.
		const unavailable = "unavailable" in sealer ? sealer.unavailable : null;
		try {
			if ("unavailable" in sealer) throw new Error(sealer.unavailable);
			const opened = await this.#open(sealer, TELEMETRY_PLACE, stored.sealedHeaders);
			const headers = z.record(z.string(), z.string()).parse(JSON.parse(opened.plaintext));
			return { url, headers, setAt: stored.setAt };
		} catch {
			this.#write(() =>
				recordTelemetryExport(
					this.#db,
					stored.setAt,
					{
						ok: false,
						error: unavailable ?? "The headers could not be opened; enter them again",
					},
					Date.now(),
				),
			);
			return null;
		}
	}

	/** Keeps how exporting a trace went, for the settings page. */
	recordExport(setAt: number, result: TelemetryExportResult): boolean {
		const version = z.number().int().nonnegative().parse(setAt);
		const data = zodParse(telemetryExportResult, result);
		return this.#write(() => recordTelemetryExport(this.#db, version, data, Date.now()));
	}
}
